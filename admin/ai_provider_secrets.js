import { createOpenAiCompatibleAiProvider } from "../src/src/runtime_adapters.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
// Keep BARQ_ADMIN_JWT_SECRET stable while provider records exist; rotate it only
// with a controlled decrypt-and-reencrypt migration for these records.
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


const AI_PROVIDER_ENDPOINTS = Object.freeze({
  gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
  groq: "https://api.groq.com/openai/v1"
});
const GEMINI_IMAGE_MODEL = "gemini-3.1-flash-lite-image";

async function generateGeminiImage(apiKey, input, fetchImpl = globalThis.fetch) {
  if (typeof fetchImpl !== "function") throw new Error("ai_provider_transport_unavailable");
  const response = await fetchImpl(
    "https://generativelanguage.googleapis.com/v1beta/models/" + GEMINI_IMAGE_MODEL + ":generateContent",
    {
      method: "POST",
      headers: {
        "x-goog-api-key": apiKey,
        "Content-Type": "application/json",
        "Accept": "application/json"
      },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: input.prompt }] }],
        generationConfig: { responseModalities: ["TEXT", "IMAGE"] }
      }),
      signal: AbortSignal.timeout(120000)
    }
  );
  if (!response.ok) throw new Error("ai_provider_http_" + response.status);
  let payload;
  try { payload = await response.json(); }
  catch { throw new Error("ai_provider_invalid_response"); }
  const parts = payload?.candidates?.[0]?.content?.parts;
  const imagePart = Array.isArray(parts)
    ? parts.find(part => typeof part?.inlineData?.data === "string" && part.inlineData.data)
    : null;
  const mimeType = imagePart?.inlineData?.mimeType || "image/png";
  if (!imagePart || !["image/png", "image/jpeg", "image/webp"].includes(mimeType)) {
    throw new Error("ai_provider_empty_image");
  }
  return { image: imagePart.inlineData.data, mimeType };
}

function isTransientProviderFailure(error) {
  const code = typeof error?.message === "string" ? error.message : "";
  return /^ai_provider_http_(?:429|502|503|504)$/.test(code) ||
    error?.name === "TimeoutError" || error?.name === "AbortError" ||
    isProviderNetworkFailure(error);
}

function isProviderNetworkFailure(error) {
  return error?.name === "TimeoutError" || error?.name === "AbortError" ||
    /fetch failed|network|connection|dns|resolve|timeout/i.test(
      typeof error?.message === "string" ? error.message : ""
    );
}

export function createStoredNamedAdminAiProvider(env, providerName, createProvider, fetchImpl = globalThis.fetch) {
  if (!Object.hasOwn(AI_PROVIDER_ENDPOINTS, providerName)) {
    throw new TypeError("unsupported_admin_ai_provider");
  }
  const database = env?.ADMIN_DB;
  const rootSecret = env?.BARQ_ADMIN_JWT_SECRET;
  const ownerSubject = env?.BARQ_ADMIN_OWNER_SUBJECT;
  if (!database || typeof database.prepare !== "function" ||
      typeof rootSecret !== "string" || rootSecret.length < 32 ||
      typeof ownerSubject !== "string" || !ownerSubject) return null;
  const factory = createProvider || (async options =>
    createOpenAiCompatibleAiProvider(options));
  return Object.freeze({
    async isConfigured(workspaceId) {
      let id = workspaceId;
      if (!id) {
        const workspace = await database.prepare(
          "SELECT id FROM admin_workspaces WHERE owner_subject = ? LIMIT 1"
        ).bind(ownerSubject).first();
        id = workspace?.id;
      }
      if (!id) return false;
      const row = await database.prepare(
        "SELECT 1 AS configured FROM admin_ai_provider_credentials WHERE workspace_id = ? AND provider = ? AND enabled = 1 LIMIT 1"
      ).bind(id, providerName).first();
      return Boolean(row?.configured);
    },
    async run(model, input = {}) {
      const workspace = await database.prepare(
        "SELECT id FROM admin_workspaces WHERE owner_subject = ? LIMIT 1"
      ).bind(ownerSubject).first();
      if (!workspace?.id) throw new Error("admin_ai_provider_not_configured");
      const record = await database.prepare(
        "SELECT ciphertext, nonce, key_version, chat_model, vision_model FROM admin_ai_provider_credentials WHERE workspace_id = ? AND provider = ? AND enabled = 1 LIMIT 1"
      ).bind(workspace.id, providerName).first();
      if (!record) throw new Error("admin_ai_provider_not_configured");
      const apiKey = await decryptAdminAiProviderSecret(record, rootSecret);
      if (providerName === "gemini" &&
          typeof input.prompt === "string" && Number.isInteger(input.steps)) {
        return generateGeminiImage(apiKey, input, fetchImpl);
      }
      const provider = await factory({
        apiKey,
        baseUrl: AI_PROVIDER_ENDPOINTS[providerName],
        chatModel: record.chat_model,
        visionModel: record.vision_model
      });
      if (!provider?.run) throw new Error("admin_ai_provider_not_configured");
      return provider.run(record.chat_model || model, input);
    }
  });
}

/**
 * Gemini is the normal route. Groq is attempted only after a transient Gemini
 * failure; network-level Groq failures become a safe, UI-actionable VPN code.
 */
export function createRoutedAdminAiProvider(env, fallbackProvider = null, createProvider, fetchImpl = globalThis.fetch) {
  const gemini = createStoredNamedAdminAiProvider(env, "gemini", createProvider, fetchImpl);
  const groq = createStoredNamedAdminAiProvider(env, "groq", createProvider, fetchImpl);
  return Object.freeze({
    async isConfigured(workspaceId) {
      if (await gemini?.isConfigured(workspaceId)) return true;
      return Boolean(fallbackProvider?.isAvailable?.() || fallbackProvider?.run);
    },
    async run(model, input = {}) {
      // Image generation is explicitly routed to Gemini's native image model.
      // Groq and the legacy OpenAI-compatible provider remain separate from this path.
      if (typeof input.prompt === "string" && Number.isInteger(input.steps)) {
        if (gemini && await gemini.isConfigured()) return gemini.run(GEMINI_IMAGE_MODEL, input);
        throw new Error("ai_image_model_not_configured");
      }
      if (gemini && await gemini.isConfigured()) {
        try {
          return await gemini.run(model, input);
        } catch (primaryError) {
          if (!isTransientProviderFailure(primaryError) ||
              !groq || !await groq.isConfigured()) throw primaryError;
          try {
            return await groq.run(model, input);
          } catch (backupError) {
            if (isProviderNetworkFailure(backupError)) {
              throw new Error("ai_provider_vpn_required");
            }
            throw backupError;
          }
        }
      }
      if (fallbackProvider?.run) return fallbackProvider.run(model, input);
      throw new Error("admin_ai_provider_not_configured");
    }
  });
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

  const factory = createProvider || (async options =>
    createOpenAiCompatibleAiProvider(options));

  return Object.freeze({
    usesStoredAdminAiProviderSecret: true,
    isAvailable() {
      return true;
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
      return provider.run(record.chat_model || model, input);
    }
  });
}