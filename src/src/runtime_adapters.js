/**
 * Provider-neutral AI capability contract.
 *
 * Worker bindings and independent runtime providers can implement the same
 * { run(model, input) } contract. Keep provider-specific SDKs outside domain
 * handlers so the API can be hosted beyond Cloudflare without changing routes.
 */
export function createAiProvider(binding) {
  const run = binding && typeof binding.run === "function"
    ? binding.run.bind(binding)
    : null;

  return Object.freeze({
    isAvailable() {
      return Boolean(run);
    },
    async run(model, input) {
      if (!run) throw new Error("AI provider is not configured");
      return run(model, input);
    }
  });
}

function parseProviderRetryAfter(value, now = Date.now()) {
  if (typeof value !== "string" || !value.trim()) return null;
  const seconds = Number(value.trim());
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(86400000, Math.round(seconds * 1000));
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, Math.min(86400000, date - now)) : null;
}

function inspectProviderErrorPayload(payload) {
  const error = payload && typeof payload === "object" && payload.error &&
    typeof payload.error === "object" ? payload.error : {};
  const details = Array.isArray(error.details) ? error.details : [];
  const candidates = [
    error.status, error.type, error.code,
    ...details.flatMap(item => item && typeof item === "object"
      ? [item.reason, item.metadata?.reason, item["@type"]]
      : []),
    error.message
  ].filter(value => typeof value === "string").map(value => value.slice(0, 500));
  const joined = candidates.join(" ").toUpperCase();
  const quota = /QUOTA_EXCEEDED|QUOTA_FAILURE|CURRENT QUOTA|QUOTA LIMIT|EXCEEDED YOUR CURRENT QUOTA/.test(joined);
  const rateLimited = !quota && /RATE_LIMIT_EXCEEDED|USER_RATE_LIMIT_EXCEEDED|TOO MANY REQUESTS|RATE LIMIT/.test(joined);
  const reason = candidates.map(value => value.toUpperCase().match(/[A-Z][A-Z0-9_]{2,63}/g) || [])
    .flat().find(value => /^(RESOURCE_EXHAUSTED|QUOTA_EXCEEDED|QUOTA_FAILURE|RATE_LIMIT_EXCEEDED|USER_RATE_LIMIT_EXCEEDED|TOO_MANY_REQUESTS)$/.test(value)) || null;
  return { failure: quota ? "quota_exceeded" : rateLimited ? "rate_limited" : null, reason };
}

function createProviderHttpError(response, metadata = {}) {
  const error = new Error("ai_provider_http_" + response.status);
  error.status = response.status;
  error.provider = metadata.provider || "unknown";
  error.model = typeof metadata.model === "string" ? metadata.model.slice(0, 120) : "";
  error.retryAfterMs = parseProviderRetryAfter(response.headers?.get?.("Retry-After"));
  error.upstreamRequestId = response.headers?.get?.("x-goog-request-id") ||
    response.headers?.get?.("x-request-id") || response.headers?.get?.("request-id") || null;
  return response.text().then(text => {
    let payload = null;
    try { payload = JSON.parse(text.slice(0, 16384)); } catch {}
    const inspected = inspectProviderErrorPayload(payload);
    // HTTP 429 is definitive rate limiting, but Google may omit a machine-readable
    // quota/rate reason in some OpenAI-compatible error envelopes. Preserve that
    // uncertainty explicitly; callers must not retry an unclassified 429.
    error.providerFailure = inspected.failure ||
      (response.status === 429 && !inspected.reason
        ? (error.retryAfterMs !== null ? "rate_limited" : "rate_limited_unknown")
        : null);
    error.providerReason = inspected.reason ||
      (response.status === 429 ? "HTTP_429_UNCLASSIFIED" : null);
    return error;
  });
}

/**
 * Chat-completions transport used only with explicitly configured Gemini/Groq endpoints.
 * Credentials are supplied server-side and are never returned or included in errors.
 */
