import test from "node:test";
import assert from "node:assert/strict";
import { probeRailwayReadiness } from "./railway_ops.js";

const env = { RAILWAY_PUBLIC_DOMAIN: "barq-api-preview.up.railway.app" };

test("Railway readiness probe is unknown when no public domain is configured", async () => {
  const result = await probeRailwayReadiness({});
  assert.deepEqual(result, {
    source: "barq_api", status: "unknown", confidence: "none",
    reasonCode: "railway_public_domain_missing"
  });
});

test("Railway readiness probe rejects non-Railway hosts without making a request", async () => {
  let calls = 0;
  const result = await probeRailwayReadiness(
    { RAILWAY_PUBLIC_DOMAIN: "127.0.0.1" },
    async () => { calls++; throw new Error("must_not_fetch"); }
  );
  assert.equal(result.status, "unknown");
  assert.equal(result.reasonCode, "railway_public_domain_not_allowed");
  assert.equal(calls, 0);
});

test("Railway readiness probe reports healthy only for HTTP 200", async () => {
  let requestedUrl = "";
  const result = await probeRailwayReadiness(env, async (url, options) => {
    requestedUrl = url;
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "error");
    return new Response(JSON.stringify({ status: "ready" }), { status: 200 });
  });
  assert.equal(requestedUrl, "https://barq-api-preview.up.railway.app/health/ready");
  assert.deepEqual(result, {
    source: "barq_api", status: "healthy", confidence: "high",
    reasonCode: "railway_readiness_http_200"
  });
});

test("Railway readiness probe marks server errors down and client errors degraded", async () => {
  const down = await probeRailwayReadiness(env, async () => new Response("", { status: 503 }));
  const degraded = await probeRailwayReadiness(env, async () => new Response("", { status: 401 }));
  assert.equal(down.status, "down");
  assert.equal(down.reasonCode, "railway_readiness_http_503");
  assert.equal(degraded.status, "degraded");
  assert.equal(degraded.reasonCode, "railway_readiness_http_401");
});

test("Railway readiness probe returns a bounded network failure code", async () => {
  const result = await probeRailwayReadiness(env, async () => {
    const error = new Error("private network detail must not be returned");
    error.name = "TypeError";
    throw error;
  });
  assert.deepEqual(result, {
    source: "barq_api", status: "down", confidence: "medium",
    reasonCode: "railway_readiness_unreachable"
  });
});
