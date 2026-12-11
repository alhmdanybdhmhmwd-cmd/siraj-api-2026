import test from "node:test";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { createClient } from "@libsql/client";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLibsqlDatabaseProvider } from "../src/src/runtime_adapters.js";
import { createBrainExecutionStore } from "./brain_execution_store.js";
import { planRequest, allSteps } from "./brain_execution.js";

// Isolated temp-file libSQL only; never a live database.
async function withStore(fn) {
  const dir = mkdtempSync(join(tmpdir(), "brain-exec-"));
  const client = createClient({ url: "file:" + join(dir, "t.db") });
  try {
    await client.execute("PRAGMA foreign_keys = ON");
    await client.executeMultiple(readFileSync(new URL("./migrations/0025_brain_execution_state.sql", import.meta.url), "utf8"));
    await client.execute("CREATE TABLE admin_brain_diagnoses (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, UNIQUE (id, workspace_id))");
    await client.executeMultiple(readFileSync(new URL("./migrations/0026_brain_execution_patch_proposals.sql", import.meta.url), "utf8"));
    await client.executeMultiple(readFileSync(new URL("./migrations/0027_brain_execution_patch_decisions.sql", import.meta.url), "utf8"));
    let n = 0;
    const store = createBrainExecutionStore(createLibsqlDatabaseProvider(client), { newId: () => "id" + ++n });
    await fn(store, client);
  } finally { client.close(); rmSync(dir, { recursive: true, force: true }); }
}

test("creates run with steps and updates statuses", async () => {
  await withStore(async store => {
    const plan = planRequest("اقرأ الملفات. عدّل الدالة");
    const runId = await store.createRun({ workspaceId: "w1", plan, actor: "owner" });
    const run = await store.getRun(runId, "w1");
    assert.equal(run.steps.length, allSteps(plan).length);
    assert.equal(await store.getRun(runId, "other"), null);
    await store.updateStepStatus(runId, "s1", "in_progress", { evidence: [{ tool: "npm test", ok: true }] });
    await store.updateRunStatus(runId, "completed");
    const after = await store.getRun(runId, "w1");
    assert.equal(after.steps[0].status, "in_progress");
    assert.equal(after.steps[0].evidence[0].tool, "npm test");
    assert.ok(after.completed_at);
    await assert.rejects(() => store.updateStepStatus(runId, "nope", "failed"), /unknown_step/);
    await assert.rejects(() => store.createRun({ workspaceId: "w1", plan, actor: "owner" }), /UNIQUE/);
  });
});

test("approval is bound to step hash, single-use, no replay", async () => {
  await withStore(async store => {
    const plan = planRequest("delete the old cache");
    const risky = allSteps(plan).find(s => s.requiresApproval);
    const safe = allSteps(plan).find(s => !s.requiresApproval);
    const runId = await store.createRun({ workspaceId: "w1", plan, actor: "owner" });
    await assert.rejects(() => store.requestApproval(runId, safe.id), /approval_not_required/);
    assert.equal((await store.consumeApproval(runId, risky.id)).reason, "approval_missing_or_stale");
    const approvalId = await store.requestApproval(runId, risky.id);
    await assert.rejects(() => store.requestApproval(runId, risky.id), /approval_already_requested/);
    await assert.rejects(() => store.decideApproval(approvalId, { approve: true, actor: "owner", stepText: "something else" }), /approval_text_mismatch/);
    await assert.rejects(() => store.decideApproval(approvalId, { approve: true, stepText: risky.title }), /actor_required/);
    assert.equal((await store.consumeApproval(runId, risky.id)).ok, false); // still pending
    await store.decideApproval(approvalId, { approve: true, actor: "owner", stepText: risky.title });
    await assert.rejects(() => store.decideApproval(approvalId, { approve: true, actor: "owner", stepText: risky.title }), /no_pending_approval/);
    assert.equal((await store.consumeApproval(runId, risky.id)).ok, true);
    assert.equal((await store.consumeApproval(runId, risky.id)).ok, false); // replay blocked
  });
});

