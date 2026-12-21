import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGuardianMonitor, createGuardianAuditLog, redactSecrets, authorizeGuardianStatus } from "./guardian_monitor.js";
import { handleGuardianInternal } from "./guardian_http.js";
import { resolveBrainProviderPolicy, validateBrainChatInput } from "./worker.js";

test("redactSecrets masks keys and token-looking values", () => {
  const out = redactSecrets({ token: "abc", note: "Bearer abcdefghijkl and ghp_abcdefghijklmnop", url: "http://x/?token=zzz&a=1", ok: 1 });
  assert.equal(out.token, "[REDACTED]");
  assert.ok(!JSON.stringify(out).includes("abcdefghijkl"));
  assert.ok(!JSON.stringify(out).includes("zzz"));
  assert.equal(out.ok, 1);
});

test("audit log: temp by default is not durable; explicit dir is durable and append-only JSONL", async () => {
  const tmpLog = createGuardianAuditLog({});
  assert.equal(tmpLog.durableAudit, false);
  const dir = mkdtempSync(join(process.cwd(), ".audit-test-"));
  try {
    const log = createGuardianAuditLog({ BARQ_GUARDIAN_AUDIT_DIR: dir });
    assert.equal(log.durableAudit, true);
    await log.record("a", { password: "p" });
    await log.record("b", {});
    const lines = readFileSync(log.file, "utf8").trim().split("\n").map(JSON.parse);
    assert.deepEqual(lines.map(l => l.event), ["a", "b"]);
    assert.equal(lines[0].password, "[REDACTED]");
  } finally { (await import("node:fs")).rmSync(dir, { recursive: true, force: true }); }
});

function fakeTimers() {
  return { setTimer: () => ({ unref() {} }), clearTimer: () => {} };
}

