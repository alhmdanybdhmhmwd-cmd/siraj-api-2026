import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker, { validatePlatformAlertInput, validatePlatformReportQuery } from "./worker.js";

const validAlert = {
  sourceId: "admin_database",
  severity: "error",
  fingerprint: "a".repeat(64),
  reasonCode: "database_probe_failed",
  observedAt: new Date(Date.now() - 1000).toISOString()
};

test("platform alert contract accepts bounded, source-linked incident metadata", () => {
  const result = validatePlatformAlertInput(validAlert);
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, { ...validAlert, evidenceObservationId: null });
});

test("platform alert contract rejects arbitrary text, unsupported sources and invalid severity", () => {
  for (const value of [
    { ...validAlert, sourceId: "private_messages" },
    { ...validAlert, severity: "panic" },
    { ...validAlert, fingerprint: "userphone967777777777" },
    { ...validAlert, reasonCode: "phone:+967777777777" },
    { ...validAlert, observedAt: "not-a-date" },
    { ...validAlert, observedAt: new Date(Date.now() + 3600000).toISOString() },
    { ...validAlert, evidenceObservationId: "not-a-uuid" },
    null
  ]) assert.equal(validatePlatformAlertInput(value).ok, false);
});

test("alert routes require owner authentication before database access", async () => {
  let databaseCalls = 0;
  const env = { ADMIN_DB: { prepare() {
    databaseCalls += 1;
    throw new Error("unauthenticated_alert_request_must_not_query_database");
  } } };
  const requests = [
    new Request("https://admin.example/v1/platform/alerts"),
    new Request("https://admin.example/v1/platform/alerts", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(validAlert)
    }),
    new Request("https://admin.example/v1/platform/alerts/00000000-0000-4000-8000-000000000001/acknowledge", { method: "POST" })
  ];
  for (const request of requests) {
    const result = await worker.fetch(request, env);
    assert.equal(result.status, 401);
    assert.deepEqual(await result.json(), { error: "unauthorized" });
  }
  assert.equal(databaseCalls, 0);
});

test("incident schema deduplicates active fingerprints and preserves immutable lifecycle events", () => {
  const schema = readFileSync(new URL("./migrations/0013_platform_incidents.sql", import.meta.url), "utf8");
  const workerSource = readFileSync(new URL("./worker.js", import.meta.url), "utf8");
  assert.match(schema, /UNIQUE INDEX IF NOT EXISTS idx_admin_platform_incidents_active_fingerprint/);
  assert.match(schema, /WHERE status IN \('open','acknowledged'\)/);
  assert.match(schema, /BEFORE UPDATE ON admin_platform_incident_events/);
  assert.match(schema, /BEFORE DELETE ON admin_platform_incident_events/);
  assert.match(workerSource, /ON CONFLICT\(workspace_id, fingerprint\) WHERE status IN \('open','acknowledged'\)/);
  assert.match(workerSource, /WHERE id = \? AND workspace_id = \? AND status = \?/);
  assert.doesNotMatch(schema, /phone|message_body|media_url|private_messages|group_messages/i);
});

test("platform report query enforces bounded windows and pagination", () => {
  const from = new Date(Date.now() - 7 * 86400000).toISOString();
  const to = new Date().toISOString();
  const params = new URLSearchParams({ kind: "all", from, to, page: "2", pageSize: "20" });
  assert.deepEqual(validatePlatformReportQuery(params), {
    ok: true, value: { kind: "all", from, to, page: 2, pageSize: 20, offset: 20 }
  });
  for (const invalid of [
    new URLSearchParams({ kind: "messages", from, to }),
    new URLSearchParams({ kind: "all", from: "yesterday", to }),
    new URLSearchParams({ kind: "all", from: new Date(Date.now() - 40 * 86400000).toISOString(), to }),
    new URLSearchParams({ kind: "all", from, to, pageSize: "500" }),
    new URLSearchParams({ kind: "all", from, to, page: "0" })
  ]) assert.equal(validatePlatformReportQuery(invalid).ok, false);
});

test("platform report route requires owner authentication before database access", async () => {
  let databaseCalls = 0;
  const env = { ADMIN_DB: { prepare() {
    databaseCalls += 1;
    throw new Error("unauthenticated_report_request_must_not_query_database");
  } } };
  const from = new Date(Date.now() - 86400000).toISOString();
  const to = new Date().toISOString();
  const request = new Request(`https://admin.example/v1/platform/reports?kind=all&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
  const result = await worker.fetch(request, env);
  assert.equal(result.status, 401);
  assert.deepEqual(await result.json(), { error: "unauthorized" });
  assert.equal(databaseCalls, 0);
});

test("platform report queries are workspace-scoped and export-safe", () => {
  const source = readFileSync(new URL("./worker.js", import.meta.url), "utf8");
  const start = source.indexOf('url.pathname === "/v1/platform/reports"');
  const end = source.indexOf('return response({ error: "not_found" }, 404, allowedOrigin);', start);
  assert.ok(start >= 0 && end > start, "report route must exist");
  const route = source.slice(start, end);
  assert.match(route, /admin_platform_observations WHERE workspace_id = \?/);
  assert.match(route, /admin_platform_incidents WHERE workspace_id = \?/);
  assert.match(route, /ORDER BY[\s\S]*LIMIT \? OFFSET \?/);
  assert.match(route, /ci_results_not_ingested/);
  assert.doesNotMatch(route, /SELECT[\s\S]{0,500}(?:fingerprint|actor_subject|evidence_observation_id|details_json|phone_number|message_body|media_url)/i);
  assert.match(route, /redaction: "identifiers_and_private_content_excluded"/);
});