export function createChatCompletionsTransport({
  apiKey,
  baseUrl,
  chatModel = "",
  visionModel = chatModel,
  provider = "unknown",
  fetchImpl = globalThis.fetch,
  retry503Attempts = 1,
  retry503DelayMs = 500,
  retryTimeoutRetries = 0,
  retryTimeoutDelayMs = 500,
  retryNetworkRetries = 0,
  retryNetworkDelayMs = 500,
  retryRateLimitRetries = 1,
  requestTimeoutMs = 60000,
  requestBudgetMs = 75000
} = {}) {
  const secret = typeof apiKey === "string" ? apiKey.trim() : "";
  if (!secret) return null;
  if (typeof fetchImpl !== "function") throw new TypeError("AI transport must be fetch-compatible");

  let endpoint = String(baseUrl || "").trim();
  while (endpoint.endsWith("/")) endpoint = endpoint.slice(0, -1);
  const parsedEndpoint = new URL(endpoint);
  if (parsedEndpoint.protocol !== "https:" && parsedEndpoint.hostname !== "localhost" &&
      parsedEndpoint.hostname !== "127.0.0.1") {
    throw new TypeError("AI provider endpoint must use HTTPS");
  }
  const chatUrl = endpoint.endsWith("/chat/completions")
    ? endpoint
    : endpoint + "/chat/completions";
  const headers = {
    "Authorization": "Bearer " + secret,
    "Content-Type": "application/json",
    "Accept": "application/json"
  };
  const readJson = async (response, model) => {
    if (!response.ok) throw await createProviderHttpError(response, { provider, model });
    try { return await response.json(); }
    catch { throw new Error("ai_provider_invalid_response"); }
  };

  return Object.freeze({
    isAvailable() { return true; },
    async run(model, input = {}) {
      const messages = Array.isArray(input.messages) ? input.messages : null;
      if (!messages || messages.length < 1 ||
          messages.some(item => !item || !["system", "user", "assistant"].includes(item.role))) {
        throw new TypeError("AI request requires valid chat messages");
      }
      const normalizedMessages = messages.map(item => ({ ...item }));
      let selectedModel = typeof model === "string" ? model.trim() : "";
      if (typeof input.image === "string" && input.image.startsWith("data:image/")) {
        selectedModel = visionModel || chatModel;
        let lastUser = -1;
        for (let index = normalizedMessages.length - 1; index >= 0; index--) {
          if (normalizedMessages[index].role === "user") { lastUser = index; break; }
        }
        if (lastUser < 0 || typeof normalizedMessages[lastUser].content !== "string") {
          throw new TypeError("Vision request requires a text user message");
        }
        normalizedMessages[lastUser] = {
          role: "user",
          content: [
            { type: "text", text: normalizedMessages[lastUser].content },
            { type: "image_url", image_url: { url: input.image } }
          ]
        };
      } else if (normalizedMessages.some(item => typeof item.content !== "string")) {
        throw new TypeError("AI chat message content must be text");
      }
      if (!selectedModel) selectedModel = chatModel;
      if (!selectedModel) throw new TypeError("AI request requires a model");
      const maxTokens = Number.isSafeInteger(input.max_tokens)
        ? Math.max(1, Math.min(input.max_tokens, 8192))
        : 2048;
      const requestBody = JSON.stringify({
        model: selectedModel,
        messages: normalizedMessages,
        max_tokens: maxTokens
      });
      const maxAttempts = Number.isSafeInteger(retry503Attempts)
        ? Math.max(1, Math.min(retry503Attempts, 3))
        : 1;
      const requestedTimeoutMs = Number.isSafeInteger(input.requestTimeoutMs)
        ? input.requestTimeoutMs
        : requestTimeoutMs;
      const timeoutMs = Number.isSafeInteger(requestedTimeoutMs)
        ? Math.max(1000, Math.min(requestedTimeoutMs, 180000))
        : 60000;
      const maxTimeoutRetries = Number.isSafeInteger(retryTimeoutRetries)
        ? Math.max(0, Math.min(retryTimeoutRetries, 2))
        : 0;
      const timeoutDelayMs = Number.isSafeInteger(retryTimeoutDelayMs)
        ? Math.max(0, Math.min(retryTimeoutDelayMs, 5000))
        : 500;
      const maxNetworkRetries = Number.isSafeInteger(retryNetworkRetries)
        ? Math.max(0, Math.min(retryNetworkRetries, 2))
        : 0;
      const networkDelayMs = Number.isSafeInteger(retryNetworkDelayMs)
        ? Math.max(0, Math.min(retryNetworkDelayMs, 5000))
        : 500;
      const maxRateRetries = Number.isSafeInteger(retryRateLimitRetries)
        ? Math.max(0, Math.min(retryRateLimitRetries, 1))
        : 1;
      const maxTotalAttempts = maxAttempts + maxTimeoutRetries + maxNetworkRetries + maxRateRetries;
      let timeoutRetriesUsed = 0;
      let networkRetriesUsed = 0;
      let rateRetriesUsed = 0;
      let serviceRetriesUsed = 0;
      let response;
      const requestStartedAt = Date.now();
      let attemptsMade = 0;
      const reportAttempt = details => {
        try {
          if (typeof input.onAttempt === "function") {
            input.onAttempt({ provider, model: selectedModel, ...details });
          }
        } catch {}
      };
      const requestedBudgetMs = Number.isSafeInteger(requestBudgetMs)
        ? Math.max(1000, Math.min(requestBudgetMs, 170000))
        : 75000;
      const attachTiming = error => {
        if (error && typeof error === "object") {
          error.totalElapsedMs = Math.max(0, Date.now() - requestStartedAt);
          error.attemptCount = attemptsMade;
          if (!error.provider) error.provider = provider;
          if (!error.model) error.model = selectedModel;
        }
        return error;
      };
      for (let attempt = 1; attempt <= maxTotalAttempts; attempt++) {
        const elapsedBeforeAttempt = Math.max(0, Date.now() - requestStartedAt);
        const remainingBudgetMs = requestedBudgetMs - elapsedBeforeAttempt;
        if (remainingBudgetMs <= 0) {
          const budgetError = new Error("ai_provider_request_budget_exceeded");
          budgetError.name = "TimeoutError";
          throw attachTiming(budgetError);
        }
        const attemptTimeoutMs = Math.max(1, Math.min(timeoutMs, remainingBudgetMs));
        attemptsMade = attempt;
        const attemptStartedAt = Date.now();
        try {
          response = await fetchImpl(chatUrl, {
            method: "POST",
            headers,
            body: requestBody,
            signal: AbortSignal.timeout(attemptTimeoutMs)
          });
        } catch (error) {
          const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
          const networkFailure = !timedOut && (
            error?.name === "TypeError" ||
            /fetch failed|network|connection|dns|resolve/i.test(
              typeof error?.message === "string" ? error.message : ""
            )
          );
          const retryTimeout = timedOut && timeoutRetriesUsed < maxTimeoutRetries;
          const retryNetwork = networkFailure && networkRetriesUsed < maxNetworkRetries;
          const willRetry = (retryTimeout || retryNetwork) && attempt < maxTotalAttempts;
          reportAttempt({
            attempt,
            elapsedMs: Math.max(0, Date.now() - attemptStartedAt),
            status: null,
            outcome: timedOut ? "timeout" : "network_error",
            retryReason: willRetry ? (retryTimeout ? "timeout_retry" : "network_retry") : null,
            errorName: timedOut ? "TimeoutError" : "NetworkError"
          });
          if (!willRetry) throw attachTiming(error);
          if (retryTimeout) {
            timeoutRetriesUsed++;
            if (timeoutDelayMs > 0) await new Promise(resolve => setTimeout(resolve, timeoutDelayMs));
          } else {
            networkRetriesUsed++;
            if (networkDelayMs > 0) await new Promise(resolve => setTimeout(resolve, networkDelayMs));
          }
          continue;
        }
        if (response.status === 503 && serviceRetriesUsed + 1 < maxAttempts) {
          serviceRetriesUsed++;
          reportAttempt({
            attempt,
            elapsedMs: Math.max(0, Date.now() - attemptStartedAt),
            status: 503,
            outcome: "http_error",
            retryReason: "service_unavailable_retry",
            upstreamRequestId: response.headers?.get?.("x-goog-request-id") ||
              response.headers?.get?.("x-request-id") || response.headers?.get?.("request-id") || null,
            retryAfterMs: parseProviderRetryAfter(response.headers?.get?.("Retry-After"))
          });
          try { await response.body?.cancel(); } catch {}
          const baseDelay = Math.max(0, Math.min(retry503DelayMs, 5000)) * serviceRetriesUsed;
          const jitteredDelay = Math.round(baseDelay * (0.8 + Math.random() * 0.4));
          if (jitteredDelay > 0) await new Promise(resolve => setTimeout(resolve, jitteredDelay));
          continue;
        }
        if (response.status === 429 && rateRetriesUsed < maxRateRetries) {
          const retryError = await createProviderHttpError(response, { provider, model: selectedModel });
          const willRetry = retryError.providerFailure === "rate_limited" &&
            retryError.retryAfterMs !== null && retryError.retryAfterMs <= 5000;
          reportAttempt({
            attempt,
            elapsedMs: Math.max(0, Date.now() - attemptStartedAt),
            status: 429,
            outcome: "http_error",
            retryReason: willRetry ? "rate_limit_retry" : null,
            providerFailure: retryError.providerFailure,
            providerReason: retryError.providerReason,
            retryAfterMs: retryError.retryAfterMs,
            upstreamRequestId: retryError.upstreamRequestId
          });
          if (willRetry) {
            rateRetriesUsed++;
            if (retryError.retryAfterMs > 0) {
              await new Promise(resolve => setTimeout(resolve, retryError.retryAfterMs));
            }
            continue;
          }
          throw attachTiming(retryError);
        }
        reportAttempt({
          attempt,
          elapsedMs: Math.max(0, Date.now() - attemptStartedAt),
          status: response.status,
          outcome: response.ok ? "response_received" : "http_error",
          upstreamRequestId: response.headers?.get?.("x-goog-request-id") ||
            response.headers?.get?.("x-request-id") || response.headers?.get?.("request-id") || null
        });
        break;
      }
      let payload;
      try { payload = await readJson(response, selectedModel); }
      catch (error) { throw attachTiming(error); }
      const content = payload?.choices?.[0]?.message?.content;
      const answer = typeof content === "string"
        ? content.trim()
        : Array.isArray(content)
          ? content.map(part => typeof part?.text === "string" ? part.text : "").join("").trim()
          : "";
      if (!answer) throw new Error("ai_provider_empty_response");
      return { response: answer };
    }
  });
}