test("outage against a local HTTP server alerts once, backs off, recovers once", async () => {
  let healthy = true;
  const server = http.createServer((req, res) => { res.statusCode = healthy ? 200 : 503; res.end("x"); });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}/health/ready`;
  const alerts = [], recoveries = [];
  const monitor = createGuardianMonitor({
    readyUrl: url, intervalMs: 1000, maxBackoffMs: 4000, ...fakeTimers(),
    onAlert: e => alerts.push(e), onRecovery: e => recoveries.push(e)
  });
  try {
    await monitor.runCycle();
    assert.equal(monitor.status().checks.readiness.ok, true);
    healthy = false;
    await monitor.runCycle(); await monitor.runCycle(); await monitor.runCycle();
    assert.equal(alerts.filter(a => a.check === "readiness").length, 1);
    assert.equal(monitor.nextDelay(), 4000);
    healthy = true;
    await monitor.runCycle(); await monitor.runCycle();
    assert.equal(recoveries.filter(r => r.check === "readiness").length, 1);
    assert.equal(monitor.nextDelay(), 1000);
  } finally { server.close(); }
});

test("media check uses its URL; unconfigured media is skipped, database failure alerts", async () => {
  const alerts = [];
  const m = createGuardianMonitor({ database: { healthCheck: async () => false }, ...fakeTimers(), onAlert: e => alerts.push(e.check) });
  await m.runCycle();
  assert.deepEqual(alerts, ["database"]);
  assert.equal(m.status().checks.media.ok, null);
  const m2 = createGuardianMonitor({ mediaUrl: "http://127.0.0.1:1/h", timeoutMs: 500, ...fakeTimers(), onAlert: e => alerts.push(e.check) });
  await m2.runCycle();
  assert.ok(alerts.includes("media"));
});

test("repair: gc only, capped, never concurrent, undeclared actions refused", async () => {
  let gcCalls = 0;
  const heavy = { heapUsed: 10, rss: 1 };
  const m = createGuardianMonitor({ heapThresholdBytes: 1, memoryUsage: () => heavy, gc: () => { gcCalls += 1; }, maxRepairAttempts: 2, ...fakeTimers() });
  await Promise.all([m.runCycle(), m.runCycle()]);
  assert.equal(m.status().repairs.attempts, 1);
  await m.runCycle(); await m.runCycle();
  assert.equal(gcCalls, 2);
  assert.equal(m.status().repairs.cap, 2);

  const noGc = createGuardianMonitor({ heapThresholdBytes: 1, memoryUsage: () => heavy, gc: null, ...fakeTimers() });
  await noGc.runCycle();
  assert.equal(noGc.status().repairs.attempts, 0);

  let ran = false;
  const bad = createGuardianMonitor({ heapThresholdBytes: 1, memoryUsage: () => heavy, ...fakeTimers(),
    repairActions: { free_memory: { destructive: true, reversible: true, scope: "x", run: async () => { ran = true; } } } });
  await bad.runCycle();
  assert.equal(ran, false);
  assert.equal(bad.status().repairs.refused, 1);
});

test("stop is clean and waits for the in-flight cycle", async () => {
  const m = createGuardianMonitor({ intervalMs: 10, database: { healthCheck: async () => true } });
  m.start();
  await m.stop();
  assert.equal(m.status().running, false);
});

test("status endpoints are unavailable without a token and protected with one", async () => {
  const monitor = createGuardianMonitor({ ...fakeTimers() });
  const req = (headers = {}) => new Request("http://x/internal/guardian/status", { headers });
  assert.equal(handleGuardianInternal(req(), monitor, "").status, 404);
  assert.equal(handleGuardianInternal(req(), null, "t".repeat(20)).status, 404);
  const token = "s".repeat(24);
  assert.equal(handleGuardianInternal(req(), monitor, token).status, 401);
  assert.equal(handleGuardianInternal(req({ authorization: "Bearer " + "x".repeat(24) }), monitor, token).status, 401);
  const ok = handleGuardianInternal(req({ authorization: "Bearer " + token }), monitor, token);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).durableAudit, false);
  const metrics = handleGuardianInternal(new Request("http://x/internal/guardian/metrics", { headers: { "x-guardian-token": token } }), monitor, token);
  assert.match(await metrics.text(), /barq_guardian_cycles_total/);
  assert.equal(handleGuardianInternal(new Request("http://x/other"), monitor, token), null);
  assert.equal(authorizeGuardianStatus(req(), "short"), "disabled");
});

test("provider policy: Gemini primary without VPN, Groq optional with warning, no silent fallback", () => {
  const g = resolveBrainProviderPolicy(undefined);
  assert.equal(g.provider, "gemini"); assert.equal(g.requiresVpn, false); assert.equal(g.silentFallback, false);
  const q = resolveBrainProviderPolicy("groq");
  assert.ok(q.warning.includes("Groq")); assert.equal(q.silentFallback, false);
  assert.equal(resolveBrainProviderPolicy("other"), null);
  assert.ok(validateBrainChatInput({ message: "hi", provider: "groq" }).value.providerWarning);
  assert.equal(validateBrainChatInput({ message: "hi" }).value.providerWarning, undefined);
});

test("guardian http handler: auth precedes method check, non-GET rejected, no token leak", async () => {
  const monitor = createGuardianMonitor({ ...fakeTimers() });
  const token = "k".repeat(24);
  const url = "http://x/internal/guardian/status";
  const good = { authorization: "Bearer " + token };
  for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
    assert.equal(handleGuardianInternal(new Request(url, { method }), monitor, token).status, 401, method + " unauthenticated");
    const r = handleGuardianInternal(new Request(url, { method, headers: good }), monitor, token);
    assert.equal(r.status, 405, method + " authenticated");
    assert.doesNotMatch(await r.text(), new RegExp(token));
  }
  assert.equal(handleGuardianInternal(new Request(url, { headers: { authorization: "Bearer " + token.slice(1) } }), monitor, token).status, 401);
  assert.equal(handleGuardianInternal(new Request(url, { headers: { "x-guardian-token": token } }), monitor, token).status, 200);
  const r = handleGuardianInternal(new Request(url, { headers: good }), monitor, token);
  assert.equal(r.headers.get("cache-control"), "no-store");
});
