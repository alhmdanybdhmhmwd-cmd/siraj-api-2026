import test from "node:test";
import assert from "node:assert/strict";
import { createSharedAdminEnvironment, handleSharedAdminRequest, handleSharedAdminQueue } from "./shared_runtime.js";

test("shared Admin environment maps BARQ DB and uses isolated Gemini/Groq routing", async () => {
  const DB = { prepare() {} };
  const AI = { run() {} };
  const ADMIN_TASK_QUEUE = { send() {} };
  const env = createSharedAdminEnvironment({
    DB, AI, ADMIN_TASK_QUEUE,
    BARQ_ADMIN_ALLOWED_ORIGIN: "https://admin.example"
  });
  assert.equal(env.ADMIN_DB, DB);
  assert.notEqual(env.ADMIN_AI, AI);
  assert.equal(typeof env.ADMIN_AI.run, "function");
  assert.equal(await env.ADMIN_AI.isConfigured(), false);
  assert.equal(env.ADMIN_TASK_QUEUE, ADMIN_TASK_QUEUE);
  assert.equal(env.BARQ_ADMIN_ALLOWED_ORIGIN, "https://admin.example");
  assert.equal(env.BARQ_ADMIN_TASK_QUEUE_NAME, null);
  assert.equal(env.BARQ_ADMIN_DEAD_LETTER_QUEUE_NAME, null);
});

test("shared Admin environment does not use a raw BARQ AI binding as fallback", () => {
  const DB = { prepare() {} };
  const AI = { run() {} };
  const env = createSharedAdminEnvironment({ DB, AI });
  assert.notEqual(env.ADMIN_AI, AI);
  assert.equal(typeof env.ADMIN_AI.run, "function");
});

test("shared Admin environment never uses a separate ADMIN_DB fallback", () => {
  const separateDb = { prepare() {} };
  const env = createSharedAdminEnvironment({ ADMIN_DB: separateDb });
  assert.equal(env.ADMIN_DB, null);
});

test("non-Admin requests are not intercepted", async () => {
  const request = new Request("https://barq.example/api/messages");
  assert.equal(await handleSharedAdminRequest(request, {}), null);
});

test("the shared Worker exposes Admin health under /admin/health", async () => {
  const request = new Request("https://barq.example/admin/health");
  const response = await handleSharedAdminRequest(request, {});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, service: "barq-admin" });
});

test("Admin preflight is handled before the consumer API's generic CORS path", async () => {
  const origin = "https://admin.example";
  const request = new Request("https://barq.example/admin/v1/auth/exchange", {
    method: "OPTIONS",
    headers: { Origin: origin, "Access-Control-Request-Method": "POST" }
  });
  const response = await handleSharedAdminRequest(request, {
    BARQ_ADMIN_ALLOWED_ORIGIN: origin
  });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), origin);
  assert.match(response.headers.get("Access-Control-Allow-Methods") || "", /POST/);
  assert.match(response.headers.get("Access-Control-Allow-Methods") || "", /PUT/);
});

test("Admin routes receive the shared DB binding and fail closed if it is absent", async () => {
  const request = new Request("https://barq.example/admin/v1/workspace");
  const response = await handleSharedAdminRequest(request, {});
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "admin_database_unavailable" });
});

test("shared Worker dispatches only the explicitly named Admin queues", async () => {
  const acked = [];
  const batch = {
    queue: "admin-tasks-custom",
    messages: [{ body: null, ack() { acked.push(true); }, retry() {} }]
  };
  assert.equal(await handleSharedAdminQueue(batch, {
    BARQ_ADMIN_TASK_QUEUE_NAME: "admin-tasks-custom",
    BARQ_ADMIN_DEAD_LETTER_QUEUE_NAME: "admin-dlq-custom"
  }), true);
  assert.deepEqual(acked, [true]);
  assert.equal(await handleSharedAdminQueue({ ...batch, queue: "unrelated-queue" }, {}), false);
});

test("shared Worker refuses standalone Preview queues unless explicitly configured", async () => {
  const acked = [];
  const batch = {
    queue: "barq-admin-preview-dlq",
    messages: [{ body: null, ack() { acked.push(true); }, retry() {} }]
  };
  assert.equal(await handleSharedAdminQueue(batch, {}), false);
  assert.deepEqual(acked, []);
  assert.equal(await handleSharedAdminQueue({
    ...batch,
    queue: "barq-admin-preview-tasks"
  }, {}), false);
  assert.deepEqual(acked, []);
});


test("shared Admin runtime forwards the dedicated Preview queue binding and routing names", () => {
  const queue = { send() {} };
  const env = createSharedAdminEnvironment({
    DB: { prepare() {} },
    ADMIN_TASK_QUEUE: queue,
    BARQ_ADMIN_TASK_QUEUE_NAME: "barq-api-phase2-test-admin-tasks",
    BARQ_ADMIN_DEAD_LETTER_QUEUE_NAME: "barq-api-phase2-test-admin-dlq"
  });
  assert.equal(env.ADMIN_TASK_QUEUE, queue);
  assert.equal(env.BARQ_ADMIN_TASK_QUEUE_NAME, "barq-api-phase2-test-admin-tasks");
  assert.equal(env.BARQ_ADMIN_DEAD_LETTER_QUEUE_NAME, "barq-api-phase2-test-admin-dlq");
});
