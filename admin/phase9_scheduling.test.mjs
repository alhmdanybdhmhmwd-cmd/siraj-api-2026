import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker, {
  validatePlatformScheduleInput,
  runScheduledPlatformChecks
} from "./worker.js";

test("platform schedule is opt-in and interval is bounded", () => {
  assert.deepEqual(validatePlatformScheduleInput({ enabled: false, intervalMinutes: 60 }), {
    ok: true, value: { enabled: false, intervalMinutes: 60 }
  });
  assert.equal(validatePlatformScheduleInput({ enabled: true, intervalMinutes: 15 }).ok, true);
  for (const value of [
    null, [], { enabled: 1, intervalMinutes: 60 },
    { enabled: true, intervalMinutes: 14 },
    { enabled: true, intervalMinutes: 1441 },
    { enabled: true, intervalMinutes: 15.5 }
  ]) {
    assert.equal(validatePlatformScheduleInput(value).ok, false);
  }
});

test("background schedule endpoints require owner authentication before database access", async () => {
  let databaseCalls = 0;
  const env = {
    ADMIN_DB: { prepare() {
      databaseCalls += 1;
      throw new Error("unauthenticated_schedule_request_must_not_query_database");
    } }
  };
  for (const request of [
    new Request("https://admin.example/v1/platform/schedule"),
    new Request("https://admin.example/v1/platform/schedule", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: true, intervalMinutes: 15 })
    })
  ]) {
    const result = await worker.fetch(request, env);
    assert.equal(result.status, 401);
    assert.deepEqual(await result.json(), { error: "unauthorized" });
  }
  assert.equal(databaseCalls, 0);
});

test("scheduler safely skips when its database binding is unavailable", async () => {
  assert.deepEqual(await runScheduledPlatformChecks({}, new Date("2026-12-01T00:00:00.000Z")), {
    processed: 0, skipped: "admin_database_unavailable"
  });
});

test("scheduled checks execute once per workspace and scheduled slot", async () => {
  const dueRows = [{
    workspace_id: "workspace-a",
    interval_minutes: 60,
    failure_count: 0,
    next_run_at: "2026-12-01 00:00:00"
  }];
  const claimedSlots = new Set();
  const observations = [];
  const db = {
    prepare(sql) {
      return {
        all: async () => ({ results: dueRows }),
        first: async () => ({ ok: 1 }),
        bind(...args) {
          return {
            all: async () => ({ results: dueRows }),
            first: async () => ({ ok: 1 }),
            run: async () => {
              if (sql.includes("INSERT INTO admin_platform_schedule_runs")) {
                const key = args[2] + ":" + args[1];
                if (claimedSlots.has(key)) return { meta: { changes: 0 } };
                claimedSlots.add(key);
                return { meta: { changes: 1 } };
              }
              if (sql.includes("INSERT INTO admin_platform_observations")) {
                observations.push(args);
              }
              return { meta: { changes: 1 } };
            }
          };
        }
      };
    },
    async batch(statements) {
      return Promise.all(statements.map(statement => statement.run()));
    }
  };
  const env = { ADMIN_DB: db, ADMIN_TASK_QUEUE: {}, ADMIN_AI: {} };
  const now = new Date("2026-12-01T00:01:00.000Z");
  const probeFetch = async () => new Response("", { status: 200 });

  const first = await runScheduledPlatformChecks(env, now, probeFetch);
  const duplicate = await runScheduledPlatformChecks(env, now, probeFetch);

  assert.deepEqual(first, { processed: 1, considered: 1 });
  assert.deepEqual(duplicate, { processed: 0, considered: 1 });
  assert.equal(observations.length, 4);
  assert.equal(observations[0][2], "admin_database");
  assert.equal(observations[1][2], "barq_api");
  assert.equal(observations[1][3], "unknown",
    "the Cloudflare-hosted BARQ API probe stays unknown when no health URL is configured");
  assert.equal(observations[2][3], "unknown");
  assert.equal(observations[3][3], "unknown");
});

test("scheduling migration is workspace-scoped, opt-in and duplicate-safe", () => {
  const schema = readFileSync(new URL("./migrations/0016_platform_scheduling.sql", import.meta.url), "utf8");
  assert.match(schema, /enabled INTEGER NOT NULL DEFAULT 0 CHECK \(enabled IN \(0, 1\)\)/);
  assert.match(schema, /interval_minutes BETWEEN 15 AND 1440/);
  assert.match(schema, /failure_count INTEGER NOT NULL DEFAULT 0/);
  assert.match(schema, /FOREIGN KEY \(workspace_id\) REFERENCES admin_workspaces/);
  assert.match(schema, /UNIQUE \(workspace_id, slot_key\)/);
  assert.match(schema, /admin_platform_schedule_runs_no_delete/);
  assert.doesNotMatch(schema, /message_body|media_url|phone_number|secret|access_token/i);
  const source = readFileSync(new URL("./worker.js", import.meta.url), "utf8");
  assert.match(source, /ON CONFLICT\(workspace_id, slot_key\) DO NOTHING/);
  assert.match(source, /async scheduled\(controller, env, ctx\)/);
  assert.match(source, /WHERE enabled = 1 AND next_run_at IS NOT NULL/);
  assert.match(source, /queue_binding_configured_unverified/);
  assert.match(source, /ai_binding_configured_unverified/);
  assert.match(source, /failure_count = failure_count \+ 1/);
  assert.match(source, /retryDelay = Math.min\(1440/);
  const mobile = readFileSync(new URL("./mobile/lib/main.dart", import.meta.url), "utf8");
  assert.ok(mobile.includes('const delays = [30, 60, 120, 300, 600]'));
  assert.match(mobile, /X-Idempotency-Key/);
  assert.match(mobile, /_scheduleOutboxRetry/);
});
