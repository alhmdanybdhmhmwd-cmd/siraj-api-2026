import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createClient } from "@libsql/client";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyAdminBrainExecutionMigrations, applyAdminGuardianGithubMigration, applyAdminPreviewMigrations, applyAdminRailwayCredentialsMigration, applyBarqMobileDiagnosticsMigration, createNodeApiServer, createNodeEnvironment, runPreviewStartupGuardianCheck, startNodeApiServer } from "../node_server.mjs";

const silentLogger = { log() {}, info() {}, error() {} };

test("standalone startup Guardian probe runs only in Preview and emits a privacy-minimal result", async () => {
  let calls = 0;
  const logs = [];
  const runCheck = async (controller, env) => {
    calls++;
    assert.equal(controller.scheduledTime > 0, true);
    assert.equal(env.RAILWAY_ENVIRONMENT_NAME, "preview");
    return [{
      status: "fulfilled",
      value: { processed: 1, considered: 1, mobileDiagnosticsAvailable: true, mobileErrorCount: 0 }
    }];
  };
  const skipped = await runPreviewStartupGuardianCheck(
    { RAILWAY_ENVIRONMENT_NAME: "production" }, runCheck, { log: (...args) => logs.push(args) }
  );
  assert.deepEqual(skipped, { skipped: "not_preview" });
  assert.equal(calls, 0);

  const results = await runPreviewStartupGuardianCheck(
    { RAILWAY_ENVIRONMENT_NAME: "preview" }, runCheck, { log: (...args) => logs.push(args) }
  );
  assert.equal(calls, 1);
  assert.equal(results[0].status, "fulfilled");
  assert.equal(logs.length, 1);
  assert.equal(logs[0][0], "BARQ Preview Guardian startup check:");
  assert.deepEqual(logs[0][1], [{
    status: "ok", processed: 1, considered: 1,
    mobileDiagnosticsAvailable: true, mobileErrorCount: 0
  }]);
});


