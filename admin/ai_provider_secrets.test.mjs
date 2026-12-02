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
