import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import { createLibsqlDatabaseProvider } from "../src/src/runtime_adapters.js";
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


test("Guardian incident notifier persists real incidents and recovery in libSQL", async () => {
  const directory = mkdtempSync(join(tmpdir(), "barq-guardian-notifier-"));
  const client = createClient({ url: "file:" + join(directory, "admin.db") });
  try {
    for (const name of ["0001_admin_workspace.sql", "0012_platform_observations.sql", "0013_platform_incidents.sql"]) {
      const sql = readFileSync(new URL("./migrations/" + name, import.meta.url), "utf8");
      await client.executeMultiple(sql);
    }
    await client.execute({
      sql: "INSERT INTO admin_workspaces (id, owner_subject) VALUES (?, ?)",
      args: ["workspace-live-test", "owner-live-test"]
    });
    const db = createLibsqlDatabaseProvider(client);
    const notifier = createGuardianIncidentNotifier({
      db, ownerSubject: "owner-live-test", logger: { warn() {}, info() {} },
      now: () => new Date("2026-12-15T00:00:00.000Z")
    });

    await notifier.onAlert({ check: "database", detail: "healthCheck=false" });
    let incidents = await client.execute("SELECT * FROM admin_platform_incidents");
    assert.equal(incidents.rows.length, 1);
    assert.equal(incidents.rows[0].workspace_id, "workspace-live-test");
    assert.equal(incidents.rows[0].source_id, "admin_database");
    assert.equal(incidents.rows[0].status, "open");

    await notifier.onRecovery({ check: "database", downSince: "2026-12-14T23:59:00.000Z", failures: 2 });
    incidents = await client.execute("SELECT * FROM admin_platform_incidents");
    assert.equal(incidents.rows[0].status, "resolved");
    const events = await client.execute("SELECT event_type FROM admin_platform_incident_events ORDER BY created_at, rowid");
    assert.deepEqual(events.rows.map(row => row.event_type), ["alert.opened", "incident.resolved"]);
    const audit = await client.execute("SELECT event_type FROM admin_audit_events ORDER BY created_at, rowid");
    assert.deepEqual(audit.rows.map(row => row.event_type), ["platform.alert.opened", "platform.incident.resolved"]);
  } finally {
    client.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
