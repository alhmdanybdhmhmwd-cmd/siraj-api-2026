import adminWorker, { runScheduledPlatformChecks, runScheduledGuardianChecks } from "./worker.js";
import { createRoutedAdminAiProvider } from "./ai_provider_secrets.js";

const ADMIN_PREFIX = "/admin";

export function createSharedAdminEnvironment(env) {
  return {
    ...env,
    // BARQ Admin intentionally shares the existing BARQ D1 binding.
    // Never fall back to a second Admin database in this integration path.
    ADMIN_DB: env?.DB ?? null,
    // BARQ Brain uses only the owner-configured Gemini/Groq credentials.
    // The consumer BARQ AI binding is deliberately not used as a fallback.
    ADMIN_AI: createRoutedAdminAiProvider({
      ...env,
      ADMIN_DB: env?.DB ?? null
    }),
    ADMIN_TASK_QUEUE: env?.ADMIN_TASK_QUEUE ?? null,
    // Shared-runtime queue routing must be explicitly configured. In particular,
    // never inherit the standalone Preview queue names in BARQ's Worker.
    BARQ_ADMIN_TASK_QUEUE_NAME: env?.BARQ_ADMIN_TASK_QUEUE_NAME || null,
    BARQ_ADMIN_DEAD_LETTER_QUEUE_NAME: env?.BARQ_ADMIN_DEAD_LETTER_QUEUE_NAME || null,
    BARQ_ADMIN_AI_MODEL: "gemini-3.8-flash",
    BARQ_ADMIN_RUNTIME_MODE: "shared"
  };
}

export async function runSharedAdminScheduled(controller, env, fetchImpl = fetch) {
  const sharedEnv = createSharedAdminEnvironment(env);
  const scheduledAt = new Date(controller?.scheduledTime ?? Date.now());
  const results = await Promise.allSettled([
    runScheduledPlatformChecks(sharedEnv, scheduledAt, fetchImpl),
    runScheduledGuardianChecks(sharedEnv, scheduledAt, fetchImpl)
  ]);
  for (const [index, result] of results.entries()) {
    if (result.status === "rejected") {
      console.error(index === 0
        ? "BARQ Admin scheduled platform checks failed:"
        : "BARQ Brain Guardian check failed:", result.reason?.name || "Error");
    }
  }
  return results;
}

export async function handleSharedAdminRequest(request, env) {
  const url = new URL(request.url);
  if (url.pathname !== ADMIN_PREFIX && !url.pathname.startsWith(ADMIN_PREFIX + "/")) {
    return null;
  }

  // Keep the public Admin namespace distinct while reusing the Admin handler's
  // internal /v1 routes. Query strings, headers, method, and body are preserved.
  url.pathname = url.pathname.slice(ADMIN_PREFIX.length) || "/";
  const adminRequest = new Request(url, request);
  return adminWorker.fetch(adminRequest, createSharedAdminEnvironment(env));
}

export async function handleSharedAdminQueue(batch, env) {
  const queueName = typeof batch?.queue === "string" ? batch.queue : "";
  const sharedEnv = createSharedAdminEnvironment(env);
  const knownQueues = new Set([
    sharedEnv.BARQ_ADMIN_TASK_QUEUE_NAME,
    sharedEnv.BARQ_ADMIN_DEAD_LETTER_QUEUE_NAME
  ].filter(Boolean));
  if (!knownQueues.has(queueName)) return false;
  await adminWorker.queue(batch, sharedEnv);
  return true;
}
