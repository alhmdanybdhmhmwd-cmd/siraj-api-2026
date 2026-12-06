import test from "node:test";
import assert from "node:assert/strict";
import { probeBarqApiReadiness } from "./cloudflare_ops.js";

test("BARQ API probe refuses Railway domains", async () => {
  const result = await probeBarqApiReadiness({
    BARQ_API_HEALTH_URL: "https://barq-api-preview.up.railway.app/health/ready"
  }, async () => new Response("", { status: 200 }));
  assert.equal(result.status, "unknown");
  assert.equal(result.reasonCode, "barq_api_health_url_not_allowed");
});

test("BARQ API probe reports healthy Cloudflare HTTPS endpoint", async () => {
  const result = await probeBarqApiReadiness({
    BARQ_API_HEALTH_URL: "https://siraj-api.example.workers.dev/health/ready"
  }, async () => new Response("", { status: 200 }));
  assert.equal(result.status, "healthy");
  assert.equal(result.confidence, "high");
});

test("BARQ API probe does not follow redirects", async () => {
  let options;
  await probeBarqApiReadiness({
    BARQ_API_HEALTH_URL: "https://api.example.com/health/ready"
  }, async (_url, init) => { options = init; return new Response("", { status: 200 }); });
  assert.equal(options.redirect, "error");
});