/**
 * SQL database capability contract. The adapter deliberately exposes only
 * the operations used by BARQ's repositories; alternate runtimes can provide
 * these operations without exposing a Cloudflare env binding to route code.
 */
export function createDatabaseProvider(binding) {
  if (!binding || typeof binding.prepare !== "function") return null;
  const provider = {
    prepare(sql) {
      if (typeof sql !== "string" || !sql.trim()) throw new TypeError("SQL statement is required");
      return binding.prepare(sql);
    },
    async batch(statements) {
      if (typeof binding.batch !== "function") throw new Error("Database batch is not supported");
      return binding.batch(statements);
    },
    async exec(sql) {
      if (typeof binding.exec !== "function") throw new Error("Database exec is not supported");
      return binding.exec(sql);
    },
    async healthCheck() {
      const statement = binding.prepare("SELECT 1 AS barq_ready");
      if (!statement || typeof statement.first !== "function") throw new Error("Database health probe is not supported");
      const row = await statement.first();
      return Number(row?.barq_ready) === 1;
    }
  };
  return Object.freeze(provider);
}

/**
 * libSQL adapter for independent Node runtimes.
 *
 * The application continues to consume the small D1-shaped SQL contract.
 * A Node host can create a client with @libsql/client and inject it here;
 * no Cloudflare binding or SDK import is required by Worker code.
 */