test("approval cannot be reused for a different step; step text is immutable; rejection blocks", async () => {
  await withStore(async (store, client) => {
    const plan = planRequest("delete cache. delete logs");
    const risky = allSteps(plan).filter(s => s.requiresApproval);
    assert.ok(risky.length >= 2);
    const runId = await store.createRun({ workspaceId: "w1", plan, actor: "owner" });
    const a1 = await store.requestApproval(runId, risky[0].id);
    await store.requestApproval(runId, risky[1].id);
    await assert.rejects(() => store.decideApproval(a1, { approve: true, actor: "o", stepText: risky[1].title }), /mismatch/);
    await store.decideApproval(a1, { approve: true, actor: "o", stepText: risky[0].title });
    assert.equal((await store.consumeApproval(runId, risky[1].id)).ok, false);
    // DB-level: retargeting an approval to another step's hash/step, or editing step text, is refused.
    await assert.rejects(() => client.execute({ sql: "UPDATE admin_brain_execution_steps SET title = 'x' WHERE run_id = ? AND step_id = ?", args: [runId, risky[0].id] }), /brain_step_immutable/);
    await assert.rejects(() => client.execute({ sql: "INSERT INTO admin_brain_execution_approvals (id, run_id, step_id, step_hash, action_kind, risk) VALUES ('x', ?, ?, ?, 'edit', 'high')", args: [runId, risky[0].id, "0".repeat(64)] }), /brain_approval_step_mismatch/);
    const a2 = (await store.getRun(runId, "w1")).approvals.find(a => a.step_id === risky[1].id).id;
    await store.decideApproval(a2, { approve: false, actor: "o", stepText: risky[1].title });
    const run = await store.getRun(runId, "w1");
    assert.equal(run.steps.find(s => s.step_id === risky[1].id).status, "blocked");
    assert.equal((await store.consumeApproval(runId, risky[1].id)).ok, false);
  });
});

test("execution and patch proposal migrations are additive and isolated", () => {
  const sql = [
    readFileSync(new URL("./migrations/0025_brain_execution_state.sql", import.meta.url), "utf8"),
    readFileSync(new URL("./migrations/0026_brain_execution_patch_proposals.sql", import.meta.url), "utf8"),
    readFileSync(new URL("./migrations/0027_brain_execution_patch_decisions.sql", import.meta.url), "utf8")
  ].join("\n");
  assert.doesNotMatch(sql, /\b(DROP|ALTER)\s+TABLE|REFERENCES\s+(users|messages|admin_brain_(conversations|messages)|admin_workspaces)\b/i);
  assert.match(sql, /admin_brain_execution_patch_proposals_no_update/);
  assert.match(sql, /admin_brain_execution_patch_proposals_no_delete/);
  assert.match(sql, /admin_brain_execution_patch_decisions_transition_guard/);
  assert.match(sql, /admin_brain_execution_patch_decisions_no_delete/);
});

test("patch proposals are persisted immutably and scoped to their workspace", async () => {
  await withStore(async (store, client) => {
    const plan = planRequest("اقرأ الملفات. عدّل الدالة");
    const edit = allSteps(plan).find(step => step.kind === "edit");
    const runId = await store.createRun({ workspaceId: "w1", plan, actor: "owner" });
    const diagnosisId = "11111111-1111-4111-8111-111111111111";
    await client.execute({ sql: "INSERT INTO admin_brain_diagnoses (id, workspace_id) VALUES (?, ?)",
      args: [diagnosisId, "w1"] });
    const proposal = { projectKey: "BARQ Admin", sourceCommit: "a".repeat(40),
      slug: "fix-brain-route", files: [{ path: "admin/worker.js", content: "export const safe = true;" }] };
    const proposalHash = createHash("sha256").update(JSON.stringify({ diagnosisId, proposal })).digest("hex");
    const proposalId = await store.createPatchProposal({ workspaceId: "w1", runId, stepId: edit.id,
      diagnosisId, projectKey: proposal.projectKey, sourceCommit: proposal.sourceCommit,
      proposalHash, proposal, actor: "owner" });
    const saved = await store.getRun(runId, "w1");
    assert.equal(saved.patchProposals.length, 1);
    assert.equal(saved.patchProposals[0].id, proposalId);
    assert.equal(saved.patchProposals[0].proposal.files[0].content, "export const safe = true;");
    await assert.rejects(() => store.createPatchProposal({ workspaceId: "w1", runId, stepId: edit.id,
      diagnosisId, projectKey: proposal.projectKey, sourceCommit: proposal.sourceCommit,
      proposalHash: "c".repeat(64), proposal, actor: "owner" }), /brain_patch_proposal_hash_mismatch/);
    assert.equal(await store.getRun(runId, "w2"), null);
    await assert.rejects(() => client.execute({ sql: "UPDATE admin_brain_execution_patch_proposals SET proposal_hash = ? WHERE id = ?",
      args: ["c".repeat(64), proposalId] }), /brain patch proposals are immutable/);
    await assert.rejects(() => client.execute({ sql: "DELETE FROM admin_brain_execution_patch_proposals WHERE id = ?",
      args: [proposalId] }), /brain patch proposals are immutable/);
    await assert.rejects(() => store.createPatchProposal({ workspaceId: "w2", runId, stepId: edit.id,
      diagnosisId, projectKey: proposal.projectKey, sourceCommit: proposal.sourceCommit,
      proposalHash: "d".repeat(64), proposal, actor: "owner" }));
  });
});

