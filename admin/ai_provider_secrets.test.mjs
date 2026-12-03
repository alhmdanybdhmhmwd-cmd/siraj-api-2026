import test from "node:test";
import assert from "node:assert/strict";
import {
  encryptAdminAiProviderSecret,
  decryptAdminAiProviderSecret,
  createStoredAdminAiProvider
} from "./ai_provider_secrets.js";

const ROOT_SECRET = "barq-admin-test-root-secret-32-bytes-minimum";

test("AI provider credentials are encrypted with authenticated encryption and round-trip", async () => {
  const encrypted = await encryptAdminAiProviderSecret("sk-test-private-key-123456", ROOT_SECRET);
  assert.notEqual(encrypted.ciphertext, "sk-test-private-key-123456");
  assert.equal(await decryptAdminAiProviderSecret({
    ciphertext: encrypted.ciphertext,
    nonce: encrypted.nonce,
    key_version: encrypted.keyVersion
  }, ROOT_SECRET), "sk-test-private-key-123456");
  await assert.rejects(
    () => decryptAdminAiProviderSecret({
      ciphertext: encrypted.ciphertext,
      nonce: encrypted.nonce,
      key_version: encrypted.keyVersion
    }, "a-different-root-secret-that-is-long-enough"),
    error => error?.name === "OperationError"
  );
});

test("AI provider encryption rejects short root secrets and malformed API keys", async () => {
  await assert.rejects(() => encryptAdminAiProviderSecret("short", ROOT_SECRET), /invalid_ai_provider_key/);
  await assert.rejects(() => encryptAdminAiProviderSecret("sk-test-private-key-123456", "short"), /admin_secret_encryption_unavailable/);
});

test("stored provider resolves credentials server-side and never exposes them", async () => {
  const encrypted = await encryptAdminAiProviderSecret("sk-test-private-key-123456", ROOT_SECRET);
  const calls = [];
  const database = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              calls.push({ sql, args });
              if (sql.includes("SELECT id FROM admin_workspaces")) return { id: "owner:primary" };
              return {
                ...encrypted,
                key_version: encrypted.keyVersion,
                base_url: "https://api.openai.com/v1",
                chat_model: "gpt-4o-mini",
                vision_model: "gpt-4o-mini",
                image_model: ""
              };
            }
          };
        }
      };
    }
  };
  let receivedKey = "";
  let receivedModel = "";
  const provider = createStoredAdminAiProvider({
    ADMIN_DB: database,
    BARQ_ADMIN_JWT_SECRET: ROOT_SECRET,
    BARQ_ADMIN_OWNER_SUBJECT: "owner-subject"
  }, null, async options => {
    receivedKey = options.apiKey;
    return { async run(model) { receivedModel = model; return { response: "ok" }; } };
  });
  assert.equal(provider.isAvailable(), true);
  assert.deepEqual(await provider.run("@cf/meta/llama-3.1-8b-instruct", { messages: [{ role: "user", content: "hello" }] }), { response: "ok" });
  assert.equal(receivedKey, "sk-test-private-key-123456");
  assert.equal(receivedModel, "gpt-4o-mini");
  assert.equal(JSON.stringify(provider).includes("sk-test-private-key-123456"), false);
  assert.equal(calls.length, 2);
});


test("Gemini remains the default and Groq is used only after explicit selection", async () => {
  const encrypted = await encryptAdminAiProviderSecret("sk-provider-test-key-123456", ROOT_SECRET);
  const database = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes("SELECT id FROM admin_workspaces")) return { id: "owner:primary" };
              if (sql.includes("SELECT 1 AS configured")) return { configured: 1 };
              if (sql.includes("SELECT ciphertext")) {
                return {
                  ...encrypted,
                  key_version: encrypted.keyVersion,
                  chat_model: args[1] === "gemini" ? "gemini-test-model" : "groq-test-model",
                  vision_model: args[1] === "gemini" ? "gemini-vision-test" : "groq-vision-test"
                };
              }
              return null;
            }
          };
        }
      };
    }
  };
  const { createRoutedAdminAiProvider } = await import("./ai_provider_secrets.js");
  const attemptedProviders = [];
  const routed = createRoutedAdminAiProvider({
    ADMIN_DB: database,
    BARQ_ADMIN_JWT_SECRET: ROOT_SECRET,
    BARQ_ADMIN_OWNER_SUBJECT: "owner-subject"
  }, null, async options => ({
    async run() {
      attemptedProviders.push(options.baseUrl);
      if (options.baseUrl.includes("googleapis")) throw new Error("ai_provider_http_429");
      throw new TypeError("fetch failed");
    }
  }));

  await assert.rejects(
    () => routed.run("ignored-model", { messages: [{ role: "user", content: "hello" }] }),
    /ai_provider_http_429/
  );
  assert.deepEqual(attemptedProviders, [
    "https://generativelanguage.googleapis.com/v1beta/openai"
  ]);

  await assert.rejects(
    () => routed.run("ignored-model", {
      provider: "groq",
      messages: [{ role: "user", content: "hello" }]
    }),
    /ai_provider_vpn_required/
  );
  assert.deepEqual(attemptedProviders, [
    "https://generativelanguage.googleapis.com/v1beta/openai",
    "https://api.groq.com/openai/v1"
  ]);
});

