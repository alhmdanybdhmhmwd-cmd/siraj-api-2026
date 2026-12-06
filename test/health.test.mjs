import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const workerPath = new URL("../src/src/index.js", import.meta.url);
let workerSource = await readFile(workerPath, "utf8");
const summarySource = await readFile(new URL("../src/src/conversation_summary.js", import.meta.url), "utf8");
const adapterSource = await readFile(new URL("../src/src/runtime_adapters.js", import.meta.url), "utf8");
const notificationSource = await readFile(new URL("../src/src/notification_service.js", import.meta.url), "utf8");
const runtimeAdapterImport = workerSource.split("\n").find(line => line.includes("runtime_adapters.js"));
workerSource = workerSource.replace(runtimeAdapterImport, adapterSource.replaceAll("export function ", "function "));
workerSource = workerSource.replace(
  'import { sendBarqPushNotification } from "./notification_service.js";',
  notificationSource
    .replace('import { createPushProvider } from "./runtime_adapters.js";', '')
    .replaceAll("export async function ", "async function ")
);
workerSource = workerSource.replace(
  'import { handleResumableMediaUpload, cleanupExpiredUploadSessions } from "./media_multipart_routes.js";',
  'const handleResumableMediaUpload = async () => null; const cleanupExpiredUploadSessions = async () => ({ expired: 0 });'
);
workerSource = workerSource.replace(
  'import { handleResumableMediaUpload, cleanupExpiredUploadSessions } from "./media_multipart_routes.js";',
  'const handleResumableMediaUpload = async () => null; const cleanupExpiredUploadSessions = async () => ({ expired: 0 });'
);
workerSource = workerSource.replace(
  'import { createR2ObjectStorageProvider } from "./r2_storage.js";',
  'const createR2ObjectStorageProvider = () => ({ fetch: async () => new Response("", { status: 503 }), delete: async () => new Response("", { status: 204 }) });'
);
const workerModulePath = `/tmp/barq-health-worker-${process.pid}.mjs`;
await writeFile(workerModulePath, workerSource, "utf8");
const workerModule = await import(pathToFileURL(workerModulePath).href);
const fetchWorker = workerModule.default.fetch;

function request(path) {
  return new Request("https://barq.test" + path, { method: "GET" });
}

test("mobile diagnostics accept only bounded privacy-safe metadata", () => {
  const now = Date.parse("2026-12-05T12:00:00.000Z");
  const valid = { events: [{
    eventId: "1733400000000000_ab12cd", category: "network_error", area: "chat",
    errorType: "TimeoutException", appVersion: "1.3.7+22",
    occurredAt: "2026-12-05T11:59:00.000Z", message: "ignored", stack: "ignored"
  }] };
  const accepted = workerModule.validateMobileDiagnosticBatch(valid, now);
  assert.equal(accepted.ok, true);
  const profileAccepted = workerModule.validateMobileDiagnosticBatch({
    events: [{ ...valid.events[0], eventId: "1733400000000001_ab12cd", area: "profile" }]
  }, now);
  assert.equal(profileAccepted.ok, true);
  assert.equal(profileAccepted.events[0].area, "profile");
  assert.deepEqual(accepted.events[0], {
    eventId: "1733400000000000_ab12cd", category: "network_error", area: "chat",
    errorType: "TimeoutException", appVersion: "1.3.7+22",
    occurredAt: "2026-12-05T11:59:00.000Z"
  });
  for (const events of [
    [],
    Array.from({ length: 21 }, (_, index) => ({ ...valid.events[0], eventId: "event_id_" + index })),
    [{ ...valid.events[0], area: "unknown-area" }],
    [{ ...valid.events[0], category: "secret_dump" }],
    [{ ...valid.events[0], errorType: "Error with private text" }],
    [{ ...valid.events[0], occurredAt: "not-a-date" }]
  ]) assert.equal(workerModule.validateMobileDiagnosticBatch({ events }, now).ok, false);
});

test("mobile diagnostics endpoint requires an authenticated session and stores only allowlisted fields", async () => {
  const secret = "mobile-diagnostics-test-secret";
  const token = await workerModule.signToken({ id: "diagnostic-user", username: "diagnostic_user" }, secret, 0, null);
  const writes = [];
  const statements = [];
  const env = {
    JWT_SECRET: secret,
    DB: {
      prepare(sql) {
        statements.push(sql);
        return {
          bind(...args) {
            return {
              async first() {
                if (sql.includes("SELECT session_version")) return { session_version: 0 };
                if (sql.includes("SELECT 1 FROM revoked_sessions")) return null;
                if (sql.includes("SELECT COUNT(*) AS total FROM barq_mobile_diagnostics")) return { total: 0 };
                return null;
              },
              async run() {
                writes.push({ sql, args });
                return { meta: { changes: 1 } };
              }
            };
          }
        };
      }
    }
  };
  const event = {
    eventId: "1733400000000000_ab12cd",
    category: "flutter_error",
    area: "chat",
    errorType: "StateError",
    appVersion: "1.3.7+22",
    occurredAt: new Date().toISOString(),
    message: "must not be stored",
    stack: "must not be stored"
  };
  const unauthorized = await fetchWorker(new Request("https://barq.test/api/diagnostics/mobile", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ events: [event] })
  }), env);
  assert.equal(unauthorized.status, 401);
  assert.equal(writes.length, 0);

  const response = await fetchWorker(new Request("https://barq.test/api/diagnostics/mobile", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + token
    },
    body: JSON.stringify({ events: [event] })
  }), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { accepted: 1 });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].args.length, 7);
  assert.equal(writes[0].args[0], "diagnostic-user");
  assert.equal(writes[0].args[2], "flutter_error");
  assert.equal(writes[0].args[3], "chat");
  assert.equal(writes[0].args[4], "StateError");
  assert.ok(statements.some(sql => sql.includes("barq_mobile_diagnostics")));
  assert.ok(statements.every(sql => !sql.includes("stack") && !sql.includes("message")));
});