const LIBSQL_STATEMENT = Symbol("barq.libsql.statement");

function toD1CompatibleMeta(result) {
  return {
    ...result,
    changes: Number(result?.rowsAffected ?? result?.changes ?? 0),
    last_row_id: result?.lastInsertRowid ?? result?.last_row_id ?? null
  };
}

export function createLibsqlDatabaseProvider(client) {
  if (!client || typeof client.execute !== "function" || typeof client.batch !== "function") {
    throw new TypeError("A libSQL-compatible client with execute and batch is required");
  }

  const makeStatement = (sql, args = []) => {
    if (typeof sql !== "string" || !sql.trim()) throw new TypeError("SQL statement is required");
    const statement = {
      [LIBSQL_STATEMENT]: true,
      sql,
      args,
      bind(...nextArgs) {
        return makeStatement(sql, nextArgs);
      },
      async first() {
        const result = await client.execute({ sql, args });
        return result.rows?.[0] ?? null;
      },
      async all() {
        const result = await client.execute({ sql, args });
        return {
          results: result.rows ?? [],
          success: true,
          meta: toD1CompatibleMeta(result)
        };
      },
      async run() {
        const result = await client.execute({ sql, args });
        return { success: true, meta: toD1CompatibleMeta(result) };
      }
    };
    return Object.freeze(statement);
  };

  return Object.freeze({
    prepare(sql) {
      return makeStatement(sql);
    },
    async batch(statements) {
      if (!Array.isArray(statements) || statements.some(item => !item?.[LIBSQL_STATEMENT])) {
        throw new TypeError("libSQL batch accepts only statements prepared by this provider");
      }
      const results = await client.batch(
        statements.map(item => ({ sql: item.sql, args: item.args })),
        "write"
      );
      return results.map(result => ({ success: true, meta: toD1CompatibleMeta(result) }));
    },
    async exec(sql) {
      if (typeof sql !== "string" || !sql.trim()) throw new TypeError("SQL statement is required");
      if (typeof client.executeMultiple !== "function") {
        throw new Error("libSQL executeMultiple is required for multi-statement SQL scripts");
      }
      return client.executeMultiple(sql);
    },
    async healthCheck() {
      const result = await client.execute("SELECT 1 AS barq_ready");
      const row = result.rows?.[0];
      return Number(row?.barq_ready) === 1;
    }
  });
}

