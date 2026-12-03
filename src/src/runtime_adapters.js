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

/**
 * OpenAI-compatible chat-completions adapter for standalone Node deployments.
 * The API key is supplied only by the server environment and is never returned
 * by this provider or included in error messages.
 */
export function createOpenAiCompatibleAiProvider({
  apiKey,
  baseUrl = "https://api.openai.com/v1",
  chatModel = "gpt-4o-mini",
  visionModel = chatModel,
  fetchImpl = globalThis.fetch,
  retry503Attempts = 1,
  retry503DelayMs = 500,
  retryTimeoutRetries = 0,
  retryTimeoutDelayMs = 500,
  requestTimeoutMs = 90000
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
  const readJson = async response => {
    if (!response.ok) throw new Error("ai_provider_http_" + response.status);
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
      const timeoutMs = Number.isSafeInteger(requestTimeoutMs)
        ? Math.max(1000, Math.min(requestTimeoutMs, 90000))
        : 90000;
      const maxTimeoutRetries = Number.isSafeInteger(retryTimeoutRetries)
        ? Math.max(0, Math.min(retryTimeoutRetries, 2))
        : 0;
      const timeoutDelayMs = Number.isSafeInteger(retryTimeoutDelayMs)
        ? Math.max(0, Math.min(retryTimeoutDelayMs, 5000))
        : 500;
      const totalAttempts = Math.max(maxAttempts, maxTimeoutRetries + 1);
      let timeoutRetriesUsed = 0;
      let response;
      for (let attempt = 1; attempt <= totalAttempts; attempt++) {
        try {
          response = await fetchImpl(chatUrl, {
            method: "POST",
            headers,
            body: requestBody,
            signal: AbortSignal.timeout(timeoutMs)
          });
        } catch (error) {
          const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
          if (!timedOut || timeoutRetriesUsed >= maxTimeoutRetries || attempt === totalAttempts) {
            throw error;
          }
          timeoutRetriesUsed++;
          if (timeoutDelayMs > 0) await new Promise(resolve => setTimeout(resolve, timeoutDelayMs));
          continue;
        }
        if (response.status !== 503 || attempt >= maxAttempts) break;
        const delayMs = Math.max(0, Math.min(retry503DelayMs, 5000)) * attempt;
        if (delayMs > 0) await new Promise(resolve => setTimeout(resolve, delayMs));
      }
      const payload = await readJson(response);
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