test("GET /health/live succeeds without database or secrets", async () => {
  const response = await fetchWorker(request("/health/live"), {});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "alive", service: "barq-api" });
});

test("GET /health/ready returns 503 when required configuration is missing", async () => {
  const noDatabase = await fetchWorker(request("/health/ready"), { JWT_SECRET: "test" });
  assert.equal(noDatabase.status, 503);
  assert.deepEqual(await noDatabase.json(), { status: "not_ready" });

  const noSecret = await fetchWorker(request("/health/ready"), {
    DB: { prepare() { throw new Error("DB must not be queried"); } }
  });
  assert.equal(noSecret.status, 503);
  assert.deepEqual(await noSecret.json(), { status: "not_ready" });
});

test("GET /health/ready performs only a read-only SELECT probe", async () => {
  const statements = [];
  const env = {
    JWT_SECRET: "unit-test-secret",
    DB: {
      prepare(sql) {
        statements.push(sql);
        return { async first() { return { ok: 1 }; } };
      }
    }
  };
  const response = await fetchWorker(request("/health/ready"), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ready", service: "barq-api" });
  assert.deepEqual(statements, ["SELECT 1 AS ok"]);
  assert.ok(statements.every(sql => /^\s*SELECT\b/i.test(sql)));
});

test("GET /health/ready returns 503 when the database probe fails", async () => {
  const env = {
    JWT_SECRET: "unit-test-secret",
    DB: { prepare() { throw new Error("simulated unavailable database"); } }
  };
  const response = await fetchWorker(request("/health/ready"), env);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { status: "not_ready" });
});


test("mobile diagnostic records are deleted after the 30-day retention window", async () => {
  let statement = "";
  const result = await workerModule.cleanupExpiredMobileDiagnostics({
    DB: {
      prepare(sql) {
        statement = sql;
        return { async run() { return { meta: { changes: 3 } }; } };
      }
    }
  });
  assert.deepEqual(result, { deleted: 3, retentionDays: 30 });
  assert.match(statement, /DELETE FROM barq_mobile_diagnostics/);
  assert.match(statement, /-30 days/);
});

test("scheduled rate-limit cleanup removes expired rows from initialized tables", async () => {
  const statements = [];
  const env = {
    DB: {
      prepare(sql) {
        statements.push(sql);
        return {
          bind(value) {
            if (sql.includes("sqlite_master")) {
              return { async first() { return { present: 1 }; } };
            }
            assert.equal(value, 1_700_000_000 - 86_400);
            return { async run() { return { meta: { changes: 2 } }; } };
          }
        };
      }
    }
  };
  const result = await workerModule.cleanupExpiredRateLimits(env, 1_700_000_000_000);
  assert.deepEqual(result, {
    login_rate_limits: 2,
    recovery_rate_limits: 2,
    transcription_rate_limits: 2
  });
  assert.equal(statements.filter(sql => sql.includes("sqlite_master")).length, 3);
  assert.equal(statements.filter(sql => sql.includes("DELETE FROM")).length, 3);
  assert.ok(statements.some(sql => sql.includes("DELETE FROM transcription_rate_limits")));
});

test("scheduled rate-limit cleanup skips an uninitialized transcription table", async () => {
  const deletes = [];
  const env = {
    DB: {
      prepare(sql) {
        return {
          bind(value) {
            if (sql.includes("sqlite_master")) {
              return { async first() { return value === "transcription_rate_limits" ? null : { present: 1 }; } };
            }
            deletes.push(sql);
            return { async run() { return { meta: { changes: 1 } }; } };
          }
        };
      }
    }
  };
  const result = await workerModule.cleanupExpiredRateLimits(env, 1_700_000_000_000);
  assert.deepEqual(result, {
    login_rate_limits: 1,
    recovery_rate_limits: 1,
    transcription_rate_limits: 0
  });
  assert.equal(deletes.length, 2);
  assert.ok(!deletes.some(sql => sql.includes("transcription_rate_limits")));
});
