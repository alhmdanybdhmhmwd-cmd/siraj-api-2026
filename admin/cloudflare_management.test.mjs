import test from "node:test";
import assert from "node:assert/strict";
import { buildCloudflareOperation, runCloudflareOperation } from "./cloudflare_management.js";
import { encryptCloudflareToken, decryptCloudflareToken } from "./cloudflare_token_secrets.js";

const connection = { account_id: "a".repeat(32) };

test("Cloudflare inventory operations are account-scoped and read-only", () => {
  const op = buildCloudflareOperation("workers", {}, connection);
  assert.equal(op.method, "GET");
  assert.equal(op.path, "/accounts/" + connection.account_id + "/workers/scripts");
  assert.equal(op.mutating, false);
});

test("Cloudflare destructive operations require explicit owner approval", async () => {
  let calls = 0;
  const result = await runCloudflareOperation({ token: "x".repeat(32), connection,
    action: "delete_worker", args: { workerName: "siraj-api" },
    fetchImpl: async () => { calls++; return new Response("{}"); } });
  assert.equal(result.error, "owner_approval_required");
  assert.equal(result.requiresApproval, true);
  assert.equal(calls, 0);
});

test("Cloudflare tokens are encrypted and round-trip only server-side", async () => {
  const secret = "a-secure-test-secret-with-at-least-32-characters";
  const encrypted = await encryptCloudflareToken("cf-test-token-1234567890", secret);
  assert.doesNotMatch(JSON.stringify(encrypted), /cf-test-token/);
  assert.equal(await decryptCloudflareToken(encrypted, secret), "cf-test-token-1234567890");
});

test("Cloudflare account identifiers are strictly validated", () => {
  assert.throws(() => buildCloudflareOperation("workers", {}, { account_id: "not-an-id" }), /invalid_account_id/);
  assert.throws(() => buildCloudflareOperation("worker_details", { workerName: "../secret" }, connection), /invalid_worker_name/);
});
