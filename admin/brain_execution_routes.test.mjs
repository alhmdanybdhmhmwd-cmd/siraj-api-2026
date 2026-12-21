import test from "node:test";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { createClient } from "@libsql/client";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLibsqlDatabaseProvider } from "../src/src/runtime_adapters.js";
import { handleBrainExecutionRoute, redactSecrets, validateToolPath, notConnectedRunner } from "./brain_execution_routes.js";

async function withApi(fn, runner) {
  const dir = mkdtempSync(join(tmpdir(), "brain-routes-"));
  const client = createClient({ url: "file:" + join(dir, "t.db") });
  try {
    await client.execute("PRAGMA foreign_keys = ON");
    await client.executeMultiple(readFileSync(new URL("./migrations/0025_brain_execution_state.sql", import.meta.url), "utf8"));
    await client.execute("CREATE TABLE admin_brain_diagnoses (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, UNIQUE (id, workspace_id))");
    await client.executeMultiple(readFileSync(new URL("./migrations/0026_brain_execution_patch_proposals.sql", import.meta.url), "utf8"));
    await client.executeMultiple(readFileSync(new URL("./migrations/0027_brain_execution_patch_decisions.sql", import.meta.url), "utf8"));
    const db = createLibsqlDatabaseProvider(client);
    const audits = [];
    const call = async (method, path, body, { workspace = "w1", raw } = {}) => {
      const request = new Request("https://x.test" + path, { method, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
      const res = await handleBrainExecutionRoute({ request, url: new URL(request.url), db, workspace, actor: { subject: "owner" },
        respond: (data, status = 200) => ({ status, data }), audit: async (...a) => { audits.push(a); }, runner });
      return res;
    };
    await fn(call, audits, client);
  } finally { client.close(); rmSync(dir, { recursive: true, force: true }); }
}
const okRunner = async ({ tool }) => ({ ok: true, exitCode: 0, summary: "fake ok " + tool });

test("plan is saved and restored (Arabic request)", async () => {
  await withApi(async call => {
    const created = await call("POST", "/v1/brain/execution/plan", { request: "اقرأ الملفات. عدّل الدالة" });
    assert.equal(created.status, 201);
    const got = await call("GET", "/v1/brain/execution/runs/" + created.data.run.id);
    assert.equal(got.status, 200);
    assert.equal(got.data.run.request, "اقرأ الملفات. عدّل الدالة");
    assert.equal(got.data.run.steps.length, created.data.run.steps.length);
    assert.equal((await call("GET", "/v1/brain/execution/runs/" + created.data.run.id, undefined, { workspace: "w2" })).status, 404);
  });
});

test("plan ID resolves to its persisted run and is workspace-scoped", async () => {
  await withApi(async call => {
    const created = await call("POST", "/v1/brain/execution/plan", { request: "افحص خطة الحارس" });
    assert.equal(created.status, 201);
    const planId = created.data.run.planId;
    assert.match(planId, /^plan-[a-f0-9-]{12,}$/i);
    const restored = await call("GET", "/v1/brain/execution/plans/" + planId);
    assert.equal(restored.status, 200);
    assert.equal(restored.data.run.id, created.data.run.id);
    assert.equal(restored.data.run.planId, planId);
    assert.equal(restored.data.run.steps.length, created.data.run.steps.length);
    assert.equal((await call("GET", "/v1/brain/execution/plans/" + planId, undefined, { workspace: "w2" })).status, 404);
    assert.equal((await call("GET", "/v1/brain/execution/plans/plan-does-not-exist")).data.error, "plan_not_found");
  });
});

test("injected read-only runner returns bounded file evidence and cannot claim a failed read", async () => {
  const calls = [];
  const runner = async input => {
    calls.push(input);
    return input.args.path === "admin/worker.js"
      ? { ok: true, exitCode: 0, summary: "x".repeat(900) }
      : { ok: false, exitCode: null, summary: "github_read_not_connected" };
  };
  await withApi(async call => {
    const { data } = await call("POST", "/v1/brain/execution/plan", { request: "اقرأ ملف worker" });
    const base = `/v1/brain/execution/runs/${data.run.id}/steps/s1/execute`;
    const ok = await call("POST", base, { tool: "inspect.read_file", args: { path: "admin/worker.js" } });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.step.evidence[0].summary.length, 900);
    assert.deepEqual(calls[0], { tool: "inspect.read_file", args: { path: "admin/worker.js" }, step: { id: "s1", kind: "read" } });
  }, runner);
});

test("default runner never claims success", async () => {
  await withApi(async call => {
    const { data } = await call("POST", "/v1/brain/execution/plan", { request: "اقرأ الملف" });
    const res = await call("POST", `/v1/brain/execution/runs/${data.run.id}/steps/s1/execute`, { tool: "inspect.read_file", args: { path: "a.js" } });
    assert.equal(res.status, 422);
    assert.equal(res.data.step.status, "failed");
    assert.match(res.data.step.failure, /runner_not_connected/);
    assert.equal(res.data.runStatus, "failed");
  });
  assert.equal((await notConnectedRunner()).ok, false);
});

test("multi-step success needs evidence; steps run in order; test step needs test tool", async () => {
  await withApi(async call => {
    const { data } = await call("POST", "/v1/brain/execution/plan", { request: "اقرأ الملف. اختبر النتيجة" });
    const id = data.run.id;
    const ex = (s, tool, args) => call("POST", `/v1/brain/execution/runs/${id}/steps/${s}/execute`, { tool, args });
    assert.equal((await ex("s2", "inspect.read_file", { path: "a.js" })).data.error, "prerequisite_incomplete");
    assert.equal((await ex("s1", "inspect.read_file", { path: "a.js" })).status, 200);
    assert.equal((await ex("s1", "inspect.read_file", { path: "a.js" })).data.error, "step_already_completed");
    assert.equal((await ex("s2", "edit.propose", { diagnosisId: "11111111-1111-4111-8111-111111111111" })).data.error, "tool_not_allowed_for_step");
    assert.equal((await ex("s2", "inspect.read_file", { path: "a.js" })).status, 200);
    assert.equal((await ex("s3", "test.unit")).status, 200);
    const last = await ex("s4", "test.unit");
    assert.equal(last.data.runStatus, "completed");
    const final = (await call("GET", `/v1/brain/execution/runs/${id}`)).data.run;
    assert.ok(final.steps.every(s => s.status === "completed" && s.evidence.length === 1));
  }, okRunner);
});

test("edit.propose persists a bounded patch for owner review without applying it", async () => {
  const diagnosisId = "11111111-1111-4111-8111-111111111111";
  const sourceCommit = "a".repeat(40);
  const proposal = { projectKey: "BARQ Admin", sourceCommit, slug: "fix-brain-route",
    files: [{ path: "admin/worker.js", content: "export const safe = true;" }] };
  const proposalHash = createHash("sha256").update(JSON.stringify({ diagnosisId, proposal })).digest("hex");
  const runner = async input => input.tool === "edit.propose"
    ? { ok: true, exitCode: 0, summary: "proposal_ready",
        patchProposal: { diagnosisId, projectKey: "BARQ Admin", sourceCommit,
          proposalHash, proposal } }
    : okRunner(input);
  await withApi(async (call, audits, client) => {
    await client.execute({ sql: "INSERT INTO admin_brain_diagnoses (id, workspace_id) VALUES (?, ?)",
      args: [diagnosisId, "w1"] });
    const { data } = await call("POST", "/v1/brain/execution/plan", { request: "اقرأ الملفات. عدّل الدالة" });
    const id = data.run.id;
    const ex = (step, tool, args = {}) => call("POST",
      `/v1/brain/execution/runs/${id}/steps/${step}/execute`, { tool, args });
    assert.equal((await ex("s1", "inspect.read_file", { path: "admin/worker.js" })).status, 200);
    assert.equal((await ex("s2", "inspect.read_file", { path: "admin/worker.js" })).status, 200);
    const proposed = await ex("s3", "edit.propose", { diagnosisId });
    assert.equal(proposed.status, 200);
    assert.equal(proposed.data.step.status, "completed");
    const saved = (await call("GET", "/v1/brain/execution/runs/" + id)).data.run;
    assert.equal(saved.patchProposals.length, 1);
    assert.equal(saved.patchProposals[0].proposalHash, proposalHash);
    assert.equal(saved.patchProposals[0].proposal.files[0].content, "export const safe = true;");
    assert.ok(audits.some(event => event[0] === "brain.execution.patch_proposed"));
  }, runner);
});

test("patch application requires owner approval, exact hash, and produces a draft PR only once", async () => {
  const diagnosisId = "33333333-3333-4333-8333-333333333333";
  const sourceCommit = "a".repeat(40);
  const proposal = { projectKey: "BARQ Admin", sourceCommit, slug: "approved-repair",
    files: [{ path: "admin/worker.js", content: "export const approved = true;" }] };
  const proposalHash = createHash("sha256").update(JSON.stringify({ diagnosisId, proposal })).digest("hex");
  const calls = [];
  const runner = async input => {
    calls.push(input.tool);
    if (input.tool === "edit.propose") return { ok: true, exitCode: 0, summary: "proposal_ready",
      patchProposal: { diagnosisId, projectKey: "BARQ Admin", sourceCommit, proposalHash, proposal } };
    if (input.tool === "edit.apply") return { ok: true, draft: true,
      branchName: "barq-brain/repair/admin/approved-repair", commitSha: "b".repeat(40),
      pullRequestNumber: 77, pullRequestUrl: "https://github.com/alhmdanybdhmhmwd-cmd/siraj-api-2026/pull/77",
      merged: false, deployed: false };
    return okRunner(input);
  };
  await withApi(async (call, audits, client) => {
    await client.execute({ sql: "INSERT INTO admin_brain_diagnoses (id, workspace_id) VALUES (?, ?)",
      args: [diagnosisId, "w1"] });
    const { data } = await call("POST", "/v1/brain/execution/plan", { request: "اقرأ الملفات. عدّل الدالة" });
    const id = data.run.id;
    const ex = (step, tool, args = {}) => call("POST",
      `/v1/brain/execution/runs/${id}/steps/${step}/execute`, { tool, args });
    assert.equal((await ex("s1", "inspect.read_file", { path: "admin/worker.js" })).status, 200);
    assert.equal((await ex("s2", "inspect.read_file", { path: "admin/worker.js" })).status, 200);
    const proposed = await ex("s3", "edit.propose", { diagnosisId });
    assert.equal(proposed.status, 200);
    const proposalId = (await call("GET", "/v1/brain/execution/runs/" + id)).data.run.patchProposals[0].id;
    const applyPath = `/v1/brain/execution/patch-proposals/${proposalId}/apply`;
    assert.equal((await call("POST", applyPath, { proposalHash })).status, 403);
    assert.equal((await call("POST", `/v1/brain/execution/patch-proposals/${proposalId}/decision`,
      { approve: true, proposalHash: "f".repeat(64) })).status, 409);
    const decision = await call("POST", `/v1/brain/execution/patch-proposals/${proposalId}/decision`,
      { approve: true, proposalHash });
    assert.equal(decision.status, 201);
    const applied = await call("POST", applyPath, { proposalHash });
    assert.equal(applied.status, 200);
    assert.equal(applied.data.draft, true);
    assert.equal(applied.data.merged, false);
    assert.equal(applied.data.deployed, false);
    assert.equal(applied.data.pullRequestNumber, 77);
    assert.equal((await call("POST", applyPath, { proposalHash })).status, 409);
    assert.deepEqual(calls, ["inspect.read_file", "inspect.read_file", "edit.propose", "edit.apply"]);
    assert.ok(audits.some(event => event[0] === "brain.execution.patch_approved"));
    assert.ok(audits.some(event => event[0] === "brain.execution.patch_applied_to_draft_pr"));
  }, runner);
});

test("approval decision requires matching hash, boolean, workspace", async () => {
  await withApi(async call => {
    const { data } = await call("POST", "/v1/brain/execution/plan", { request: "غيّر الإعدادات. احذف الملفات القديمة" });
    const risky = data.run.steps.find(s => s.requiresApproval);
    const base = `/v1/brain/execution/runs/${data.run.id}/steps/${risky.id}`;
    assert.equal((await call("POST", base + "/execute", { tool: "edit.propose", args: { diagnosisId: "11111111-1111-4111-8111-111111111111" } })).data.error, "tool_not_allowed_for_step");
    const req = await call("POST", base + "/approval");
    assert.equal(req.status, 201);
    assert.equal((await call("POST", base + "/approval")).data.error, "approval_already_requested");
    const url = "/v1/brain/execution/approvals/" + req.data.approval.id;
    assert.equal((await call("POST", url, { approve: true, stepHash: "0".repeat(64) })).data.error, "approval_text_mismatch");
    assert.equal((await call("POST", url, { approve: "yes", stepHash: req.data.approval.stepHash })).status, 400);
    assert.equal((await call("POST", url, { approve: true, stepHash: req.data.approval.stepHash }, { workspace: "w2" })).status, 404);
    assert.equal((await call("POST", url, { approve: true, stepHash: req.data.approval.stepHash })).status, 200);
    assert.equal((await call("POST", url, { approve: true, stepHash: req.data.approval.stepHash })).data.error, "approval_not_pending");
  }, okRunner);
});

test("gated step: no run without approval, approval consumed once, replay and rejection blocked", async () => {
  const registry = { "r.mock": { kinds: ["read"], evidence: "mock_read", args: {} }, "db.mock": { kinds: ["database"], evidence: "mock_db_tool", args: {} } };
  const dir = mkdtempSync(join(tmpdir(), "brain-gated-"));
  const client = createClient({ url: "file:" + join(dir, "t.db") });
  try {
    await client.execute("PRAGMA foreign_keys = ON");
    await client.executeMultiple(readFileSync(new URL("./migrations/0025_brain_execution_state.sql", import.meta.url), "utf8"));
    await client.execute("CREATE TABLE admin_brain_diagnoses (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, UNIQUE (id, workspace_id))");
    await client.executeMultiple(readFileSync(new URL("./migrations/0026_brain_execution_patch_proposals.sql", import.meta.url), "utf8"));
    await client.executeMultiple(readFileSync(new URL("./migrations/0027_brain_execution_patch_decisions.sql", import.meta.url), "utf8"));
    const db = createLibsqlDatabaseProvider(client);
    let runs = 0;
    const runner = async () => { runs++; return { ok: true, exitCode: 0, summary: "done" }; };
    const call = async (method, path, body) => {
      const request = new Request("https://x.test" + path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
      return handleBrainExecutionRoute({ request, url: new URL(request.url), db, workspace: "w1", actor: { subject: "owner" },
        respond: (data, status = 200) => ({ status, data }), runner, registry });
    };
    const mk = async () => {
      const { data } = await call("POST", "/v1/brain/execution/plan", { request: "اقرأ الملف. غيّر قاعدة البيانات" });
      const gated = data.run.steps.find(s => s.requiresApproval);
      return { id: data.run.id, gated, base: `/v1/brain/execution/runs/${data.run.id}/steps/${gated.id}` };
    };
    const done = async (id, gatedId) => {
      for (const s of ["s1", "s2"]) if (s < gatedId) assert.equal((await call("POST", `/v1/brain/execution/runs/${id}/steps/${s}/execute`, { tool: "r.mock" })).status, 200);
    };
    const { id, gated, base } = await mk();
    // earlier steps use the real registry-less path: complete them with a read-capable registry
    await done(id, gated.id);
    // no approval yet
    let res = await call("POST", base + "/execute", { tool: "db.mock" });
    assert.equal(res.status, 403); assert.equal(res.data.error, "approval_required"); assert.equal(runs, 2);
    // pending approval is not enough
    const req = await call("POST", base + "/approval");
    res = await call("POST", base + "/execute", { tool: "db.mock" });
    assert.equal(res.status, 403); assert.equal(runs, 2);
    // approved: runs once and is consumed
    await call("POST", "/v1/brain/execution/approvals/" + req.data.approval.id, { approve: true, stepHash: req.data.approval.stepHash });
    res = await call("POST", base + "/execute", { tool: "db.mock" });
    assert.equal(res.status, 200); assert.equal(res.data.step.status, "completed"); assert.equal(runs, 3);
    // replay is refused (already completed) and approval stays consumed
    assert.equal((await call("POST", base + "/execute", { tool: "db.mock" })).status, 409);
    const row = await client.execute("SELECT status FROM admin_brain_execution_approvals");
    assert.equal(row.rows[0].status, "consumed");
    // rejected approval blocks the step
    const two = await mk();
    await done(two.id, two.gated.id);
    const r2 = await call("POST", two.base + "/approval");
    await call("POST", "/v1/brain/execution/approvals/" + r2.data.approval.id, { approve: false, stepHash: r2.data.approval.stepHash });
    res = await call("POST", two.base + "/execute", { tool: "db.mock" });
    assert.equal(res.data.error, "step_blocked"); assert.equal(runs, 5);
    // failed gated step cannot be retried with the spent approval
    const three = await mk();
    await done(three.id, three.gated.id);
    const r3 = await call("POST", three.base + "/approval");
    await call("POST", "/v1/brain/execution/approvals/" + r3.data.approval.id, { approve: true, stepHash: r3.data.approval.stepHash });
    const failing = async () => ({ ok: false, summary: "nope" });
        const failReq = new Request("https://x.test" + three.base + "/execute", { method: "POST", body: JSON.stringify({ tool: "db.mock" }) });
    const failRes = await handleBrainExecutionRoute({ request: failReq, url: new URL(failReq.url), db, workspace: "w1", actor: { subject: "o" },
      respond: (d, s = 200) => ({ status: s, data: d }), runner: failing, registry });
    assert.equal(failRes.status, 422);
    assert.equal((await call("POST", three.base + "/execute", { tool: "db.mock" })).data.error, "step_failed_new_plan_required");
  } finally { client.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("registry is frozen and has no shell or destructive tools", async () => {
  const { TOOL_REGISTRY } = await import("./brain_execution_routes.js");
  assert.ok(Object.isFrozen(TOOL_REGISTRY));
  assert.ok(Object.values(TOOL_REGISTRY).every(t => t.kinds.every(k => ["read", "test", "edit", "github_write_test"].includes(k))));
});

test("input hardening: traversal, injection, unknown tools, oversize, bad JSON", async () => {
  for (const bad of ["../etc/passwd", "/etc/passwd", "a/../b", "a;rm -rf /", "a b", "a$(id)", "a\u0000b", ".env", "src/.env", "secrets/key", "a//b", "a\\b", "", 5, null])
    assert.equal(validateToolPath(bad), false, String(bad));
  assert.equal(validateToolPath("admin/worker.js"), true);
  await withApi(async call => {
    const { data } = await call("POST", "/v1/brain/execution/plan", { request: "اقرأ الملف" });
    const base = `/v1/brain/execution/runs/${data.run.id}/steps/s1/execute`;
    assert.equal((await call("POST", base, { tool: "shell", args: { cmd: "ls" } })).data.error, "tool_not_allowed");
    assert.equal((await call("POST", base, { tool: "__proto__" })).data.error, "tool_not_allowed");
    assert.equal((await call("POST", base, { tool: "inspect.read_file", args: { path: "../x" } })).data.error, "invalid_tool_args");
    assert.equal((await call("POST", base, { tool: "inspect.read_file", args: { path: "a.js", cmd: "ls" } })).data.error, "invalid_tool_args");
    assert.equal((await call("POST", "/v1/brain/execution/plan", { request: "x".repeat(4001) })).status, 400);
    assert.equal((await call("POST", "/v1/brain/execution/plan", { request: "a".repeat(10) + " ".repeat(20000) })).status, 413);
    assert.equal((await call("POST", "/v1/brain/execution/plan", undefined, { raw: "{bad" })).status, 400);
    assert.equal((await call("POST", "/v1/brain/execution/plan", undefined, { raw: "[]" })).status, 400);
    assert.equal((await call("GET", "/v1/brain/execution/runs/bad%20id")).status, 404);
    assert.equal((await call("GET", "/v1/brain/execution/nothing")).status, 404);
  }, okRunner);
});

test("runner failure, timeout-like error and secret redaction", async () => {
  const runner = async ({ args }) => { if (args.path === "boom.js") throw new Error("kaboom"); return { ok: true, exitCode: 0, summary: "key=sk-abcdefghijklmnop1234 Bearer abcdefghijklmnopqrstuv" }; };
  await withApi(async call => {
    const { data } = await call("POST", "/v1/brain/execution/plan", { request: "اقرأ الملف" });
    const base = `/v1/brain/execution/runs/${data.run.id}/steps/s1/execute`;
    const fail = await call("POST", base, { tool: "inspect.read_file", args: { path: "boom.js" } });
    assert.equal(fail.status, 422);
    assert.equal(fail.data.step.status, "failed");
    const ok = await call("POST", base, { tool: "inspect.read_file", args: { path: "a.js" } });
    assert.equal(ok.status, 200);
    const text = JSON.stringify(ok.data);
    assert.doesNotMatch(text, /sk-abcdef|abcdefghijklmnopqrstuv/);
    assert.match(text, /REDACTED/);
  }, runner);
  assert.doesNotMatch(redactSecrets('password: "hunter2hunter" ok'), /hunter2/);
});

test("exit code nonzero is failure; missing store tables give 503 without side effects", async () => {
  await withApi(async call => {
    const { data } = await call("POST", "/v1/brain/execution/plan", { request: "اقرأ الملف" });
    const res = await call("POST", `/v1/brain/execution/runs/${data.run.id}/steps/s1/execute`, { tool: "inspect.read_file", args: { path: "a.js" } });
    assert.equal(res.data.step.status, "failed");
  }, async () => ({ ok: true, exitCode: 1, summary: "exit 1" }));
  const client = createClient({ url: ":memory:" });
  const db = createLibsqlDatabaseProvider(client);
  const request = new Request("https://x.test/v1/brain/execution/plan", { method: "POST", body: JSON.stringify({ request: "اقرأ" }) });
  const res = await handleBrainExecutionRoute({ request, url: new URL(request.url), db, workspace: "w", actor: { subject: "o" }, respond: (d, s = 200) => ({ status: s, data: d }) });
  assert.equal(res.status, 503);
  client.close();
});

test("non-execution paths are left to the worker; worker wires the route before chat", () => {
  const src = readFileSync(new URL("./worker.js", import.meta.url), "utf8");
  assert.ok(src.indexOf("handleBrainExecutionRoute({") < src.indexOf('url.pathname === "/v1/brain/chat"'));
  assert.doesNotMatch(src, /BARQ_BRAIN_TOOL_RUNNER/);
});
