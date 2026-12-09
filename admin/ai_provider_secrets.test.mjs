import test from "node:test";
import assert from "node:assert/strict";
import {
  encryptAdminAiProviderSecret,
  decryptAdminAiProviderSecret,
} from "./ai_provider_secrets.js";
import { createChatCompletionsTransport } from "../src/src/runtime_adapters.js";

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

test("encrypted GitHub device credentials support rotating-token payloads above legacy API-key size", async () => {
  const credential = JSON.stringify({ accessToken: "ghu_" + "a".repeat(320), refreshToken: "ghr_" + "b".repeat(320), accessExpiresAt: "2026-12-06T00:00:00.000Z", refreshExpiresAt: "2027-06-01T00:00:00.000Z" });
  assert.ok(credential.length > 512);
  const encrypted = await encryptAdminAiProviderSecret(credential, ROOT_SECRET);
  assert.equal(await decryptAdminAiProviderSecret({ ciphertext: encrypted.ciphertext, nonce: encrypted.nonce, key_version: encrypted.keyVersion }, ROOT_SECRET), credential);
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
  }, async options => ({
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

test("Gemini network failure never silently falls back to configured Groq", async () => {
  const encrypted = await encryptAdminAiProviderSecret("sk-provider-test-key-123456", ROOT_SECRET);
  const database = {
    prepare(sql) {
      return { bind(...args) { return { async first() {
        if (sql.includes("SELECT id FROM admin_workspaces")) return { id: "owner:primary" };
        if (sql.includes("SELECT 1 AS configured")) return { configured: 1 };
        if (sql.includes("SELECT ciphertext")) return {
          ...encrypted, key_version: encrypted.keyVersion,
          chat_model: args[1] + "-test-model", vision_model: args[1] + "-vision"
        };
        return null;
      } }; } };
    }
  };
  const { createRoutedAdminAiProvider } = await import("./ai_provider_secrets.js");
  const attemptedProviders = [];
  const routed = createRoutedAdminAiProvider({
    ADMIN_DB: database,
    BARQ_ADMIN_JWT_SECRET: ROOT_SECRET,
    BARQ_ADMIN_OWNER_SUBJECT: "owner-subject"
  }, async options => ({
    async run() {
      attemptedProviders.push(options.baseUrl);
      if (options.baseUrl.includes("googleapis")) throw new TypeError("fetch failed");
      return { response: "must not be reached" };
    }
  }));
  await assert.rejects(
    () => routed.run("ignored-model", { messages: [{ role: "user", content: "hello" }] }),
    error => error instanceof TypeError && error.message === "fetch failed"
  );
  assert.deepEqual(attemptedProviders, [
    "https://generativelanguage.googleapis.com/v1beta/openai"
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
  }, async options => ({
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


test("Gemini provider retains safe per-attempt diagnostics when the request fails", async () => {
  const encrypted = await encryptAdminAiProviderSecret("sk-gemini-test-key-123456", ROOT_SECRET);
  const database = {
    prepare(sql) {
      return { bind(...args) { return { async first() {
        if (sql.includes("SELECT id FROM admin_workspaces")) return { id: "owner:primary" };
        if (sql.includes("SELECT ciphertext")) return {
          ...encrypted, key_version: encrypted.keyVersion,
          chat_model: "gemini-3.8-flash", vision_model: "gemini-3.8-flash"
        };
        return null;
      } }; } };
    }
  };
  const { createStoredNamedAdminAiProvider } = await import("./ai_provider_secrets.js");
  const provider = createStoredNamedAdminAiProvider({
    ADMIN_DB: database,
    BARQ_ADMIN_JWT_SECRET: ROOT_SECRET,
    BARQ_ADMIN_OWNER_SUBJECT: "owner-subject"
  }, "gemini", async options => ({
    async run(_model, input) {
      input.onAttempt({
        attempt: 1, elapsedMs: 1234, status: 503, outcome: "http_error",
        retryReason: "service_unavailable_retry", upstreamRequestId: "google-request-1"
      });
      const error = new Error("ai_provider_http_503");
      error.status = 503;
      throw error;
    }
  }));
  await assert.rejects(
    provider.run("gemini-3.8-flash", { messages: [{ role: "user", content: "do not log this" }] }),
    error => {
      assert.deepEqual(error.attemptDiagnostics, [{
        attempt: 1, elapsedMs: 1234, status: 503, outcome: "http_error",
        retryReason: "service_unavailable_retry", providerFailure: undefined,
        providerReason: undefined, retryAfterMs: undefined,
        upstreamRequestId: "google-request-1"
      }]);
      assert.equal(JSON.stringify(error.attemptDiagnostics).includes("do not log"), false);
      assert.equal(JSON.stringify(error.attemptDiagnostics).includes("sk-gemini"), false);
      return true;
    }
  );
});


test("Gemini provider uses a bounded request timeout and total budget", async () => {
  const encrypted = await encryptAdminAiProviderSecret("sk-gemini-budget-test-key-123", ROOT_SECRET);
  const database = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes("SELECT id FROM admin_workspaces")) return { id: "owner:primary" };
              if (sql.includes("SELECT ciphertext")) return {
                ...encrypted,
                key_version: encrypted.keyVersion,
                chat_model: "gemini-test-model",
                vision_model: "gemini-vision-test"
              };
              return null;
            }
          };
        }
      };
    }
  };
  const { createStoredNamedAdminAiProvider } = await import("./ai_provider_secrets.js");
  let providerOptions;
  const provider = createStoredNamedAdminAiProvider({
    ADMIN_DB: database,
    BARQ_ADMIN_JWT_SECRET: ROOT_SECRET,
    BARQ_ADMIN_OWNER_SUBJECT: "owner-subject"
  }, "gemini", async options => {
    providerOptions = options;
    return { async run() { return { response: "OK" }; } };
  });
  assert.deepEqual(await provider.run("ignored-model", {
    messages: [{ role: "user", content: "hello" }]
  }), { response: "OK" });
  assert.equal(providerOptions.requestTimeoutMs, 70000);
  assert.equal(providerOptions.requestBudgetMs, 75000);
  assert.equal(providerOptions.retryTimeoutRetries, 0);
  assert.equal(providerOptions.retry503Attempts, 2);
  assert.equal(providerOptions.retryNetworkRetries, 1);
  assert.equal(providerOptions.retryNetworkDelayMs, 500);
});


test("Preview Gemini chat-model override changes text model but preserves image-analysis model", async () => {
  const encrypted = await encryptAdminAiProviderSecret("sk-gemini-preview-test-key-123", ROOT_SECRET);
  const database = {
    prepare(sql) {
      return { bind(...args) { return { async first() {
        if (sql.includes("SELECT id FROM admin_workspaces")) return { id: "owner:primary" };
        if (sql.includes("SELECT ciphertext")) return {
          ...encrypted, key_version: encrypted.keyVersion,
          chat_model: "gemini-3.8-flash", vision_model: "gemini-3.8-flash-vision"
        };
        return null;
      } }; } };
    }
  };
  const { createStoredNamedAdminAiProvider } = await import("./ai_provider_secrets.js");
  const requestedModels = [];
  const provider = createStoredNamedAdminAiProvider({
    ADMIN_DB: database,
    BARQ_ADMIN_JWT_SECRET: ROOT_SECRET,
    BARQ_ADMIN_OWNER_SUBJECT: "owner-subject",
    BARQ_ADMIN_GEMINI_CHAT_MODEL: "gemini-3.5-flash-lite"
  }, "gemini", async options => createChatCompletionsTransport({
    ...options,
    fetchImpl: async (_url, init) => {
      requestedModels.push(JSON.parse(init.body).model);
      return new Response(JSON.stringify({ choices: [{ message: { content: "OK" } }] }), {
        status: 200, headers: { "Content-Type": "application/json" }
      });
    }
  }));
  await provider.run("unused-default", { messages: [{ role: "user", content: "hello" }] });
  await provider.run("unused-default", {
    image: "data:image/png;base64,AA==",
    messages: [{ role: "user", content: "describe" }]
  });
  assert.deepEqual(requestedModels, ["gemini-3.5-flash-lite", "gemini-3.8-flash-vision"]);
});
