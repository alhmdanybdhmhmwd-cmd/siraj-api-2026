import test from "node:test";
import assert from "node:assert/strict";
import { createAiProvider, createChatCompletionsTransport, createDatabaseProvider, createObjectStorageClient } from "./runtime_adapters.js";

test("AI adapter reports unavailable when no provider is configured", async () => {
  const provider = createAiProvider(null);
  assert.equal(provider.isAvailable(), false);
  await assert.rejects(provider.run("model", {}), /not configured/);
});

test("AI adapter preserves provider model, input, and result", async () => {
  const expected = { text: "hello" };
  const calls = [];
  const provider = createAiProvider({
    async run(model, input) {
      calls.push({ model, input });
      return expected;
    }
  });
  const input = { messages: [{ role: "user", content: "hello" }] };
  assert.equal(provider.isAvailable(), true);
  assert.equal(await provider.run("summary-model", input), expected);
  assert.deepEqual(calls, [{ model: "summary-model", input }]);
});

test("AI adapter binds provider method receiver", async () => {
  const binding = {
    marker: "bound",
    async run() { return this.marker; }
  };
  assert.equal(await createAiProvider(binding).run("model", {}), "bound");
});


test("database adapter exposes the BARQ SQL capability contract", async () => {
  const calls = [];
  const binding = {
    prepare(sql) {
      calls.push(["prepare", sql]);
      return {
        bind(...values) {
          calls.push(["bind", values]);
          return this;
        },
        async first() { return { barq_ready: 1 }; },
        async all() { return { results: [] }; },
        async run() { return { success: true }; }
      };
    },
    async batch(statements) { calls.push(["batch", statements.length]); return []; },
    async exec(sql) { calls.push(["exec", sql]); return { success: true }; }
  };
  const db = createDatabaseProvider(binding);
  assert.ok(db);
  assert.equal(await db.healthCheck(), true);
  await db.prepare("SELECT ?").bind(7).first();
  await db.batch([{}, {}]);
  await db.exec("CREATE TABLE test (id INTEGER)");
  assert.deepEqual(calls, [
    ["prepare", "SELECT 1 AS barq_ready"],
    ["prepare", "SELECT ?"],
    ["bind", [7]],
    ["batch", 2],
    ["exec", "CREATE TABLE test (id INTEGER)"]
  ]);
});

test("database adapter fails closed when no SQL provider is configured", () => {
  assert.equal(createDatabaseProvider(null), null);
  assert.equal(createDatabaseProvider({}), null);
});

test("object storage adapter injects S3-compatible transport and credentials", () => {
  let received;
  class FakeStorageClient {
    constructor(options) { received = options; }
  }
  const client = createObjectStorageClient({
    TIGRIS_ACCESS_KEY_ID: "preview-access",
    TIGRIS_SECRET_ACCESS_KEY: "preview-secret"
  }, FakeStorageClient);
  assert.ok(client instanceof FakeStorageClient);
  assert.deepEqual(received, {
    accessKeyId: "preview-access",
    secretAccessKey: "preview-secret",
    service: "s3",
    region: "auto",
    retries: 2
  });
  assert.throws(() => createObjectStorageClient({}, FakeStorageClient), /credentials/);
});


test("chat-completions transport retries Gemini 503 twice then returns the response", async () => {
  const statuses = [503, 503, 200];
  const calls = [];
  const provider = (await import("./runtime_adapters.js")).createChatCompletionsTransport({
    apiKey: "test-secret-key",
    baseUrl: "https://example.test/v1",
    chatModel: "test-model",
    retry503Attempts: 3,
    retry503DelayMs: 0,
    requestTimeoutMs: 25000,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      const status = statuses.shift();
      return new Response(
        status === 200
          ? JSON.stringify({ choices: [{ message: { content: "جاهز" } }] })
          : JSON.stringify({ error: "temporarily unavailable" }),
        { status, headers: { "Content-Type": "application/json" } }
      );
    }
  });
  assert.deepEqual(await provider.run("test-model", {
    messages: [{ role: "user", content: "test" }]
  }), { response: "جاهز" });
  assert.equal(calls.length, 3);
  assert.equal(calls[0].url, "https://example.test/v1/chat/completions");
});