async function withServer(fetchHandler, run) {
  const server = createNodeApiServer({
    env: { DB: { prepare() {} } },
    fetchHandler,
    logger: silentLogger
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  try {
    await run("http://127.0.0.1:" + address.port);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

test("BARQ Admin named-provider migration applies idempotently to libSQL", async () => {
  const directory = await mkdtemp(join(tmpdir(), "barq-admin-migration-"));
  const client = createClient({ url: "file:" + join(directory, "admin.db") });
  try {
    await client.execute("CREATE TABLE admin_workspaces (id TEXT PRIMARY KEY, owner_subject TEXT NOT NULL)");
    const migrationDirectory = join(directory, "migrations");
    const { mkdir, writeFile } = await import("node:fs/promises");
    await mkdir(migrationDirectory);
    for (const name of [
      "0019_ai_provider_secrets.sql",
      "0020_brain_gemini_groq_credentials.sql",
      "0021_remove_legacy_openai_provider.sql"
    ]) {
      const migration = await readFile(
        new URL("../admin/migrations/" + name, import.meta.url),
        "utf8"
      );
      await writeFile(join(migrationDirectory, name), migration);
    }
    const first = await applyAdminPreviewMigrations(client, migrationDirectory);
    const second = await applyAdminPreviewMigrations(client, migrationDirectory);
    assert.equal(first, 3);
    assert.equal(second, 3);
    const legacyColumns = await client.execute("PRAGMA table_info(admin_ai_provider_secrets)");
    assert.equal(legacyColumns.rows.length, 0, "retired OpenAI credential table must be dropped");
    const columns = await client.execute("PRAGMA table_info(admin_ai_provider_credentials)");
    assert.ok(columns.rows.some(row => row.name === "provider"));
    assert.ok(columns.rows.some(row => row.name === "ciphertext"));
    await client.execute("INSERT INTO admin_workspaces (id, owner_subject) VALUES ('workspace-1', 'owner-1')");
    await client.execute({
      sql: "INSERT INTO admin_ai_provider_credentials (workspace_id, provider, ciphertext, nonce, base_url, chat_model, vision_model, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      args: ["workspace-1", "gemini", "cipher", "nonce", "https://generativelanguage.googleapis.com/v1beta/openai", "gemini-model", "gemini-vision", "owner-1", "owner-1"]
    });
    await assert.rejects(() => client.execute({
      sql: "INSERT INTO admin_ai_provider_credentials (workspace_id, provider, ciphertext, nonce, base_url, chat_model, vision_model, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      args: ["workspace-1", "unsupported", "cipher", "nonce", "https://invalid", "model", "vision", "owner-1", "owner-1"]
    }), /CHECK constraint/i);
  } finally {
    await client.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("BARQ mobile diagnostics migration creates only the additive diagnostics table and indexes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "barq-mobile-diagnostics-migration-"));
  const client = createClient({ url: "file:" + join(directory, "preview.db") });
  try {
    await client.execute("CREATE TABLE users (id TEXT PRIMARY KEY)");
    const first = await applyBarqMobileDiagnosticsMigration(client);
    const second = await applyBarqMobileDiagnosticsMigration(client);
    assert.deepEqual(first, {
      applied: true,
      migration: "0018_barq_mobile_diagnostics.sql"
    });
    assert.deepEqual(second, first, "targeted migration must be safe to retry");
    const table = await client.execute(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'barq_mobile_diagnostics'"
    );
    const indexes = await client.execute(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('idx_barq_mobile_diagnostics_received', 'idx_barq_mobile_diagnostics_user_received')"
    );
    assert.equal(table.rows.length, 1);
    assert.equal(indexes.rows.length, 2);
  } finally {
    await client.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("BARQ mobile diagnostics migration refuses to run without the BARQ users schema", async () => {
  const directory = await mkdtemp(join(tmpdir(), "barq-mobile-diagnostics-guard-"));
  const client = createClient({ url: "file:" + join(directory, "preview.db") });
  try {
    await assert.rejects(
      () => applyBarqMobileDiagnosticsMigration(client),
      /users schema must exist/
    );
    const table = await client.execute(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'barq_mobile_diagnostics'"
    );
    assert.equal(table.rows.length, 0);
  } finally {
    await client.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("BARQ mobile diagnostics targeted migration is Preview-only", async () => {
  const directory = await mkdtemp(join(tmpdir(), "barq-mobile-diagnostics-production-"));
  const env = createNodeEnvironment({
    LIBSQL_URL: "file:" + join(directory, "production.db"),
    JWT_SECRET: "isolated-node-admin-production-test-secret",
    BARQ_MOBILE_DIAGNOSTICS_MIGRATE: "true",
    RAILWAY_ENVIRONMENT_NAME: "production"
  });
  try {
    await assert.rejects(
      () => startNodeApiServer({ env, disableScheduler: true, logger: silentLogger }),
      /restricted to Railway Preview/
    );
    const table = await env.__databaseClient.execute(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'barq_mobile_diagnostics'"
    );
    assert.equal(table.rows.length, 0, "production guard must run before any schema change");
  } finally {
    await env.__databaseClient.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("standalone environment requires a database URL and JWT secret", async () => {
  assert.throws(() => createNodeEnvironment({ JWT_SECRET: "test" }), /LIBSQL_URL/);
  assert.throws(() => createNodeEnvironment({ LIBSQL_URL: "file:barq.db" }), /JWT_SECRET/);
  const env = createNodeEnvironment(
    { JWT_SECRET: "test-secret" },
    { DB: { prepare() {} } }
  );
  assert.equal(env.JWT_SECRET, "test-secret");
  assert.equal(env.DB != null, true);
  assert.equal(env.ADMIN_DB, env.DB, "Admin routes must use the same standalone libSQL adapter");
  assert.equal(env.AI, null);
  assert.equal(typeof env.ADMIN_AI.run, "function");
  assert.equal(await env.ADMIN_AI.isConfigured(), false);

  const configured = createNodeEnvironment({
    JWT_SECRET: "test-secret",
    BARQ_ADMIN_JWT_SECRET: "barq-admin-test-root-secret-32-bytes-minimum",
    BARQ_ADMIN_OWNER_SUBJECT: "owner-subject",
    GITHUB_APP_CLIENT_ID: "Iv1.test-client-id-0123456789",
    BARQ_ADMIN_AI_API_KEY: "obsolete-openai-key-must-be-ignored",
    OPENAI_API_KEY: "obsolete-openai-key-must-be-ignored",
    BARQ_ADMIN_AI_MODEL: "gpt-4o-mini"
  }, { DB: {
    prepare(sql) {
      return { bind() { return { async first() {
        return sql.includes("SELECT id FROM admin_workspaces") ? { id: "workspace-1" } : null;
      } }; } };
    }
  } });
  assert.equal(configured.AI, null, "Admin provider must not replace BARQ's shared AI binding");
  assert.equal(typeof configured.ADMIN_AI.run, "function");
  assert.equal(await configured.ADMIN_AI.isConfigured(), false,
    "obsolete OpenAI environment keys must not configure BARQ Brain");
  assert.equal(configured.BARQ_ADMIN_AI_MODEL, "gemini-3.8-flash");
  assert.equal(configured.GITHUB_APP_CLIENT_ID, "Iv1.test-client-id-0123456789",
    "Railway Node runtime must expose the public GitHub App Client ID to the Admin Device Flow");

  const previewHealth = createNodeEnvironment({
    JWT_SECRET: "test-secret",
    RAILWAY_PUBLIC_DOMAIN: "barq-api-preview.up.railway.app"
  }, { DB: { prepare() {} } });
  assert.equal(previewHealth.BARQ_API_HEALTH_URL, "",
    "Guardian must prefer its local readiness endpoint instead of a public self-request");

  const explicitHealth = createNodeEnvironment({
    JWT_SECRET: "test-secret",
    RAILWAY_PUBLIC_DOMAIN: "barq-api-preview.up.railway.app",
    BARQ_API_HEALTH_URL: "https://barq-api-preview.up.railway.app/health/live"
  }, { DB: { prepare() {} } });
  assert.equal(explicitHealth.BARQ_API_HEALTH_URL,
    "https://barq-api-preview.up.railway.app/health/live",
    "An explicit Guardian health target must override the derived default");

  const volumeBackedGuardian = createNodeEnvironment({
    JWT_SECRET: "test-secret",
    RAILWAY_VOLUME_MOUNT_PATH: "/data",
    BARQ_GUARDIAN_MONITOR: "true"
  }, { DB: { prepare() {} } });
  assert.equal(volumeBackedGuardian.BARQ_GUARDIAN_MONITOR, true);
  assert.equal(volumeBackedGuardian.BARQ_GUARDIAN_AUDIT_DIR, "/data/guardian-audit",
    "Guardian audit defaults to the Railway persistent volume, not ephemeral OS temp storage");
});

test("Node HTTP adapter forwards method, auth, range and binary request body", async () => {
  let observed;
  await withServer(async (request) => {
    observed = {
      method: request.method,
      authorization: request.headers.get("authorization"),
      range: request.headers.get("range"),
      body: new Uint8Array(await request.arrayBuffer())
    };
    return new Response(new Uint8Array([0, 255, 12]), {
      status: 206,
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Range": "bytes 0-2/9",
        "Accept-Ranges": "bytes"
      }
    });
  }, async base => {
    const response = await fetch(base + "/api/media/test", {
      method: "PUT",
      headers: {
        Authorization: "Bearer test-token",
        Range: "bytes=0-2",
        "Content-Type": "application/octet-stream"
      },
      body: new Uint8Array([4, 5, 6])
    });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get("content-range"), "bytes 0-2/9");
    assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [0, 255, 12]);
  });
  assert.equal(observed.method, "PUT");
  assert.equal(observed.authorization, "Bearer test-token");
  assert.equal(observed.range, "bytes=0-2");
  assert.deepEqual([...observed.body], [4, 5, 6]);
});

test("Guardian GitHub migration applies only additive device tables and preserves unrelated legacy data", async () => {
  const directory = await mkdtemp(join(tmpdir(), "barq-guardian-github-migration-"));
  const client = createClient({ url: "file:" + join(directory, "preview.db") });
  try {
    await client.execute("CREATE TABLE admin_workspaces (id TEXT PRIMARY KEY)");
    await client.execute("CREATE TABLE admin_ai_provider_secrets (id TEXT PRIMARY KEY, ciphertext TEXT)");
    const result = await applyAdminGuardianGithubMigration(client);
    assert.deepEqual(result, {
      applied: true,
      migration: "0022_guardian_github_device_authorization.sql"
    });
    const guardianCredentials = await client.execute(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'admin_guardian_github_credentials'"
    );
    const guardianSessions = await client.execute(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'admin_guardian_github_device_sessions'"
    );
    const legacy = await client.execute(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'admin_ai_provider_secrets'"
    );
    const migrationLedger = await client.execute(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'admin_schema_migrations'"
    );
    assert.equal(guardianCredentials.rows.length, 1);
    assert.equal(guardianSessions.rows.length, 1);
    assert.equal(legacy.rows.length, 1, "targeted migration must not run unrelated migration 0021");
    assert.equal(migrationLedger.rows.length, 0, "targeted migration must not mark the full chain as applied");
    await applyAdminGuardianGithubMigration(client);
  } finally {
    await client.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("Guardian GitHub targeted migration is Preview-only", async () => {
  const directory = await mkdtemp(join(tmpdir(), "barq-guardian-github-production-"));
  const env = createNodeEnvironment({
    LIBSQL_URL: "file:" + join(directory, "production.db"),
    JWT_SECRET: "isolated-node-admin-production-test-secret",
    BARQ_ADMIN_GITHUB_DEVICE_MIGRATE: "true",
    RAILWAY_ENVIRONMENT_NAME: "production"
  });
  try {
    await assert.rejects(
      () => startNodeApiServer({ env, disableScheduler: true, logger: silentLogger }),
      /restricted to Railway Preview/
    );
    const tables = await env.__databaseClient.execute(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'admin_guardian_github_%'"
    );
    assert.equal(tables.rows.length, 0, "production guard must run before any schema change");
  } finally {
    await env.__databaseClient.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("standalone adapter preserves HEAD and OPTIONS behavior", async () => {
  const methods = [];
  await withServer(async request => {
    methods.push(request.method);
    return new Response(null, { status: request.method === "OPTIONS" ? 204 : 200 });
  }, async base => {
    const head = await fetch(base + "/health/live", { method: "HEAD" });
    const options = await fetch(base + "/api/auth/login", { method: "OPTIONS" });
    assert.equal(head.status, 200);
    assert.equal(options.status, 204);
  });
  assert.deepEqual(methods, ["HEAD", "OPTIONS"]);
});


test("standalone server refuses startup when its database readiness probe fails", async () => {
  await assert.rejects(
    () => startNodeApiServer({
      env: { DB: { async healthCheck() { return false; } } },
      disableScheduler: true,
      logger: silentLogger
    }),
    /database readiness check failed/
  );
});

test("standalone HTTP adapter can serve the real Worker liveness route", async () => {
  await withServer(undefined, async base => {
    const response = await fetch(base + "/health/live");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: "alive", service: "barq-api" });
  });
});


test("standalone Node API serves real Worker readiness over a local libSQL database", async () => {
  const directory = await mkdtemp(join(tmpdir(), "barq-node-api-"));
  let instance;
  try {
    const env = createNodeEnvironment({
      LIBSQL_URL: "file:" + join(directory, "barq-test.db"),
      JWT_SECRET: "isolated-node-api-test-secret"
    });
    instance = await startNodeApiServer({
      env,
      port: 0,
      host: "127.0.0.1",
      disableScheduler: true,
      logger: silentLogger
    });
    const base = "http://127.0.0.1:" + instance.port;
    const live = await fetch(base + "/health/live");
    const ready = await fetch(base + "/health/ready");
    assert.equal(live.status, 200);
    assert.deepEqual(await live.json(), { status: "alive", service: "barq-api" });
    assert.equal(ready.status, 200);
    assert.deepEqual(await ready.json(), { status: "ready", service: "barq-api" });
  } finally {
    await instance?.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("Guardian starts on the standalone server and probes local readiness with durable audit", async () => {
  const directory = await mkdtemp(join(process.cwd(), ".barq-node-guardian-"));
  let instance;
  const token = "guardian-status-test-token-123456";
  try {
    const env = createNodeEnvironment({
      LIBSQL_URL: "file:" + join(directory, "barq-guardian.db"),
      JWT_SECRET: "isolated-node-guardian-test-secret",
      BARQ_GUARDIAN_MONITOR: "true",
      BARQ_GUARDIAN_STATUS_TOKEN: token,
      BARQ_GUARDIAN_AUDIT_DIR: join(directory, "audit")
    });
    instance = await startNodeApiServer({
      env, port: 0, host: "127.0.0.1", disableScheduler: true, logger: silentLogger
    });
    const url = "http://127.0.0.1:" + instance.port + "/internal/guardian/status";
    let status;
    for (let attempt = 0; attempt < 30; attempt++) {
      const response = await fetch(url, { headers: { authorization: "Bearer " + token } });
      assert.equal(response.status, 200);
      status = await response.json();
      if (status.checks.readiness.ok === true) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(status.running, true);
    assert.equal(status.checks.readiness.ok, true, "default readiness probe must use the local listener");
    assert.equal(status.checks.database.ok, true);
    assert.equal(status.durableAudit, true);
  } finally {
    await instance?.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("Railway Preview startup applies Admin migrations and exposes the /admin route", async () => {
  const directory = await mkdtemp(join(tmpdir(), "barq-node-admin-"));
  let instance;
  try {
    const env = createNodeEnvironment({
      LIBSQL_URL: "file:" + join(directory, "barq-admin-test.db"),
      JWT_SECRET: "isolated-node-admin-test-secret",
      BARQ_ADMIN_AUTO_MIGRATE: "true",
      RAILWAY_ENVIRONMENT_NAME: "preview"
    });
    instance = await startNodeApiServer({
      env,
      port: 0,
      host: "127.0.0.1",
      disableScheduler: true,
      logger: silentLogger
    });
    const response = await fetch("http://127.0.0.1:" + instance.port + "/admin/health");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, service: "barq-admin" });
    const applied = await env.__databaseClient.execute(
      "SELECT migration_name FROM admin_schema_migrations ORDER BY migration_name"
    );
    assert.equal(applied.rows.length, 27);
    assert.equal(applied.rows.at(-1)?.migration_name, "0027_brain_execution_patch_decisions.sql");
  } finally {
    await instance?.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("automatic Admin migrations are rejected outside Railway Preview", async () => {
  const directory = await mkdtemp(join(tmpdir(), "barq-node-admin-production-"));
  const env = createNodeEnvironment({
    LIBSQL_URL: "file:" + join(directory, "barq-admin-production-test.db"),
    JWT_SECRET: "isolated-node-admin-test-secret",
    BARQ_ADMIN_AUTO_MIGRATE: "true",
    RAILWAY_ENVIRONMENT_NAME: "production"
  });
  try {
    await assert.rejects(
      () => startNodeApiServer({ env, disableScheduler: true, logger: silentLogger }),
      /restricted to Railway Preview/
    );
    await assert.rejects(
      () => env.__databaseClient.execute("SELECT migration_name FROM admin_schema_migrations"),
      /no such table/i,
      "production startup guard must reject before creating migration metadata"
    );
  } finally {
    await env.__databaseClient.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("BARQ Brain execution targeted migrations apply only additive 0025-0027 schema and are retry-safe", async () => {
  const directory = await mkdtemp(join(tmpdir(), "barq-brain-execution-migration-"));
  const client = createClient({ url: "file:" + join(directory, "preview.db") });
  try {
    await client.execute("CREATE TABLE preserve_existing_data (id TEXT PRIMARY KEY, value TEXT)");
    await client.execute("INSERT INTO preserve_existing_data (id, value) VALUES ('keep', 'unchanged')");
    const { readdir } = await import("node:fs/promises");
    const migrationDirectory = new URL("../admin/migrations/", import.meta.url);
    const names = (await readdir(migrationDirectory))
      .filter(name => /^\d{4}_[a-z0-9_]+\.sql$/i.test(name) && Number(name.slice(0, 4)) <= 21)
      .sort();
    for (const name of names) {
      await client.executeMultiple(await readFile(new URL(name, migrationDirectory), "utf8"));
    }
    const first = await applyAdminBrainExecutionMigrations(client);
    const second = await applyAdminBrainExecutionMigrations(client);
    assert.deepEqual(first, {
      applied: true,
      migrations: [
        "0025_brain_execution_state.sql",
        "0026_brain_execution_patch_proposals.sql",
        "0027_brain_execution_patch_decisions.sql"
      ]
    });
    assert.deepEqual(second, first, "targeted Brain migrations must be safe to retry");
    const ledger = await client.execute(
      "SELECT migration_name FROM admin_brain_execution_schema_migrations ORDER BY migration_name"
    );
    assert.equal(ledger.rows.length, 3);
    const githubCredentials = await client.execute(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'admin_guardian_github_credentials'"
    );
    const githubSessions = await client.execute(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'admin_guardian_github_device_sessions'"
    );
    assert.equal(githubCredentials.rows.length, 1, "Guardian must have secure GitHub credential storage");
    assert.equal(githubSessions.rows.length, 1, "Guardian must have Device Flow session storage");
    const fullLedger = await client.execute(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'admin_schema_migrations'"
    );
    assert.equal(fullLedger.rows.length, 0, "targeted migration must not run or create the full Admin migration ledger");
    const preserved = await client.execute("SELECT value FROM preserve_existing_data WHERE id = 'keep'");
    assert.equal(preserved.rows[0]?.value, "unchanged");
  } finally {
    await client.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("BARQ Brain execution targeted migration refuses Production before schema writes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "barq-brain-execution-production-"));
  const env = createNodeEnvironment({
    LIBSQL_URL: "file:" + join(directory, "production.db"),
    JWT_SECRET: "isolated-node-admin-production-test-secret",
    BARQ_ADMIN_BRAIN_EXECUTION_MIGRATE: "true",
    RAILWAY_ENVIRONMENT_NAME: "production"
  });
  try {
    await assert.rejects(
      () => startNodeApiServer({ env, disableScheduler: true, logger: silentLogger }),
      /restricted to Railway Preview/
    );
    const ledger = await env.__databaseClient.execute(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'admin_brain_execution_schema_migrations'"
    );
    assert.equal(ledger.rows.length, 0, "production guard must run before any schema write");
  } finally {
    await env.__databaseClient.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("all BARQ Admin migrations apply idempotently to an isolated libSQL Preview database", async () => {
  const directory = await mkdtemp(join(tmpdir(), "barq-admin-full-migrations-"));
  const client = createClient({ url: "file:" + join(directory, "preview.db") });
  try {
    const first = await applyAdminPreviewMigrations(client);
    const second = await applyAdminPreviewMigrations(client);
    assert.equal(first, 27);
    assert.equal(second, 27);
    const applied = await client.execute("SELECT migration_name FROM admin_schema_migrations ORDER BY migration_name");
    assert.equal(applied.rows.length, 27);
    assert.equal(applied.rows.at(-1)?.migration_name, "0027_brain_execution_patch_decisions.sql");
    const credentials = await client.execute("PRAGMA table_info(admin_guardian_github_credentials)");
    const sessions = await client.execute("PRAGMA table_info(admin_guardian_github_device_sessions)");
    assert.ok(credentials.rows.some(row => row.name === "ciphertext"));
    assert.ok(credentials.rows.some(row => row.name === "github_user_id"));
    assert.ok(sessions.rows.some(row => row.name === "user_code"));
    assert.ok(sessions.rows.some(row => row.name === "expires_at"));
  } finally {
    await client.close();
    await rm(directory, { recursive: true, force: true });
  }
});


test("Railway credential migration is additive, isolated, and verified", async () => {
  const directory = await mkdtemp(join(tmpdir(), "barq-admin-railway-migration-"));
  const client = createClient({ url: "file:" + join(directory, "preview.db") });
  try {
    await client.execute("CREATE TABLE admin_workspaces (id TEXT PRIMARY KEY)");
    const result = await applyAdminRailwayCredentialsMigration(client);
    assert.deepEqual(result, {
      applied: true,
      migration: "0023_railway_project_credentials.sql"
    });
    const columns = await client.execute("PRAGMA table_info(admin_railway_credentials)");
    assert.ok(columns.rows.some(row => row.name === "ciphertext"));
    assert.ok(columns.rows.some(row => row.name === "project_id"));
    assert.ok(columns.rows.some(row => row.name === "token_type"));
    assert.ok(columns.rows.some(row => row.name === "workspace_id"));
  } finally {
    await client.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("Railway credential migration refuses Production before schema writes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "barq-admin-railway-production-"));
  const env = createNodeEnvironment({
    LIBSQL_URL: "file:" + join(directory, "barq-admin-production-test.db"),
    JWT_SECRET: "isolated-node-admin-test-secret",
    BARQ_ADMIN_RAILWAY_MIGRATE: "true",
    RAILWAY_ENVIRONMENT_NAME: "production"
  });
  try {
    await assert.rejects(
      () => startNodeApiServer({ env, disableScheduler: true, logger: silentLogger }),
      /restricted to Railway Preview/
    );
    const table = await env.__databaseClient.execute(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'admin_railway_credentials'"
    );
    assert.equal(table.rows.length, 0);
  } finally {
    await env.__databaseClient.close();
    await rm(directory, { recursive: true, force: true });
  }
});