test("Gemini handles requests directly without attempting the Groq fallback", async () => {
  const encrypted = await encryptAdminAiProviderSecret("sk-gemini-test-key-123456", ROOT_SECRET);
  const database = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes("SELECT id FROM admin_workspaces")) return { id: "owner:primary" };
              if (sql.includes("SELECT 1 AS configured")) return { configured: 1 };
              if (sql.includes("SELECT ciphertext") && args[1] === "gemini") {
                return {
                  ...encrypted,
                  key_version: encrypted.keyVersion,
                  chat_model: "gemini-3.8-flash",
                  vision_model: "gemini-3.8-flash"
                };
              }
              return null;
            }
          };
        }
      };
    }
  };
  const { createRoutedAdminAiProvider } = await import("./ai_provider_secrets.js");
  const attemptedProviders = [];
  const routed = createRoutedAdminAiProvider({
    ADMIN_DB: database,
    BARQ_ADMIN_JWT_SECRET: ROOT_SECRET,
    BARQ_ADMIN_OWNER_SUBJECT: "owner-subject"
  }, null, async options => ({
    async run() {
      attemptedProviders.push(options.baseUrl);
      return { response: "Gemini response" };
    }
  }));

  assert.deepEqual(
    await routed.run("unused-model", { messages: [{ role: "user", content: "hello" }] }),
    { response: "Gemini response" }
  );
  assert.deepEqual(attemptedProviders, [
    "https://generativelanguage.googleapis.com/v1beta/openai"
  ]);
});


test("OpenAI-compatible image generation uses the configured image model and returns PNG bytes", async () => {
  const { createOpenAiCompatibleAiProvider } = await import("../src/src/runtime_adapters.js");
  let captured;
  const provider = createOpenAiCompatibleAiProvider({
    apiKey: "sk-image-provider-test-key",
    baseUrl: "https://api.openai.com/v1",
    chatModel: "gpt-4o-mini",
    imageModel: "gpt-image-1",
    fetchImpl: async (url, options) => {
      captured = { url: String(url), options };
      return new Response(JSON.stringify({
        data: [{ b64_json: "aGVsbG8=" }]
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
  });

  assert.deepEqual(
    await provider.run("unused-chat-model", { prompt: "A blue lightning over Sana'a", steps: 4 }),
    { image: "aGVsbG8=" }
  );
  assert.equal(captured.url, "https://api.openai.com/v1/images/generations");
  assert.equal(captured.options.method, "POST");
  assert.equal(captured.options.headers.Authorization, "Bearer sk-image-provider-test-key");
  assert.deepEqual(JSON.parse(captured.options.body), {
    model: "gpt-image-1",
    prompt: "A blue lightning over Sana'a",
    n: 1,
    size: "1024x1024",
    response_format: "b64_json"
  });
});

test("image generation fails clearly when no compatible image model is configured", async () => {
  const { createOpenAiCompatibleAiProvider } = await import("../src/src/runtime_adapters.js");
  const provider = createOpenAiCompatibleAiProvider({
    apiKey: "sk-image-provider-test-key",
    baseUrl: "https://api.openai.com/v1",
    fetchImpl: async () => {
      throw new Error("image endpoint must not be called without a model");
    }
  });
  await assert.rejects(
    () => provider.run("unused-chat-model", { prompt: "A blue lightning", steps: 4 }),
    /ai_image_model_not_configured/
  );
});