test("chat-completions transport emits safe per-attempt telemetry with retry metadata", async () => {
  const events = [];
  let calls = 0;
  const provider = createChatCompletionsTransport({
    apiKey: "test-secret-key",
    baseUrl: "https://example.test/v1",
    provider: "gemini",
    chatModel: "gemini-test",
    retry503Attempts: 2,
    retry503DelayMs: 0,
    fetchImpl: async () => {
      calls++;
      if (calls === 1) {
        return new Response(JSON.stringify({ error: "temporarily unavailable" }), {
          status: 503,
          headers: { "x-goog-request-id": "google-request-123" }
        });
      }
      return new Response(JSON.stringify({
        choices: [{ message: { content: "OK" } }]
      }), { status: 200 });
    }
  });
  const result = await provider.run("gemini-test", {
    messages: [{ role: "user", content: "private prompt" }],
    onAttempt: event => events.push(event)
  });
  assert.deepEqual(result, { response: "OK" });
  assert.equal(events.length, 2);
  assert.deepEqual(
    events.map(({ attempt, status, outcome, retryReason }) =>
      ({ attempt, status, outcome, retryReason })),
    [
      { attempt: 1, status: 503, outcome: "http_error", retryReason: "service_unavailable_retry" },
      { attempt: 2, status: 200, outcome: "response_received", retryReason: undefined }
    ]
  );
  assert.equal(events[0].provider, "gemini");
  assert.equal(events[0].model, "gemini-test");
  assert.equal(events[0].upstreamRequestId, "google-request-123");
  const telemetry = JSON.stringify(events);
  assert.equal(telemetry.includes("private prompt"), false);
  assert.equal(telemetry.includes("test-secret-key"), false);
});

test("final Gemini 503 includes attempt count and elapsed diagnostics", async () => {
  const events = [];
  let calls = 0;
  const provider = createChatCompletionsTransport({
    apiKey: "test-secret-key",
    baseUrl: "https://example.test/v1",
    provider: "gemini",
    retry503Attempts: 2,
    retry503DelayMs: 0,
    fetchImpl: async () => {
      calls++;
      return new Response(JSON.stringify({ error: "temporarily unavailable" }), {
        status: 503,
        headers: { "x-goog-request-id": "google-final-503" }
      });
    }
  });
  await assert.rejects(
    provider.run("gemini-test", {
      messages: [{ role: "user", content: "private prompt" }],
      onAttempt: event => events.push(event)
    }),
    error => {
      assert.equal(error.message, "ai_provider_http_503");
      assert.equal(error.provider, "gemini");
      assert.equal(error.status, 503);
      assert.equal(error.attemptCount, 2);
      assert.ok(Number.isSafeInteger(error.totalElapsedMs));
      assert.equal(error.upstreamRequestId, "google-final-503");
      return true;
    }
  );
  assert.equal(calls, 2);
  assert.equal(events.length, 2);
  assert.equal(events[0].retryReason, "service_unavailable_retry");
  assert.equal(events[1].status, 503);
  assert.equal(events[1].retryReason, undefined);
});

test("chat-completions transport does not retry non-503 responses", async () => {
  let calls = 0;
  const provider = (await import("./runtime_adapters.js")).createChatCompletionsTransport({
    apiKey: "test-secret-key",
    baseUrl: "https://example.test/v1",
    retry503Attempts: 3,
    retry503DelayMs: 0,
    fetchImpl: async () => {
      calls++;
      return new Response(JSON.stringify({ error: "bad request" }), { status: 400 });
    }
  });
  await assert.rejects(
    provider.run("test-model", { messages: [{ role: "user", content: "test" }] }),
    /ai_provider_http_400/
  );
  assert.equal(calls, 1);
});


