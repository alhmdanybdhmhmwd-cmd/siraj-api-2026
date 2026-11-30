import test from "node:test";
import assert from "node:assert/strict";
import worker, { validatePlatformCiRunInput } from "./worker.js";

const validRun = {
  workflowKey: "admin_quality", runId: 12345, commitSha: "a".repeat(40),
  status: "completed", conclusion: "success",
  startedAt: "2026-11-30T19:00:00.000Z", completedAt: "2026-11-30T19:02:00.000Z"
};

test("CI report contract accepts bounded workflow metadata", () => {
  const result = validatePlatformCiRunInput(validRun);
  assert.equal(result.ok, true);
  assert.equal(result.value.commitSha, "a".repeat(40));
});

test("CI report contract rejects arbitrary workflows, invalid SHAs and inconsistent conclusions", () => {
  for (const value of [
    { ...validRun, workflowKey: "secret_workflow" },
    { ...validRun, runId: -1 },
    { ...validRun, commitSha: "private-data" },
    { ...validRun, status: "running" },
    { ...validRun, status: "in_progress", conclusion: "success" },
    { ...validRun, status: "completed", conclusion: null },
    { ...validRun, status: "completed", completedAt: null },
    { ...validRun, status: "in_progress", completedAt: "2026-11-30T19:02:00.000Z" },
    { ...validRun, completedAt: "2026-11-30T18:00:00.000Z" },
    { ...validRun, startedAt: "not-a-date" },
    null
  ]) assert.equal(validatePlatformCiRunInput(value).ok, false);
});

test("report and CI ingestion routes require owner authentication before database access", async () => {
  let databaseCalls = 0;
  const env = { ADMIN_DB: { prepare() {
    databaseCalls += 1;
    throw new Error("unauthenticated_report_request_must_not_query_database");
  } } };
  const requests = [
    new Request("https://admin.example/v1/platform/reports/summary?from=2026-11-01T00:00:00.000Z&to=2026-11-30T00:00:00.000Z"),
    new Request("https://admin.example/v1/platform/reports/ci?from=2026-11-01T00:00:00.000Z&to=2026-11-30T00:00:00.000Z"),
    new Request("https://admin.example/v1/platform/ci-runs", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(validRun)
    })
  ];
  for (const request of requests) {
    const result = await worker.fetch(request, env);
    assert.equal(result.status, 401);
    assert.deepEqual(await result.json(), { error: "unauthorized" });
  }
  assert.equal(databaseCalls, 0);
});

test("report source excludes actor identifiers and incident fingerprints", async () => {
  const source = await (await import("node:fs/promises")).readFile(new URL("./worker.js", import.meta.url), "utf8");
  assert.match(source, /owner-identifiers-and-opaque-fingerprints-excluded/);
  assert.match(source, /substr\(commit_sha, 1, 12\) AS commit_short/);
  assert.doesNotMatch(source.slice(source.indexOf('if (request.method === "GET" && url.pathname.startsWith("/v1/platform/reports/"))'),
    source.indexOf('if (request.method === "POST" && url.pathname === "/v1/platform/alerts")')),
    /fingerprint, created_by, reported_by/);
});