/**
 * Build a provider-neutral S3 object URL. The default preserves the existing
 * Tigris virtual-host URL; OBJECT_STORAGE_ENDPOINT can select another S3
 * endpoint, using {bucket} substitution or path-style bucket addressing.
 */
export function createObjectStorageUrl(env, objectKey, query = {}) {
  if (typeof objectKey !== "string" || !objectKey || objectKey.startsWith("/") ||
      objectKey.includes("\\") || objectKey.split("/").some(part => !part || part === "." || part === "..")) {
    throw new TypeError("A safe relative object key is required");
  }
  const bucket = String(env?.OBJECT_STORAGE_BUCKET || env?.TIGRIS_BUCKET || "siraj-media");
  const encodedKey = objectKey.split("/").map(encodeURIComponent).join("/");
  const configuredEndpoint = String(env?.OBJECT_STORAGE_ENDPOINT || "").trim();
  let base;
  if (!configuredEndpoint) {
    base = `https://${encodeURIComponent(bucket)}.t3.storage.dev`;
  } else if (configuredEndpoint.includes("{bucket}")) {
    base = configuredEndpoint.replaceAll("{bucket}", encodeURIComponent(bucket));
  } else {
    base = configuredEndpoint.replace(/\/+$/, "") + "/" + encodeURIComponent(bucket);
  }
  const url = new URL(base);
  url.pathname = url.pathname.replace(/\/+$/, "") + "/" + encodedKey;
  for (const [name, value] of Object.entries(query || {})) {
    if (value !== undefined && value !== null) url.searchParams.set(name, String(value));
  }
  return url.toString();
}

