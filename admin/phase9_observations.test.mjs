import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker, { validatePlatformObservationInput } from "./worker.js";

const valid = {
  sourceId: "admin_database",
  status: "healthy",
  scope: "service",
  observedAt: new Date(Date.now() - 1000).toISOString(),
  freshnessSeconds: 30,
  confidence: "high",
  reasonCode: "probe_ok",
  correlationId: "probe-2026-11-30"
};

test("platform observation contract accepts bounded aggregate health evidence", () => {
  const result = validatePlatformObservationInput(valid);
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, {
    ...valid,
    correlationId: valid.correlationId
  });
});

test("platform observation contract rejects unknown sources and statuses", () => {
  assert.deepEqual(validatePlatformObservationInput({ ...valid, sourceId: "users_table" }),
    { ok: false, error: "invalid_observation_contract" });
  assert.deepEqual(validatePlatformObservationInput({ ...valid, status: "maybe" }),
    { ok: false, error: "invalid_observation_contract" });
});

test("platform observation contract rejects stale-shaped timestamps, future times, and invalid freshness", () => {
  assert.equal(validatePlatformObservationInput({ ...valid, observedAt: "yesterday" }).ok, false);
  assert.equal(validatePlatformObservationInput({
    ...valid, observedAt: new Date(Date.now() + 60 * 60 * 1000).toISOString()
  }).ok, false);
  assert.equal(validatePlatformObservationInput({ ...valid, freshnessSeconds: -1 }).ok, false);
  assert.equal(validatePlatformObservationInput({ ...valid, freshnessSeconds: 31536001 }).ok, false);
});

test("platform observation contract rejects arbitrary evidence text and malformed metadata", () => {
  assert.equal(validatePlatformObservationInput({ ...valid, reasonCode: "phone:+967123456789" }).ok, false);
  assert.equal(validatePlatformObservationInput({ ...valid, correlationId: "short" }).ok, false);
  assert.equal(validatePlatformObservationInput({ ...valid, confidence: "certain" }).ok, false);
  assert.equal(validatePlatformObservationInput(null).ok, false);
});

test("observation routes require owner authentication before database access", async () => {
  let databaseCalls = 0;
  const env = { ADMIN_DB: { prepare() {
    databaseCalls += 1;
    throw new Error("unauthenticated_request_must_not_query_database");
  } } };
  for (const request of [
    new Request("https://admin.example/v1/platform/observations"),
    new Request("https://admin.example/v1/platform/observations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(valid)
    })
  ]) {
    const result = await worker.fetch(request, env);
    assert.equal(result.status, 401);
    assert.deepEqual(await result.json(), { error: "unauthorized" });
  }
  assert.equal(databaseCalls, 0);
});

test("observation storage is workspace-scoped, immutable, and excludes private BARQ content", () => {
  const schema = readFileSync(new URL("./migrations/0012_platform_observations.sql", import.meta.url), "utf8");
  const workerSource = readFileSync(new URL("./worker.js", import.meta.url), "utf8");
  assert.match(schema, /workspace_id TEXT NOT NULL/);
  assert.match(schema, /UNIQUE \(workspace_id, source_id, observed_at\)/);
  assert.match(schema, /BEFORE UPDATE ON admin_platform_observations/);
  assert.match(schema, /BEFORE DELETE ON admin_platform_observations/);
  assert.match(workerSource, /WHERE workspace_id = \? AND source_id = \? AND observed_at = \?/);
  assert.match(workerSource, /FROM admin_platform_observations WHERE \$\{filter\}/);
  assert.doesNotMatch(schema, /phone|message_body|media_url|private_messages|group_messages/i);
  assert.doesNotMatch(workerSource.slice(
    workerSource.indexOf('if (request.method === "POST" && url.pathname === "/v1/platform/observations")'),
    workerSource.indexOf('if (request.method === "GET" && url.pathname === "/v1/platform/health")')
  ), /phone|message_body|media_url|private_messages|group_messages/i);
});
