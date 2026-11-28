import test from "node:test";
import assert from "node:assert/strict";
import handler from "../api/identity-packages/[identity].js";

function responseDouble() {
  return {
    headers: {},
    statusCode: 200,
    body: undefined,
    ended: false,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
    end() { this.ended = true; return this; }
  };
}

test("identity package route serves the two downloadable public bundles", async () => {
  for (const identity of ["purpleShadow", "skyJewel"]) {
    const res = responseDouble();
    await handler({ method: "GET", query: { identity } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.identity, identity);
    assert.equal(typeof res.body.version, "string");
    assert.equal(typeof res.body.palette, "object");
    assert.equal(res.headers["cache-control"].includes("s-maxage=86400"), true);
  }
});

test("identity package route rejects unknown packages and unsupported methods", async () => {
  const missing = responseDouble();
  await handler({ method: "GET", query: { identity: "unknown" } }, missing);
  assert.equal(missing.statusCode, 404);

  const method = responseDouble();
  await handler({ method: "POST", query: { identity: "purpleShadow" } }, method);
  assert.equal(method.statusCode, 405);
});

test("identity package route handles CORS preflight without contacting the Worker", async () => {
  const res = responseDouble();
  await handler({ method: "OPTIONS", query: { identity: "purpleShadow" } }, res);
  assert.equal(res.statusCode, 204);
  assert.equal(res.ended, true);
  assert.equal(res.headers["access-control-allow-origin"], "*");
});