test("chat-completions transport defaults to a 60-second request timeout", async () => {
  const originalTimeout = AbortSignal.timeout;
  let observedTimeout = null;
  AbortSignal.timeout = milliseconds => {
    observedTimeout = milliseconds;
    return new AbortController().signal;
  };
  try {
    const transport = createChatCompletionsTransport({
      apiKey: "test-secret-key",
      baseUrl: "https://example.test/v1",
      chatModel: "test-model",
      fetchImpl: async () => new Response(JSON.stringify({
        choices: [{ message: { content: "OK" } }]
      }), { status: 200 })
    });
    await transport.run("test-model", {
      messages: [{ role: "user", content: "Hello" }]
    });
    assert.equal(observedTimeout, 60000);
  } finally {
    AbortSignal.timeout = originalTimeout;
  }
});

test("chat-completions transport retries one request timeout then returns the response", async () => {
  let calls = 0;
  const provider = (await import("./runtime_adapters.js")).createChatCompletionsTransport({
    apiKey: "test-secret-key",
    baseUrl: "https://example.test/v1",
    chatModel: "test-model",
    retry503Attempts: 2,
    retryTimeoutRetries: 1,
    retryTimeoutDelayMs: 0,
    requestTimeoutMs: 30000,
    fetchImpl: async () => {
      calls++;
      if (calls === 1) {
        const error = new Error("request timed out");
        error.name = "TimeoutError";
        throw error;
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: "جاهز" } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
  });
  assert.deepEqual(await provider.run("test-model", {
    messages: [{ role: "user", content: "test" }]
  }), { response: "جاهز" });
  assert.equal(calls, 2);
});

test("Gemini transport retries one transient network failure within its request budget", async () => {
  let calls = 0;
  const events = [];
  const provider = createChatCompletionsTransport({
    apiKey: "test-secret-key",
    baseUrl: "https://example.test/v1",
    provider: "gemini",
    retry503Attempts: 2,
    retryNetworkRetries: 1,
    retryNetworkDelayMs: 0,
    requestBudgetMs: 10000,
    fetchImpl: async () => {
      calls++;
      if (calls === 1) throw new TypeError("fetch failed");
      return new Response(JSON.stringify({ choices: [{ message: { content: "عاد الاتصال" } }] }), {
        status: 200, headers: { "Content-Type": "application/json" }
      });
    }
  });
  assert.deepEqual(await provider.run("test-model", {
    messages: [{ role: "user", content: "test" }],
    onAttempt: event => events.push(event)
  }), { response: "عاد الاتصال" });
  assert.equal(calls, 2);
  assert.equal(events[0].retryReason, "network_retry");
  assert.equal(events[1].outcome, "response_received");
});

test("Gemini network retry is bounded and does not retry when disabled", async () => {
  let calls = 0;
  const provider = createChatCompletionsTransport({
    apiKey: "test-secret-key",
    baseUrl: "https://example.test/v1",
    provider: "gemini",
    retryNetworkRetries: 1,
    retryNetworkDelayMs: 0,
    fetchImpl: async () => {
      calls++;
      throw new TypeError("fetch failed");
    }
  });
  await assert.rejects(
    provider.run("test-model", { messages: [{ role: "user", content: "test" }] }),
    error => error instanceof TypeError && error.attemptCount === 2
  );
  assert.equal(calls, 2);
  calls = 0;
  const noRetry = createChatCompletionsTransport({
    apiKey: "test-secret-key",
    baseUrl: "https://example.test/v1",
    provider: "gemini",
    retryNetworkRetries: 0,
    fetchImpl: async () => { calls++; throw new TypeError("fetch failed"); }
  });
  await assert.rejects(noRetry.run("test-model", {
    messages: [{ role: "user", content: "test" }]
  }), TypeError);
  assert.equal(calls, 1);
});

test("chat-completions transport stops after its single configured timeout retry", async () => {
  let calls = 0;
  const provider = (await import("./runtime_adapters.js")).createChatCompletionsTransport({
    apiKey: "test-secret-key",
    baseUrl: "https://example.test/v1",
    retry503Attempts: 2,
    retryTimeoutRetries: 1,
    retryTimeoutDelayMs: 0,
    fetchImpl: async () => {
      calls++;
      const error = new Error("request timed out");
      error.name = "TimeoutError";
      throw error;
    }
  });
  await assert.rejects(
    provider.run("test-model", { messages: [{ role: "user", content: "test" }] }),
    error => error?.name === "TimeoutError"
  );
  assert.equal(calls, 2);
});


test("Gemini quota exhaustion is surfaced safely and is never retried", async () => {
  let calls = 0;
  const provider = (await import("./runtime_adapters.js")).createChatCompletionsTransport({
    apiKey: "test-secret-key",
    baseUrl: "https://example.test/v1",
    provider: "gemini",
    retry503Attempts: 2,
    retryRateLimitRetries: 1,
    fetchImpl: async () => {
      calls++;
      return new Response(JSON.stringify({
        error: {
          code: 429,
          status: "RESOURCE_EXHAUSTED",
          message: "You exceeded your current quota. Sensitive provider details."
        }
      }), {
        status: 429,
        headers: { "Content-Type": "application/json", "Retry-After": "0" }
      });
    }
  });
  await assert.rejects(
    provider.run("gemini-3.8-flash", { messages: [{ role: "user", content: "private prompt" }] }),
    error => {
      assert.equal(error.message, "ai_provider_http_429");
      assert.equal(error.provider, "gemini");
      assert.equal(error.model, "gemini-3.8-flash");
      assert.equal(error.status, 429);
      assert.equal(error.providerFailure, "quota_exceeded");
      assert.equal(error.providerReason, "RESOURCE_EXHAUSTED");
      assert.equal(error.message.includes("Sensitive"), false);
      assert.equal(error.message.includes("private prompt"), false);
      assert.equal(error.message.includes("test-secret-key"), false);
      return true;
    }
  );
  assert.equal(calls, 1);
});

test("Gemini transient 429 honors Retry-After and retries only once", async () => {
  let calls = 0;
  const provider = (await import("./runtime_adapters.js")).createChatCompletionsTransport({
    apiKey: "test-secret-key",
    baseUrl: "https://example.test/v1",
    provider: "gemini",
    retryRateLimitRetries: 1,
    fetchImpl: async () => {
      calls++;
      if (calls === 1) {
        return new Response(JSON.stringify({
          error: { status: "RATE_LIMIT_EXCEEDED", message: "Rate limit exceeded" }
        }), {
          status: 429,
          headers: { "Content-Type": "application/json", "Retry-After": "0" }
        });
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: "تم الرد" } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
  });
  assert.deepEqual(await provider.run("gemini-3.8-flash", {
    messages: [{ role: "user", content: "hello" }]
  }), { response: "تم الرد" });
  assert.equal(calls, 2);
});

test("Gemini 429 without a transient reason or Retry-After is not retried", async () => {
  let calls = 0;
  const provider = (await import("./runtime_adapters.js")).createChatCompletionsTransport({
    apiKey: "test-secret-key",
    baseUrl: "https://example.test/v1",
    provider: "gemini",
    retryRateLimitRetries: 1,
    fetchImpl: async () => {
      calls++;
      return new Response(JSON.stringify({ error: { code: 429, message: "Request rejected" } }), {
        status: 429,
        headers: { "Content-Type": "application/json" }
      });
    }
  });
  await assert.rejects(provider.run("gemini-3.8-flash", {
    messages: [{ role: "user", content: "hello" }]
  }), error => error.message === "ai_provider_http_429" &&
    error.providerFailure === "rate_limited_unknown" &&
    error.providerReason === "HTTP_429_UNCLASSIFIED");
  assert.equal(calls, 1);
});


test("Generic RESOURCE_EXHAUSTED stays ambiguous unless quota details are explicit", async () => {
  let calls = 0;
  const provider = (await import("./runtime_adapters.js")).createChatCompletionsTransport({
    apiKey: "test-secret-key",
    baseUrl: "https://example.test/v1",
    provider: "gemini",
    retryRateLimitRetries: 1,
    fetchImpl: async () => {
      calls++;
      return new Response(JSON.stringify({
        error: { status: "RESOURCE_EXHAUSTED", message: "Resource exhausted" }
      }), { status: 429, headers: { "Content-Type": "application/json" } });
    }
  });
  await assert.rejects(provider.run("gemini-3.8-flash", {
    messages: [{ role: "user", content: "hello" }]
  }), error => error.message === "ai_provider_http_429" &&
    error.providerFailure === null && error.providerReason === "RESOURCE_EXHAUSTED");
  assert.equal(calls, 1);
});


test("Gemini rate limit with a long Retry-After is surfaced without retrying early", async () => {
  let calls = 0;
  const provider = (await import("./runtime_adapters.js")).createChatCompletionsTransport({
    apiKey: "test-secret-key",
    baseUrl: "https://example.test/v1",
    provider: "gemini",
    retryRateLimitRetries: 1,
    fetchImpl: async () => {
      calls++;
      return new Response(JSON.stringify({
        error: { status: "RATE_LIMIT_EXCEEDED", message: "Rate limit exceeded" }
      }), {
        status: 429,
        headers: { "Content-Type": "application/json", "Retry-After": "60" }
      });
    }
  });
  await assert.rejects(provider.run("gemini-3.8-flash", {
    messages: [{ role: "user", content: "hello" }]
  }), error => error.providerFailure === "rate_limited" &&
    error.retryAfterMs === 60000);
  assert.equal(calls, 1);
});


test("Gemini transport emits bounded safe per-attempt diagnostics for repeated 503", async () => {
  const events = [];
  let calls = 0;
  const provider = (await import("./runtime_adapters.js")).createChatCompletionsTransport({
    apiKey: "test-secret-key",
    baseUrl: "https://example.test/v1",
    provider: "gemini",
    retry503Attempts: 2,
    retry503DelayMs: 0,
    retryTimeoutRetries: 0,
    fetchImpl: async () => {
      calls++;
      return new Response(JSON.stringify({ error: { message: "upstream unavailable" } }), {
        status: 503,
        headers: { "Content-Type": "application/json", "x-goog-request-id": "google-test-id" }
      });
    }
  });
  await assert.rejects(provider.run("gemini-test-model", {
    messages: [{ role: "user", content: "private prompt" }],
    onAttempt: event => events.push(event)
  }), error => error.message === "ai_provider_http_503");
  assert.equal(calls, 2);
  assert.equal(events.length, 2);
  assert.deepEqual(events.map(event => event.status), [503, 503]);
  assert.equal(events[0].retryReason, "service_unavailable_retry");
  assert.equal(events[1].retryReason, undefined);
  assert.ok(events.every(event => Number.isInteger(event.elapsedMs) && event.elapsedMs >= 0));
  assert.ok(events.every(event => event.provider === "gemini"));
  assert.ok(events.every(event => !JSON.stringify(event).includes("private prompt")));
  assert.ok(events.every(event => !JSON.stringify(event).includes("test-secret-key")));
});

test("Gemini timeout emits diagnostic event and retries only once", async () => {
  const events = [];
  let calls = 0;
  const provider = (await import("./runtime_adapters.js")).createChatCompletionsTransport({
    apiKey: "test-secret-key",
    baseUrl: "https://example.test/v1",
    provider: "gemini",
    retry503Attempts: 2,
    retryTimeoutRetries: 1,
    retryTimeoutDelayMs: 0,
    fetchImpl: async () => {
      calls++;
      const error = new Error("request timed out");
      error.name = "TimeoutError";
      throw error;
    }
  });
  await assert.rejects(provider.run("gemini-test-model", {
    messages: [{ role: "user", content: "private prompt" }],
    onAttempt: event => events.push(event)
  }), error => error.name === "TimeoutError");
  assert.equal(calls, 2);
  assert.equal(events.length, 2);
  assert.deepEqual(events.map(event => event.outcome), ["timeout", "timeout"]);
  assert.equal(events[0].retryReason, "timeout_retry");
  assert.equal(events[1].retryReason, null);
});


test("Gemini retries stay inside the configured total request budget", async () => {
  const originalNow = Date.now;
  const originalTimeout = AbortSignal.timeout;
  let fakeNow = 1000;
  const timeoutValues = [];
  let calls = 0;
  Date.now = () => fakeNow;
  AbortSignal.timeout = milliseconds => {
    timeoutValues.push(milliseconds);
    return new AbortController().signal;
  };
  try {
    const provider = createChatCompletionsTransport({
      apiKey: "test-secret-key",
      baseUrl: "https://example.test/v1",
      provider: "gemini",
      retry503Attempts: 2,
      retry503DelayMs: 0,
      retryTimeoutRetries: 0,
      retryRateLimitRetries: 0,
      requestTimeoutMs: 60000,
      requestBudgetMs: 75000,
      fetchImpl: async () => {
        calls++;
        if (calls === 1) {
          fakeNow += 40000;
          return new Response("temporarily unavailable", { status: 503 });
        }
        return new Response(JSON.stringify({
          choices: [{ message: { content: "OK" } }]
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
    });
    assert.deepEqual(await provider.run("gemini-test-model", {
      messages: [{ role: "user", content: "private prompt" }]
    }), { response: "OK" });
    assert.deepEqual(timeoutValues, [60000, 35000]);
    assert.equal(calls, 2);
  } finally {
    Date.now = originalNow;
    AbortSignal.timeout = originalTimeout;
  }
});

test("Gemini timeout is not retried and retains provider identity", async () => {
  let calls = 0;
  const provider = createChatCompletionsTransport({
    apiKey: "test-secret-key",
    baseUrl: "https://example.test/v1",
    provider: "gemini",
    retry503Attempts: 2,
    retryTimeoutRetries: 0,
    requestTimeoutMs: 30000,
    requestBudgetMs: 75000,
    fetchImpl: async () => {
      calls++;
      const error = new Error("request timed out");
      error.name = "TimeoutError";
      throw error;
    }
  });
  await assert.rejects(provider.run("gemini-test-model", {
    messages: [{ role: "user", content: "private prompt" }]
  }), error => {
    assert.equal(error.name, "TimeoutError");
    assert.equal(error.provider, "gemini");
    assert.equal(error.model, "gemini-test-model");
    assert.ok(error.totalElapsedMs >= 0);
    return true;
  });
  assert.equal(calls, 1);
});


test("Gemini stops retrying when the shared request budget is exhausted", async () => {
  const originalNow = Date.now;
  const originalTimeout = AbortSignal.timeout;
  let fakeNow = 1000;
  let calls = 0;
  Date.now = () => fakeNow;
  AbortSignal.timeout = () => new AbortController().signal;
  try {
    const provider = createChatCompletionsTransport({
      apiKey: "test-secret-key",
      baseUrl: "https://example.test/v1",
      provider: "gemini",
      retry503Attempts: 2,
      retry503DelayMs: 0,
      retryTimeoutRetries: 0,
      retryRateLimitRetries: 0,
      requestTimeoutMs: 30000,
      requestBudgetMs: 75000,
      fetchImpl: async () => {
        calls++;
        fakeNow += 75000;
        return new Response("temporarily unavailable", { status: 503 });
      }
    });
    await assert.rejects(provider.run("gemini-test-model", {
      messages: [{ role: "user", content: "private prompt" }]
    }), error => {
      assert.equal(error.name, "TimeoutError");
      assert.equal(error.provider, "gemini");
      assert.equal(error.model, "gemini-test-model");
      assert.equal(error.attemptCount, 1);
      assert.equal(error.totalElapsedMs, 75000);
      return true;
    });
    assert.equal(calls, 1);
  } finally {
    Date.now = originalNow;
    AbortSignal.timeout = originalTimeout;
  }
});
