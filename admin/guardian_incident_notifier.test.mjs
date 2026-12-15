import test from "node:test";
import assert from "node:assert/strict";
import { createGuardianIncidentNotifier } from "./guardian_incident_notifier.js";

function fakeDb() {
  const calls = [];
  let activeId = null;
  return {
    calls,
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              calls.push({ kind: "first", sql, args });
              if (sql.includes("SELECT id FROM admin_workspaces")) return { id: "workspace-1" };
              if (sql.includes("INSERT INTO admin_platform_incidents")) {
                if (activeId) return { id: activeId, recurrence_count: 2 };
                activeId = args[0];
                return { id: activeId, recurrence_count: 1 };
              }
              if (sql.includes("UPDATE admin_platform_incidents")) {
                const id = activeId;
                activeId = null;
                return id ? { id } : null;
              }
              return null;
            },
            async run() {
              calls.push({ kind: "run", sql, args });
              return { meta: { changes: 1 } };
            }
          };
        }
      };
    }
  };
}

test("Guardian outage and recovery persist owner-scoped incidents and immutable audit events", async () => {
  const db = fakeDb();
  const logs = [];
  const notifier = createGuardianIncidentNotifier({
    db, ownerSubject: "owner-subject",
    logger: { warn: (...args) => logs.push(args), info: (...args) => logs.push(args) },
    now: () => new Date("2026-12-15T00:00:00.000Z")
  });

  await notifier.onAlert({ check: "readiness", detail: "http_503" });
  await notifier.onAlert({ check: "readiness", detail: "http_503" });
  await notifier.onRecovery({ check: "readiness", downSince: "2026-12-14T23:59:00.000Z", failures: 2 });

  const incidents = db.calls.filter(call => call.sql.includes("INSERT INTO admin_platform_incidents"));
  assert.equal(incidents.length, 2);
  assert.equal(incidents[0].args[1], "workspace-1");
  assert.equal(incidents[0].args[3], "barq_api");
  assert.equal(incidents[0].args[5], "guardian_readiness_unhealthy");

  const eventCalls = db.calls.filter(call => call.sql.includes("INSERT INTO admin_platform_incident_events"));
  assert.deepEqual(eventCalls.slice(0, 2).map(call => call.args[3]), ["alert.opened", "alert.recurred"]);
  assert.match(eventCalls[2].sql, /incident\\.resolved/);
  const auditCalls = db.calls.filter(call => call.sql.includes("INSERT INTO admin_audit_events"));
  assert.deepEqual(auditCalls.map(call => call.args[3]), [
    "platform.alert.opened", "platform.alert.deduplicated", "platform.incident.resolved"
  ]);
  assert.equal(logs.length, 3);
});
