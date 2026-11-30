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

test("scheduling migration is workspace-scoped, opt-in and duplicate-safe", () => {
  const schema = readFileSync(new URL("./migrations/0016_platform_scheduling.sql", import.meta.url), "utf8");
  assert.match(schema, /enabled INTEGER NOT NULL DEFAULT 0 CHECK \(enabled IN \(0, 1\)\)/);
  assert.match(schema, /interval_minutes BETWEEN 15 AND 1440/);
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
});
