import test from "node:test";
import assert from "node:assert/strict";
import {
  createAiProvider,
  createChatCompletionsTransport,
  createDatabaseProvider,
  createLibsqlDatabaseProvider,
  createObjectStorageProvider,
  createObjectStorageUrl,
  createPushProvider,
  createBackgroundTaskScheduler,
  runScheduledTasks
} from "../src/src/runtime_adapters.js";

test("AI provider preserves the binding context and fails closed when absent", async () => {
  const binding = { marker: "bound", async run(model, input) { return { marker: this.marker, model, input }; } };
  const provider = createAiProvider(binding);
  assert.equal(provider.isAvailable(), true);
  assert.deepEqual(await provider.run("model-a", { prompt: "hello" }), {
    marker: "bound", model: "model-a", input: { prompt: "hello" }
  });
  assert.equal(createAiProvider(null).isAvailable(), false);
  await assert.rejects(() => createAiProvider(null).run("model-a", {}), /not configured/);
});

test("Chat-completions transport sends secure chat requests and normalizes the answer", async () => {
  const calls = [];
  const provider = createChatCompletionsTransport({
    apiKey: "server-only-test-key",
    baseUrl: "https://ai.example/v1/",
    fetchImpl: async (url, init) => {
      calls.push({ url, init, payload: JSON.parse(init.body) });
      return new Response(JSON.stringify({
        choices: [{ message: { content: "  Brain response  " } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
  });
  assert.equal(provider.isAvailable(), true);
  const result = await provider.run("test-model", {
    messages: [
      { role: "system", content: "Be safe" },
      { role: "user", content: "Hello" }
    ],
    max_tokens: 3000
  });
  assert.deepEqual(result, { response: "Brain response" });
  assert.equal(calls[0].url, "https://ai.example/v1/chat/completions");
  assert.equal(calls[0].init.headers.Authorization, "Bearer server-only-test-key");
  assert.equal(calls[0].payload.model, "test-model");
  assert.equal(calls[0].payload.max_tokens, 3000);
  assert.deepEqual(calls[0].payload.messages[1], { role: "user", content: "Hello" });
  assert.equal(createChatCompletionsTransport({ apiKey: "" }), null);
  assert.throws(() => createChatCompletionsTransport({
    apiKey: "key", baseUrl: "http://remote.example/v1"
  }), /HTTPS/);
  await assert.rejects(() => provider.run("test-model", { messages: [] }), /valid chat messages/);
});

test("Chat-completions transport keeps vision analysis on its configured endpoint", async () => {
  const calls = [];
  const provider = createChatCompletionsTransport({
    apiKey: "server-only-test-key",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    visionModel: "vision-model",
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, body });
      return new Response(JSON.stringify({ choices: [{ message: { content: "Image understood" } }] }), { status: 200 });
    }
  });
  const vision = await provider.run("cloudflare-vision-model", {
    messages: [{ role: "user", content: "Describe this" }],
    image: "data:image/png;base64,aGVsbG8="
  });
  assert.deepEqual(vision, { response: "Image understood" });
  assert.equal(calls[0].body.model, "vision-model");
  assert.deepEqual(calls[0].body.messages[0].content[1], {
    type: "image_url",
    image_url: { url: "data:image/png;base64,aGVsbG8=" }
  });


});

test("Chat-completions transport fails closed on provider and response errors", async () => {
  const failed = createChatCompletionsTransport({
    apiKey: "secret",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    fetchImpl: async () => new Response("private provider details", { status: 429 })
  });
  await assert.rejects(() => failed.run("model", {
    messages: [{ role: "user", content: "Hi" }]
  }), /ai_provider_http_429/);
  const empty = createChatCompletionsTransport({
    apiKey: "secret",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    fetchImpl: async () => new Response(JSON.stringify({ choices: [] }), { status: 200 })
  });
  await assert.rejects(() => empty.run("model", {
    messages: [{ role: "user", content: "Hi" }]
  }), /ai_provider_empty_response/);
});

test("database provider exposes the supported SQL operations", async () => {
  const calls = [];
  const binding = {
    prepare(sql) { calls.push(["prepare", sql]); return { first: async () => ({ barq_ready: 1 }) }; },
    batch(items) { calls.push(["batch", items]); return items; },
    exec(sql) { calls.push(["exec", sql]); return sql; }
  };
  const db = createDatabaseProvider(binding);
  assert.equal(await db.healthCheck(), true);
  assert.deepEqual(await db.batch(["statement"]), ["statement"]);
  assert.equal(await db.exec("SELECT 1"), "SELECT 1");
  assert.equal(calls[0][0], "prepare");
  assert.equal(createDatabaseProvider(null), null);
  assert.throws(() => db.prepare(""), /SQL statement is required/);

  // An alternate runtime can inject the same narrow SQL capability contract.
  const alternateCalls = [];
  const alternate = createDatabaseProvider({
    prepare(sql) {
      const statement = {
        first: async () => ({ barq_ready: 1 }),
        bind(...params) {
          alternateCalls.push({ sql, params });
          return {
            first: async () => ({ barq_ready: 1 }),
            all: async () => ({ results: [] }),
            run: async () => ({ success: true })
          };
        }
      };
      return statement;
    },
    batch: async statements => statements.map(() => ({ success: true })),
    exec: async sql => ({ success: true, sql })
  });
  assert.equal(await alternate.healthCheck(), true);
  const statement = alternate.prepare("SELECT ? AS value").bind(7);
  assert.deepEqual(await statement.first(), { barq_ready: 1 });
  assert.deepEqual(await statement.all(), { results: [] });
  assert.deepEqual(await statement.run(), { success: true });
  assert.equal(alternateCalls[0].sql, "SELECT ? AS value");
  assert.deepEqual(alternateCalls[0].params, [7]);

  const limited = createDatabaseProvider({ prepare: sql => ({ sql }) });
  await assert.rejects(() => limited.batch([]), /not supported/);
  await assert.rejects(() => limited.exec("SELECT 1"), /not supported/);
});

test("libSQL adapter exposes D1-compatible prepared statements and atomic batches", async () => {
  const calls = [];
  const client = {
    async execute(statement) {
      calls.push(["execute", statement]);
      if (statement === "SELECT 1 AS barq_ready" || statement.sql === "SELECT 1 AS barq_ready") {
        return { rows: [{ barq_ready: 1 }] };
      }
      return { rows: [{ value: statement.args?.[0] ?? null }], rowsAffected: 1 };
    },
    async batch(statements, mode) {
      calls.push(["batch", statements, mode]);
      return statements.map(() => ({ rowsAffected: 1 }));
    },
    async executeMultiple(sql) {
      calls.push(["executeMultiple", sql]);
      return { ok: true };
    }
  };
  const db = createLibsqlDatabaseProvider(client);
  assert.equal(await db.healthCheck(), true);
  const statement = db.prepare("SELECT ? AS value").bind(42);
  assert.deepEqual(await statement.first(), { value: 42 });
  assert.deepEqual((await statement.all()).results, [{ value: 42 }]);
  const runResult = await statement.run();
  assert.equal(runResult.success, true);
  assert.equal(runResult.meta.changes, 1);
  const batch = await db.batch([
    db.prepare("INSERT INTO messages(id) VALUES (?)").bind("m1"),
    db.prepare("INSERT INTO messages(id) VALUES (?)").bind("m2")
  ]);
  assert.equal(batch.length, 2);
  assert.equal(batch[0].meta.changes, 1);
  assert.equal(calls.find(call => call[0] === "batch")[2], "write");
  assert.deepEqual(calls.find(call => call[0] === "batch")[1].map(item => item.args), [["m1"], ["m2"]]);
  assert.deepEqual(await db.exec("CREATE TABLE sample(id TEXT)"), { ok: true });
  await assert.rejects(() => db.batch([{}]), /prepared by this provider/);
  assert.throws(() => createLibsqlDatabaseProvider({}), /execute and batch/);

  const singleStatementOnlyClient = {
    async execute() { return { rows: [] }; },
    async batch() { return []; }
  };
  const limitedDb = createLibsqlDatabaseProvider(singleStatementOnlyClient);
  await assert.rejects(
    () => limitedDb.exec("CREATE TABLE a(id INTEGER); CREATE TABLE b(id INTEGER);"),
    /executeMultiple is required/
  );
});

test("object storage URLs are internal to the Cloudflare R2 binding", () => {
  const env = { MEDIA_BUCKET: {} };
  assert.equal(
    createObjectStorageUrl(env, "users/u1/profile photo.png"),
    "https://r2.internal/users/u1/profile%20photo.png"
  );
  assert.equal(
    createObjectStorageUrl(env, "chat/a+b.png", { versionId: "v1" }),
    "https://r2.internal/chat/a%2Bb.png?versionId=v1"
  );
  assert.throws(() => createObjectStorageUrl(env, "/absolute/key"), /safe relative object key/);
  assert.throws(() => createObjectStorageUrl(env, "../private/file"), /safe relative object key/);
  assert.throws(() => createObjectStorageUrl(env, "folder\\file"), /safe relative object key/);
  assert.throws(() => createObjectStorageUrl({}, "chat/file.bin"), /Cloudflare R2 media bucket/);
});

test("object storage provider exposes neutral get put delete head post and request operations", async () => {
  const calls = [];
  const provider = createObjectStorageProvider({
    urlFor: (key, query = {}) => {
      const url = new URL("https://objects.example/bucket/" + key);
      for (const [name, value] of Object.entries(query)) url.searchParams.set(name, String(value));
      return url.toString();
    },
    request: async (url, init) => {
      calls.push({ url, init });
      return new Response("ok", { status: 200 });
    }
  });
  await provider.get("a.png");
  await provider.put("b.png", "bytes", { "Content-Type": "image/png" });
  await provider.delete("c.png", { uploadId: "upload-1" });
  await provider.head("d.png");
  await provider.post("e.png", "<xml>", { "Content-Type": "application/xml" }, { uploads: "" });
  await provider.request("f.png", { method: "PATCH" }, { versionId: "v1" });
  await provider.fetchUrl("https://signed.example/existing-object?signature=kept", { method: "GET" });
  assert.equal(calls[6].url, "https://signed.example/existing-object?signature=kept");
  assert.equal(calls[6].init.method, "GET");
  assert.deepEqual(calls.map(call => new URL(call.url).pathname), [
    "/bucket/a.png", "/bucket/b.png", "/bucket/c.png", "/bucket/d.png", "/bucket/e.png", "/bucket/f.png", "/existing-object"
  ]);
  assert.deepEqual(calls.map(call => call.init.method), ["GET", "PUT", "DELETE", "HEAD", "POST", "PATCH", "GET"]);
  assert.equal(new URL(calls[2].url).searchParams.get("uploadId"), "upload-1");
  assert.equal(new URL(calls[4].url).searchParams.has("uploads"), true);
  assert.equal(new URL(calls[5].url).searchParams.get("versionId"), "v1");
  assert.equal(calls[1].init.body, "bytes");
});

test("push provider delegates requests to the injected transport", async () => {
  const calls = [];
  const provider = createPushProvider(async (url, init) => {
    calls.push({ url, init });
    return new Response("ok", { status: 200 });
  });
  const response = await provider.request("https://push.example/send", { method: "POST" });
  assert.equal(response.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://push.example/send");
  assert.throws(() => createPushProvider(null), /fetch-compatible/);
});

test("background scheduler registers tasks only when waitUntil is available", async () => {
  let registered;
  const scheduler = createBackgroundTaskScheduler({
    waitUntil(promise) { registered = promise; }
  });
  let ran = false;
  assert.equal(scheduler.schedule(async () => { ran = true; }), true);
  await registered;
  assert.equal(ran, true);
  assert.equal(createBackgroundTaskScheduler(null).schedule(async () => {}), false);
  assert.throws(() => scheduler.schedule(null), /must be a function/);
});


test("scheduled task runner isolates failures and continues later maintenance jobs", async () => {
  const events = [];
  const logger = {
    log(message, result) { events.push(["log", message, result]); },
    error(message, error) { events.push(["error", message, error.message]); }
  };
  const results = await runScheduledTasks([
    { name: "first", run: async () => "ok" },
    { name: "broken", run: async () => { throw new Error("temporary failure"); } },
    { name: "last", run: async () => "still-running" }
  ], logger);
  assert.deepEqual(results.map(item => [item.name, item.ok]), [
    ["first", true], ["broken", false], ["last", true]
  ]);
  assert.equal(events.length, 3);
  assert.equal(events[1][0], "error");
  assert.equal(events[2][1], "last:");
  await assert.rejects(() => runScheduledTasks([{ name: "bad" }]), /name and run function/);
  await assert.rejects(() => runScheduledTasks(null), /array/);
});
