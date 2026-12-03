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


test("Gemini remains primary and a network-blocked Groq fallback requests VPN", async () => {
  const encrypted = await encryptAdminAiProviderSecret("sk-provider-test-key-123456", ROOT_SECRET);
  const database = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes("SELECT id FROM admin_workspaces")) return { id: "owner:primary" };
              if (sql.includes("admin_ai_provider_credentials")) {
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
  const routed = createRoutedAdminAiProvider({
    ADMIN_DB: database,
    BARQ_ADMIN_JWT_SECRET: ROOT_SECRET,
    BARQ_ADMIN_OWNER_SUBJECT: "owner-subject"
  }, null, async options => ({
    async run() {
      if (options.baseUrl.includes("googleapis")) throw new Error("ai_provider_http_429");
      throw new TypeError("fetch failed");
    }
  }));
  await assert.rejects(
    () => routed.run("ignored-model", { messages: [{ role: "user", content: "hello" }] }),
    /ai_provider_vpn_required/
  );
});


test("named chat providers preserve the legacy image-generation provider", async () => {
  const encrypted = await encryptAdminAiProviderSecret("sk-gemini-test-key-123456", ROOT_SECRET);
  const database = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes("SELECT id FROM admin_workspaces")) return { id: "owner:primary" };
              if (sql.includes("admin_ai_provider_credentials") && args[1] === "gemini") {
                return {
                  ...encrypted,
                  key_version: encrypted.keyVersion,
                  chat_model: "gemini-chat",
                  vision_model: "gemini-vision"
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
  const imageCalls = [];
  const routed = createRoutedAdminAiProvider({
    ADMIN_DB: database,
    BARQ_ADMIN_JWT_SECRET: ROOT_SECRET,
    BARQ_ADMIN_OWNER_SUBJECT: "owner-subject"
  }, {
    async run(model, input) {
      imageCalls.push({ model, input });
      return { image: "legacy-provider-image" };
    }
  }, async () => ({
    async run() {
      throw new Error("Gemini must not receive image-generation requests");
    }
  }));

  const request = { prompt: "a blue lightning icon", steps: 4 };
  assert.deepEqual(await routed.run("flux-model", request), { image: "legacy-provider-image" });
  assert.deepEqual(imageCalls, [{ model: "flux-model", input: request }]);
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
              if (sql.includes("admin_ai_provider_credentials") && args[1] === "gemini") {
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

test("Gemini native image generation uses its image model and preserves returned MIME type", async () => {
  const encrypted = await encryptAdminAiProviderSecret("sk-gemini-image-test-key-123456", ROOT_SECRET);
  const database = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes("SELECT id FROM admin_workspaces")) return { id: "owner:primary" };
              if (sql.includes("admin_ai_provider_credentials") && args[1] === "gemini") {
                return {
                  ...encrypted,
                  key_version: encrypted.keyVersion,
                  chat_model: "gemini-chat",
                  vision_model: "gemini-vision"
                };
              }
              return null;
            }
          };
        }
      };
    }
  };
  const requests = [];
  const mockFetch = async (url, init) => {
    requests.push({ url, init });
    return {
      ok: true,
      async json() {
        return {
          candidates: [{
            content: {
              parts: [{
                inlineData: {
                  mimeType: "image/png",
                  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l0sAAAAASUVORK5CYII="
                }
              }]
            }
          }]
        };
      }
    };
  };
  const { createRoutedAdminAiProvider } = await import("./ai_provider_secrets.js");
  const routed = createRoutedAdminAiProvider({
    ADMIN_DB: database,
    BARQ_ADMIN_JWT_SECRET: ROOT_SECRET,
    BARQ_ADMIN_OWNER_SUBJECT: "owner-subject"
  }, {
    async run() { throw new Error("legacy image provider must not be used"); }
  }, async () => ({
    async run() { throw new Error("chat adapter must not handle image generation"); }
  }), mockFetch);

  const result = await routed.run("unused", { prompt: "a blue lightning icon", steps: 4 });
  assert.equal(result.mimeType, "image/png");
  assert.match(result.image, /^iVBOR/);
  assert.equal(requests.length, 1);
  assert.match(requests[0].url, /models\/gemini-3\.1-flash-lite-image:generateContent$/);
  assert.equal(requests[0].init.headers["x-goog-api-key"], "sk-gemini-image-test-key-123456");
  assert.deepEqual(JSON.parse(requests[0].init.body).generationConfig.responseModalities, ["TEXT", "IMAGE"]);
});