/**
 * S3-compatible object storage client factory. The runtime supplies its
 * transport client, allowing another runtime to inject a compatible client.
 */
/**
 * Runtime-neutral object storage operations. The application depends on this
 * contract rather than the AWS signing client's fetch implementation.
 * A different runtime can inject any compatible request transport.
 */
export function createObjectStorageProvider({ request, urlFor }) {
  if (typeof request !== "function" || typeof urlFor !== "function") {
    throw new TypeError("Object storage request and URL functions are required");
  }
  const send = (key, init = {}, query = {}) => request(urlFor(key, query), init);
  return Object.freeze({
    request: send,
    fetchUrl: (url, init = {}) => request(url, init),
    fetch: (url, init = {}) => request(url, init),
    get: (key, query) => send(key, { method: "GET" }, query),
    put: (key, body, headers = {}, query) => send(key, { method: "PUT", headers, body }, query),
    delete: (key, query) => send(key, { method: "DELETE" }, query),
    head: (key, query) => send(key, { method: "HEAD" }, query),
    post: (key, body, headers = {}, query) => send(key, { method: "POST", headers, body }, query)
  });
}

/** Construct the current S3-compatible provider using the runtime signer. */
export function createS3ObjectStorageProvider(env, Client) {
  const client = createObjectStorageClient(env, Client);
  return createObjectStorageProvider({
    request: (url, init) => client.fetch(url, init),
    urlFor: (key, query) => createObjectStorageUrl(env, key, query)
  });
}

export function createObjectStorageClient(env, Client) {
  if (typeof Client !== "function") throw new TypeError("Storage client implementation is required");
  const accessKeyId = env?.OBJECT_STORAGE_ACCESS_KEY_ID || env?.TIGRIS_ACCESS_KEY_ID;
  const secretAccessKey = env?.OBJECT_STORAGE_SECRET_ACCESS_KEY || env?.TIGRIS_SECRET_ACCESS_KEY;
  if (!accessKeyId || !secretAccessKey) {
    throw new Error("Object storage credentials are not configured");
  }
  return new Client({
    accessKeyId,
    secretAccessKey,
    service: "s3",
    region: env.OBJECT_STORAGE_REGION || "auto",
    retries: 2
  });
}


/**
 * Push transport contract. Authentication and message policy stay in the
 * domain layer; runtimes provide only an HTTP-compatible transport.
 */
export function createPushProvider(fetchImpl = globalThis.fetch) {
  if (typeof fetchImpl !== "function") throw new TypeError("Push transport must be a fetch-compatible function");
  return Object.freeze({
    request(url, init) {
      return fetchImpl(url, init);
    }
  });
}

/**
 * Durable-work boundary for request-scoped background tasks. A runtime
 * without waitUntil support returns false so callers can choose a safe
 * synchronous or persistent-queue fallback instead of silently dropping work.
 */
export function createBackgroundTaskScheduler(context) {
  return Object.freeze({
    schedule(task) {
      if (typeof task !== "function") throw new TypeError("Background task must be a function");
      if (!context || typeof context.waitUntil !== "function") return false;
      context.waitUntil(Promise.resolve().then(task));
      return true;
    }
  });
}

/**
 * Execute independent scheduled maintenance jobs in order. One failure is
 * logged and isolated so it cannot prevent later cleanup jobs from running.
 */
export async function runScheduledTasks(tasks, logger = console) {
  if (!Array.isArray(tasks)) throw new TypeError("Scheduled tasks must be an array");
  const results = [];
  for (const entry of tasks) {
    if (!entry || typeof entry.name !== "string" || typeof entry.run !== "function") {
      throw new TypeError("Each scheduled task requires a name and run function");
    }
    try {
      const result = await entry.run();
      logger?.log?.(entry.successMessage || entry.name + ":", result);
      results.push({ name: entry.name, ok: true, result });
    } catch (error) {
      logger?.error?.(entry.failureMessage || entry.name + " failed:", error);
      results.push({ name: entry.name, ok: false, error });
    }
  }
  return results;
}
