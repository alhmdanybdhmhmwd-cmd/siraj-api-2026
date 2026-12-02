const encoder = new TextEncoder();
const decoder = new TextDecoder();
const KEY_INFO = "barq-admin-ai-provider-key:v1";
const KEY_SALT = encoder.encode("BARQ Admin encrypted provider settings v1");
const KEY_VERSION = 1;

function toBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error("invalid_encrypted_provider_secret");
  }
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

async function encryptionKey(rootSecret) {
  if (typeof rootSecret !== "string" || rootSecret.length < 32) {
    throw new Error("admin_secret_encryption_unavailable");
  }
  const material = await crypto.subtle.importKey(
    "raw", encoder.encode(rootSecret), "HKDF", false, ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: KEY_SALT, info: encoder.encode(KEY_INFO) },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

export async function encryptAdminAiProviderSecret(plaintext, rootSecret) {
  if (typeof plaintext !== "string" || plaintext.length < 12 || plaintext.length > 512) {
    throw new TypeError("invalid_ai_provider_key");
  }
  const key = await encryptionKey(rootSecret);
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce, additionalData: encoder.encode(KEY_INFO) },
    key,
    encoder.encode(plaintext)
  );
  return {
    ciphertext: toBase64Url(new Uint8Array(ciphertext)),
    nonce: toBase64Url(nonce),
    keyVersion: KEY_VERSION
  };
}

export async function decryptAdminAiProviderSecret(record, rootSecret) {
  if (!record || Number(record.key_version ?? record.keyVersion) !== KEY_VERSION) {
    throw new Error("unsupported_ai_provider_key_version");
  }
  const key = await encryptionKey(rootSecret);
  const plaintext = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: fromBase64Url(record.nonce),
      additionalData: encoder.encode(KEY_INFO)
    },
    key,
    fromBase64Url(record.ciphertext)
  );
  return decoder.decode(plaintext);
}

/**
 * Lazy, server-only provider. It resolves the owner's encrypted credential for
 * every operation so key changes take effect without a server restart.
 */
export function createStoredAdminAiProvider(env, fallbackProvider = null, createProvider) {
  const database = env?.ADMIN_DB;
  const rootSecret = env?.BARQ_ADMIN_JWT_SECRET;
  const ownerSubject = env?.BARQ_ADMIN_OWNER_SUBJECT;
  if (!database || typeof database.prepare !== "function" ||
      typeof rootSecret !== "string" || rootSecret.length < 32 ||
      typeof ownerSubject !== "string" || !ownerSubject) {
    return fallbackProvider || null;
  }

  const factory = createProvider || (async options => {
    const adapter = await import("../src/src/runtime_adapters.js");
    return adapter.createOpenAiCompatibleAiProvider(options);
  });

  return Object.freeze({
    usesStoredAdminAiProviderSecret: true,
    isAvailable() {
      return Boolean(fallbackProvider?.isAvailable?.() || fallbackProvider?.run);
    },
    async isConfigured(workspaceId) {
      if (fallbackProvider?.isAvailable?.() || fallbackProvider?.run) return true;
      let id = workspaceId;
      if (!id) {
        const workspace = await database.prepare(
          "SELECT id FROM admin_workspaces WHERE owner_subject = ? LIMIT 1"
        ).bind(ownerSubject).first();
        id = workspace?.id;
      }
      if (!id) return false;
      const record = await database.prepare(
        "SELECT 1 AS configured FROM admin_ai_provider_secrets WHERE workspace_id = ? AND provider = 'openai_compatible' LIMIT 1"
      ).bind(id).first();
      return Boolean(record?.configured);
    },
    async run(model, input) {
      const workspace = await database.prepare(
        "SELECT id FROM admin_workspaces WHERE owner_subject = ? LIMIT 1"
      ).bind(ownerSubject).first();
      if (!workspace?.id) {
        if (fallbackProvider?.run) return fallbackProvider.run(model, input);
        throw new Error("admin_ai_provider_not_configured");
      }
      const record = await database.prepare(`
        SELECT ciphertext, nonce, key_version, base_url, chat_model, vision_model, image_model
        FROM admin_ai_provider_secrets
        WHERE workspace_id = ? AND provider = 'openai_compatible'
        LIMIT 1
      `).bind(workspace.id).first();
      if (!record) {
        if (fallbackProvider?.run) return fallbackProvider.run(model, input);
        throw new Error("admin_ai_provider_not_configured");
      }
      const apiKey = await decryptAdminAiProviderSecret(record, rootSecret);
      const provider = await factory({
        apiKey,
        baseUrl: record.base_url,
        chatModel: record.chat_model,
        visionModel: record.vision_model,
        imageModel: record.image_model
      });
      if (!provider?.run) throw new Error("admin_ai_provider_not_configured");
      const selectedModel = typeof model === "string" && model.startsWith("@cf/")
        ? record.chat_model : model;
      return provider.run(record.chat_model, input);
    }
  });
}