test("patch proposal owner decision is hash-bound, workspace-scoped, and consumed once", async () => {
  await withStore(async (store, client) => {
    const plan = planRequest("اقرأ الملفات. عدّل الدالة");
    const edit = allSteps(plan).find(step => step.kind === "edit");
    const runId = await store.createRun({ workspaceId: "w1", plan, actor: "owner" });
    const diagnosisId = "22222222-2222-4222-8222-222222222222";
    await client.execute({ sql: "INSERT INTO admin_brain_diagnoses (id, workspace_id) VALUES (?, ?)",
      args: [diagnosisId, "w1"] });
    const proposal = { projectKey: "BARQ Admin", sourceCommit: "a".repeat(40),
      slug: "owner-approved-repair", files: [{ path: "admin/worker.js", content: "export const repaired = true;" }] };
    const proposalHash = createHash("sha256").update(JSON.stringify({ diagnosisId, proposal })).digest("hex");
    const proposalId = await store.createPatchProposal({ workspaceId: "w1", runId, stepId: edit.id,
      diagnosisId, projectKey: proposal.projectKey, sourceCommit: proposal.sourceCommit,
      proposalHash, proposal, actor: "owner" });
    await assert.rejects(() => store.decidePatchProposal({ proposalId, workspaceId: "w2",
      proposalHash, approve: true, actor: "owner" }), /patch_proposal_not_found/);
    await assert.rejects(() => store.decidePatchProposal({ proposalId, workspaceId: "w1",
      proposalHash: "f".repeat(64), approve: true, actor: "owner" }), /patch_proposal_hash_mismatch/);
    const decision = await store.decidePatchProposal({ proposalId, workspaceId: "w1",
      proposalHash, approve: true, actor: "owner" });
    assert.equal(decision.status, "approved");
    await assert.rejects(() => store.decidePatchProposal({ proposalId, workspaceId: "w1",
      proposalHash, approve: true, actor: "owner" }), /patch_proposal_already_decided/);
    assert.equal(await store.beginPatchApplication({ proposalId, workspaceId: "w1",
      proposalHash: "f".repeat(64) }), false);
    assert.equal(await store.beginPatchApplication({ proposalId, workspaceId: "w1", proposalHash }), true);
    assert.equal(await store.beginPatchApplication({ proposalId, workspaceId: "w1", proposalHash }), false);
    await store.finishPatchApplication({ proposalId, workspaceId: "w1", status: "applied",
      branchName: "barq-brain/repair/admin/owner-approved-repair", commitSha: "b".repeat(40),
      pullRequestNumber: 99, pullRequestUrl: "https://github.com/example/repo/pull/99" });
    const saved = await store.getPatchProposal(proposalId, "w1");
    assert.equal(saved.decision_status, "applied");
    assert.equal(saved.pull_request_number, 99);
    assert.equal(await store.getPatchProposal(proposalId, "w2"), null);
    await assert.rejects(() => client.execute({ sql: "DELETE FROM admin_brain_execution_patch_decisions WHERE proposal_id = ?",
      args: [proposalId] }), /Brain patch decisions are immutable/);
  });
});

test("getApproval is workspace-scoped", async () => {
  await withStore(async store => {
    const plan = planRequest("delete the old cache");
    const risky = allSteps(plan).find(s => s.requiresApproval);
    const runId = await store.createRun({ workspaceId: "w1", plan, actor: "owner" });
    const approvalId = await store.requestApproval(runId, risky.id);
    assert.equal((await store.getApproval(approvalId, "w1")).status, "pending");
    assert.equal(await store.getApproval(approvalId, "w2"), null);
  });
});
