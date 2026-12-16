import http from "node:http";
import { Readable } from "node:stream";
import { pathToFileURL, fileURLToPath } from "node:url";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createClient } from "@libsql/client";
import worker from "./src/src/index.js";
import { createLibsqlDatabaseProvider } from "./src/src/runtime_adapters.js";
import { createRoutedAdminAiProvider } from "./admin/ai_provider_secrets.js";
import { createGuardianMonitorFromEnv } from "./admin/guardian_monitor.js";
import { createGuardianIncidentNotifier } from "./admin/guardian_incident_notifier.js";
import { handleGuardianInternal } from "./admin/guardian_http.js";

export { handleGuardianInternal };

const REQUIRED_ENV = ["JWT_SECRET"];
const SERVER_DIRECTORY = dirname(fileURLToPath(import.meta.url));

/**
 * Apply the additive BARQ Admin schema only to an explicitly opted-in
 * Railway Preview database. This is intentionally never enabled for production.
 * Every migration is tracked after execution; the SQL files use IF NOT EXISTS
 * so a restart after a partial migration is safe to retry.
 */
export async function applyAdminPreviewMigrations(client, directory = join(SERVER_DIRECTORY, "admin", "migrations")) {
  if (!client || typeof client.execute !== "function" || typeof client.executeMultiple !== "function") {
    throw new TypeError("A libSQL client with execute and executeMultiple is required");
  }
  await client.execute(`
    CREATE TABLE IF NOT EXISTS admin_schema_migrations (
      migration_name TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  const files = (await readdir(directory))
    .filter(name => /^\d{4}_[a-z0-9_]+\.sql$/i.test(name))
    .sort();
  for (const name of files) {
    const existing = await client.execute({
      sql: "SELECT migration_name FROM admin_schema_migrations WHERE migration_name = ?",
      args: [name]
    });
    if (existing.rows?.length) continue;
    const sql = await readFile(join(directory, name), "utf8");
    if (sql.trim()) await client.executeMultiple(sql);
    await client.execute({
      sql: "INSERT INTO admin_schema_migrations (migration_name) VALUES (?)",
      args: [name]
    });
  }
  return files.length;
}

/**
 * Apply only Guardian's additive GitHub Device Flow tables.
 * This deliberately bypasses the historical Admin migration chain (including
 * unrelated legacy-provider cleanup) and is restricted to Railway Preview.
 */
/**
 * Apply only BARQ Brain's additive execution schema on Railway Preview.
 * This avoids running the full historical Admin migration chain merely to
 * enable execution plans. It requires the existing workspace/diagnosis schema,
 * records each targeted migration, and is safe to retry after partial failure.
 */
export async function applyAdminBrainExecutionMigrations(
  client, directory = join(SERVER_DIRECTORY, "admin", "migrations")
) {
  if (!client || typeof client.execute !== "function" ||
      typeof client.executeMultiple !== "function") {
    throw new TypeError("A libSQL client with execute and executeMultiple is required");
  }
  for (const tableName of ["admin_workspaces", "admin_brain_diagnoses"]) {
    const table = await client.execute({
      sql: "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1",
      args: [tableName]
    });
    if (!table.rows?.length) {
      throw new Error("BARQ Brain execution requires the existing " + tableName + " schema");
    }
  }
  // Ensure encrypted owner GitHub Device Flow storage exists before execution.
  await applyAdminGuardianGithubMigration(client, directory);
  await client.execute(`
    CREATE TABLE IF NOT EXISTS admin_brain_execution_schema_migrations (
      migration_name TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  const names = [
    "0025_brain_execution_state.sql",
    "0026_brain_execution_patch_proposals.sql",
    "0027_brain_execution_patch_decisions.sql"
  ];
  for (const name of names) {
    const existing = await client.execute({
      sql: "SELECT migration_name FROM admin_brain_execution_schema_migrations WHERE migration_name = ?",
      args: [name]
    });
    if (existing.rows?.length) continue;
    const sql = await readFile(join(directory, name), "utf8");
    if (!sql.trim()) throw new Error("BARQ Brain execution migration is empty: " + name);
    await client.executeMultiple(sql);
    await client.execute({
      sql: "INSERT INTO admin_brain_execution_schema_migrations (migration_name) VALUES (?)",
      args: [name]
    });
  }
  const requiredTables = [
    "admin_brain_execution_runs",
    "admin_brain_execution_steps",
    "admin_brain_execution_approvals",
    "admin_brain_execution_patch_proposals",
    "admin_brain_execution_patch_decisions"
  ];
  for (const tableName of requiredTables) {
    const table = await client.execute({
      sql: "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1",
      args: [tableName]
    });
    if (!table.rows?.length) throw new Error("BARQ Brain execution schema verification failed: " + tableName);
  }
  return { applied: true, migrations: names };
}

export async function applyAdminGuardianGithubMigration(client, directory = join(SERVER_DIRECTORY, "admin", "migrations")) {
  if (!client || typeof client.executeMultiple !== "function") {
    throw new TypeError("A libSQL client with executeMultiple is required");
  }
  const workspaceTable = await client.execute(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'admin_workspaces' LIMIT 1"
  );
  if (!workspaceTable.rows?.length) {
    throw new Error("BARQ Admin workspace schema must exist before Guardian GitHub migration");
  }
  const sql = await readFile(join(directory, "0022_guardian_github_device_authorization.sql"), "utf8");
  if (!sql.trim()) throw new Error("Guardian GitHub migration is empty");
  await client.executeMultiple(sql);
  const credentials = await client.execute(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'admin_guardian_github_credentials' LIMIT 1"
  );
  const sessions = await client.execute(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'admin_guardian_github_device_sessions' LIMIT 1"
  );
  if (!credentials.rows?.length || !sessions.rows?.length) {
    throw new Error("Guardian GitHub migration verification failed");
  }
  return { applied: true, migration: "0022_guardian_github_device_authorization.sql" };
}


/**
 * Apply only the additive Railway credential table on Railway Preview.
 * This avoids enabling the historical Admin migration chain.
 */
export async function applyAdminRailwayCredentialsMigration(
  client, directory = join(SERVER_DIRECTORY, "admin", "migrations")
) {
  if (!client || typeof client.execute !== "function" ||
      typeof client.executeMultiple !== "function") {
    throw new TypeError("A libSQL client with execute and executeMultiple is required");
  }
  const workspaceTable = await client.execute(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'admin_workspaces' LIMIT 1"
  );
  if (!workspaceTable.rows?.length) {
    throw new Error("BARQ Admin workspace schema must exist before Railway credential migration");
  }
  const sql = await readFile(join(directory, "0023_railway_project_credentials.sql"), "utf8");
  if (!sql.trim()) throw new Error("Railway credential migration is empty");
  await client.executeMultiple(sql);
  const table = await client.execute(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'admin_railway_credentials' LIMIT 1"
  );
  if (!table.rows?.length) {
    throw new Error("Railway credential migration verification failed");
  }
  return { applied: true, migration: "0023_railway_project_credentials.sql" };
}

/**
 * Apply only BARQ mobile diagnostics storage on an explicitly opted-in
 * Railway Preview database. This is additive and does not run the general
 * migration chain or touch production.
 */
export async function applyBarqMobileDiagnosticsMigration(client, directory = join(SERVER_DIRECTORY, "migrations")) {
  if (!client || typeof client.execute !== "function" || typeof client.executeMultiple !== "function") {
    throw new TypeError("A libSQL client with execute and executeMultiple is required");
  }
  const usersTable = await client.execute(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users' LIMIT 1"
  );
  if (!usersTable.rows?.length) {
    throw new Error("BARQ users schema must exist before mobile diagnostics migration");
  }
  const sql = await readFile(join(directory, "0018_barq_mobile_diagnostics.sql"), "utf8");
  if (!sql.trim()) throw new Error("BARQ mobile diagnostics migration is empty");
  await client.executeMultiple(sql);
  const table = await client.execute(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'barq_mobile_diagnostics' LIMIT 1"
  );
  const indexes = await client.execute(
    "SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('idx_barq_mobile_diagnostics_received', 'idx_barq_mobile_diagnostics_user_received')"
  );
  if (!table.rows?.length || indexes.rows?.length !== 2) {
    throw new Error("BARQ mobile diagnostics migration verification failed");
  }
  return { applied: true, migration: "0018_barq_mobile_diagnostics.sql" };
}

export function createNodeEnvironment(source = process.env, overrides = {}) {
  const url = source.LIBSQL_URL || source.DATABASE_URL;
  if (!overrides.DB && !url) {
    throw new Error("LIBSQL_URL (or DATABASE_URL) is required for the standalone BARQ API");
  }
  for (const name of REQUIRED_ENV) {
    if (!overrides[name] && !source[name]) throw new Error(name + " is required for the standalone BARQ API");
  }

  const client = overrides.client || (overrides.DB ? null : createClient({
    url,
    authToken: source.LIBSQL_AUTH_TOKEN || source.DATABASE_AUTH_TOKEN || undefined
  }));
  const database = overrides.DB || createLibsqlDatabaseProvider(client);
  const adminAi = createRoutedAdminAiProvider({
    ADMIN_DB: database,
    BARQ_ADMIN_JWT_SECRET: source.BARQ_ADMIN_JWT_SECRET,
    BARQ_ADMIN_OWNER_SUBJECT: source.BARQ_ADMIN_OWNER_SUBJECT
  });
  return {
    // Keep BARQ's existing Worker AI binding separate. BARQ Admin's standalone
    // provider is explicitly scoped to its own routes.
    AI: overrides.AI || null,
    ADMIN_AI: adminAi,
    DB: database,
    // The Admin Worker uses its own explicit alias over the same libSQL adapter.
    ADMIN_DB: database,
    JWT_SECRET: overrides.JWT_SECRET || source.JWT_SECRET,
    FCM_PROJECT_ID: source.FCM_PROJECT_ID,
    FCM_SERVICE_ACCOUNT_JSON: source.FCM_SERVICE_ACCOUNT_JSON,
    OBJECT_STORAGE_ENDPOINT: source.OBJECT_STORAGE_ENDPOINT,
    OBJECT_STORAGE_BUCKET: source.OBJECT_STORAGE_BUCKET,
    OBJECT_STORAGE_REGION: source.OBJECT_STORAGE_REGION,
    OBJECT_STORAGE_ACCESS_KEY_ID: source.OBJECT_STORAGE_ACCESS_KEY_ID,
    OBJECT_STORAGE_SECRET_ACCESS_KEY: source.OBJECT_STORAGE_SECRET_ACCESS_KEY,
    TIGRIS_BUCKET: source.TIGRIS_BUCKET,
    TIGRIS_ACCESS_KEY_ID: source.TIGRIS_ACCESS_KEY_ID,
    TIGRIS_SECRET_ACCESS_KEY: source.TIGRIS_SECRET_ACCESS_KEY,
    // BARQ Admin runs inside the shared BARQ API process. Pass only server-side
    // configuration through the runtime environment; never embed owner secrets
    // in the mobile app or repository.
    BARQ_ADMIN_MASTER_CODE_HASH: source.BARQ_ADMIN_MASTER_CODE_HASH,
    BARQ_ADMIN_OWNER_SUBJECT: source.BARQ_ADMIN_OWNER_SUBJECT,
    // GitHub App Client ID is public configuration used by the owner Device Flow.
    // Keep it server-side; never pass it as a mobile build-time value.
    GITHUB_APP_CLIENT_ID: source.GITHUB_APP_CLIENT_ID || "",
    BARQ_ADMIN_JWT_SECRET: source.BARQ_ADMIN_JWT_SECRET,
    BARQ_ADMIN_ALLOWED_ORIGIN: source.BARQ_ADMIN_ALLOWED_ORIGIN,
    // Preview-only model override for controlled latency testing; unset by default.
    BARQ_ADMIN_GEMINI_CHAT_MODEL: source.BARQ_ADMIN_GEMINI_CHAT_MODEL || "",
    BARQ_ADMIN_AI_MODEL: "gemini-3.8-flash",
    BARQ_ADMIN_TASK_QUEUE_NAME: source.BARQ_ADMIN_TASK_QUEUE_NAME,
    BARQ_ADMIN_DEAD_LETTER_QUEUE_NAME: source.BARQ_ADMIN_DEAD_LETTER_QUEUE_NAME,
    BARQ_ADMIN_AUTO_MIGRATE: source.BARQ_ADMIN_AUTO_MIGRATE === "true",
    BARQ_ADMIN_BRAIN_EXECUTION_MIGRATE: source.BARQ_ADMIN_BRAIN_EXECUTION_MIGRATE === "true",
    BARQ_ADMIN_GITHUB_DEVICE_MIGRATE: source.BARQ_ADMIN_GITHUB_DEVICE_MIGRATE === "true",
    BARQ_ADMIN_RAILWAY_MIGRATE: source.BARQ_ADMIN_RAILWAY_MIGRATE === "true",
    BARQ_MOBILE_DIAGNOSTICS_MIGRATE: source.BARQ_MOBILE_DIAGNOSTICS_MIGRATE === "true",
    RAILWAY_ENVIRONMENT_NAME: source.RAILWAY_ENVIRONMENT_NAME || "",
    // An explicit health target is optional. Without one, Guardian probes
    // this process over loopback after the HTTP listener is ready.
    BARQ_API_HEALTH_URL: source.BARQ_API_HEALTH_URL || "",
    // Guardian monitor is off unless BARQ_GUARDIAN_MONITOR=true; status endpoints
    // additionally require BARQ_GUARDIAN_STATUS_TOKEN.
    BARQ_GUARDIAN_MONITOR: source.BARQ_GUARDIAN_MONITOR === "true",
    BARQ_GUARDIAN_STATUS_TOKEN: source.BARQ_GUARDIAN_STATUS_TOKEN || "",
    BARQ_GUARDIAN_AUDIT_DIR: source.BARQ_GUARDIAN_AUDIT_DIR ||
      (source.RAILWAY_VOLUME_MOUNT_PATH ? join(source.RAILWAY_VOLUME_MOUNT_PATH, "guardian-audit") : ""),
    BARQ_GUARDIAN_INTERVAL_MS: source.BARQ_GUARDIAN_INTERVAL_MS || "",
    BARQ_MEDIA_HEALTH_URL: source.BARQ_MEDIA_HEALTH_URL || "",
    __databaseClient: client
  };
}

function toWebRequest(incoming) {
  const host = incoming.headers.host || "127.0.0.1";
  const protocol = incoming.headers["x-forwarded-proto"] === "https" ? "https" : "http";
  const url = new URL(incoming.url || "/", protocol + "://" + host);
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (["connection", "transfer-encoding", "host"].includes(name) || value == null) continue;
    headers.set(name, Array.isArray(value) ? value.join(", ") : String(value));
  }
  const method = (incoming.method || "GET").toUpperCase();
  const init = { method, headers, signal: AbortSignal.timeout(120_000) };
  if (method !== "GET" && method !== "HEAD") {
    init.body = Readable.toWeb(incoming);
    init.duplex = "half";
  }
  return new Request(url, init);
}

export function createNodeApiServer({ env, fetchHandler = worker.fetch, logger = console, guardianMonitor = null }) {
  if (!env?.DB || typeof fetchHandler !== "function") {
    throw new TypeError("A database environment and Worker-compatible fetch handler are required");
  }
  const pendingTasks = new Set();
  const server = http.createServer(async (incoming, outgoing) => {
    try {
      const request = toWebRequest(incoming);
      const response = handleGuardianInternal(request, guardianMonitor, env.BARQ_GUARDIAN_STATUS_TOKEN) ||
        await fetchHandler(request, env, {
        waitUntil(promise) {
          const task = Promise.resolve(promise)
            .catch(error => logger.error("BARQ background task failed:", error))
            .finally(() => pendingTasks.delete(task));
          pendingTasks.add(task);
        }
      });
      outgoing.writeHead(response.status, Object.fromEntries(response.headers.entries()));
      if (!response.body || request.method === "HEAD") {
        outgoing.end();
        return;
      }
      Readable.fromWeb(response.body).on("error", error => {
        logger.error("BARQ response stream failed:", error);
        outgoing.destroy(error);
      }).pipe(outgoing);
    } catch (error) {
      logger.error("BARQ standalone request failed:", error);
      if (!outgoing.headersSent) {
        outgoing.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
        outgoing.end(JSON.stringify({ error: "Internal server error" }));
      } else {
        outgoing.destroy(error);
      }
    }
  });
  server.barqDrainBackgroundTasks = async () => {
    while (pendingTasks.size) await Promise.allSettled([...pendingTasks]);
  };
  return server;
}

export async function runPreviewStartupGuardianCheck(
  env,
  runCheck = async (controller, environment) => {
    const { runSharedAdminScheduled } = await import("./admin/shared_runtime.js");
    return runSharedAdminScheduled(controller, environment);
  },
  logger = console
) {
  if (env?.RAILWAY_ENVIRONMENT_NAME !== "preview") return { skipped: "not_preview" };
  const results = await runCheck({ scheduledTime: Date.now() }, env);
  const summary = results.map(result => result.status === "fulfilled"
    ? {
        status: "ok",
        processed: result.value?.processed ?? 0,
        considered: result.value?.considered ?? 0,
        mobileDiagnosticsAvailable: result.value?.mobileDiagnosticsAvailable ?? null,
        mobileErrorCount: result.value?.mobileErrorCount ?? null
      }
    : { status: "failed", errorName: result.reason?.name || "Error" });
  logger?.log?.("BARQ Preview Guardian startup check:", summary);
  return results;
}

export function startScheduledMaintenance(env, intervalMs = 15 * 60 * 1000, logger = console) {
  let runningTask = null;
  const timer = setInterval(() => {
    if (runningTask) return;
    runningTask = worker.scheduled({ cron: "standalone-interval" }, env)
      .catch(error => logger.error("BARQ scheduled maintenance failed:", error))
      .finally(() => { runningTask = null; });
  }, intervalMs);
  timer.unref?.();
  return async () => {
    clearInterval(timer);
    if (runningTask) await runningTask;
  };
}

export async function startNodeApiServer(options = {}) {
  const env = options.env || createNodeEnvironment();
  if (typeof env.DB.healthCheck === "function" && !(await env.DB.healthCheck())) {
    throw new Error("Standalone BARQ database readiness check failed");
  }
  if (env.BARQ_ADMIN_GITHUB_DEVICE_MIGRATE) {
    if (env.RAILWAY_ENVIRONMENT_NAME !== "preview") {
      throw new Error("BARQ Guardian GitHub migration is restricted to Railway Preview");
    }
    await applyAdminGuardianGithubMigration(env.__databaseClient);
  }
  if (env.BARQ_ADMIN_RAILWAY_MIGRATE) {
    if (env.RAILWAY_ENVIRONMENT_NAME !== "preview") {
      throw new Error("BARQ Admin Railway credential migration is restricted to Railway Preview");
    }
    await applyAdminRailwayCredentialsMigration(env.__databaseClient);
  }
  if (env.BARQ_MOBILE_DIAGNOSTICS_MIGRATE) {
    if (env.RAILWAY_ENVIRONMENT_NAME !== "preview") {
      throw new Error("BARQ mobile diagnostics migration is restricted to Railway Preview");
    }
    await applyBarqMobileDiagnosticsMigration(env.__databaseClient);
  }
  if (env.BARQ_ADMIN_BRAIN_EXECUTION_MIGRATE) {
    if (env.RAILWAY_ENVIRONMENT_NAME !== "preview") {
      throw new Error("BARQ Brain execution migration is restricted to Railway Preview");
    }
    const result = await applyAdminBrainExecutionMigrations(env.__databaseClient);
    (options.logger || console).info("BARQ Brain execution schema verified", {
      migrations: result.migrations
    });
  }
  if (env.BARQ_ADMIN_AUTO_MIGRATE) {
    if (env.RAILWAY_ENVIRONMENT_NAME !== "preview") {
      throw new Error("BARQ Admin automatic migrations are restricted to Railway Preview");
    }
    await applyAdminPreviewMigrations(env.__databaseClient);
  }
  let listeningPort = 0;
  const guardianNotifier = createGuardianIncidentNotifier({
    db: env.ADMIN_DB, ownerSubject: env.BARQ_ADMIN_OWNER_SUBJECT, logger: options.logger || console
  });
  const guardianMonitor = env.BARQ_GUARDIAN_MONITOR === true
    ? (options.guardianMonitor || createGuardianMonitorFromEnv(env, {
        database: env.DB,
        onAlert: guardianNotifier.onAlert,
        onRecovery: guardianNotifier.onRecovery,
        // Explicit target wins; otherwise probe this process (port known after listen).
        readyUrl: () => env.BARQ_API_HEALTH_URL || `http://127.0.0.1:${listeningPort}/health/ready`,
        overrides: options.guardianOverrides
      }))
    : null;
  const server = createNodeApiServer({ env, logger: options.logger || console, guardianMonitor });
  const port = Number(options.port ?? process.env.PORT ?? 8787);
  const host = options.host || process.env.HOST || "0.0.0.0";
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  listeningPort = server.address().port;
  guardianMonitor?.start();
  if (guardianMonitor) {
    (options.logger || console).info("BARQ Guardian monitor started", guardianMonitor.status());
  } else {
    (options.logger || console).info("BARQ Guardian monitor disabled by configuration");
  }
  const stopMaintenance = options.disableScheduler ? async () => {} : startScheduledMaintenance(env);
  if (env.RAILWAY_ENVIRONMENT_NAME === "preview") {
    void runPreviewStartupGuardianCheck(env, undefined, options.logger || console)
      .catch(error => (options.logger || console).error(
        "BARQ Preview Guardian startup check failed:", error?.name || "Error"
      ));
  }
  server.requestTimeout = 120_000;
  server.headersTimeout = 30_000;
  server.keepAliveTimeout = 5_000;
  const address = server.address();
  (options.logger || console).log("BARQ standalone API listening on " + host + ":" + address.port);
  let closing;
  const close = () => {
    if (closing) return closing;
    closing = (async () => {
      await stopMaintenance();
      await guardianMonitor?.stop();
      await new Promise(resolve => server.close(resolve));
      await server.barqDrainBackgroundTasks();
      try { await env.__databaseClient?.close?.(); } catch (error) {
        (options.logger || console).error("BARQ database close failed:", error);
      }
    })();
    return closing;
  };
  return { server, env, port: address.port, close };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  startNodeApiServer().then(({ close }) => {
    const shutdown = () => close().finally(() => process.exit(0));
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  }).catch(error => {
    console.error("BARQ standalone API startup failed:", error.message);
    process.exitCode = 1;
  });
}
