// Server-side BARQ Brain execution routes: persisted plans, per-step approvals
// and a fixed allowlist tool runner. No shell, no free commands, no general file
// access. The default runner is NOT connected to real tools: it always reports
// failure, so nothing can be declared successful without a runner that
// returns evidence. Tests (and a future real registry) inject a runner.
import { planRequest, hashStepText, TEST_TOOL } from "./brain_execution.js";
import { createBrainExecutionStore } from "./brain_execution_store.js";

export const MAX_EXEC_BODY_BYTES = 16 * 1024;
export const MAX_REQUEST_CHARS = 4000;
export const RUNNER_TIMEOUT_MS = 10_000;
export const PATCH_RUNNER_TIMEOUT_MS = 90_000;
export const WRITE_TEST_RUNNER_TIMEOUT_MS = 90_000;
const ID = /^[A-Za-z0-9-]{1,64}$/;
const STEP = /^s\d{1,3}$/;
const encoder = new TextEncoder();

// Allowlist: tool id -> step kinds it may serve, arg schema and evidence name.
export const TOOL_REGISTRY = Object.freeze({
  "inspect.list_files": { kinds: ["read"], evidence: "list_files", args: { path: "path" } },
  "inspect.read_file": { kinds: ["read"], evidence: "read_file", args: { path: "path" } },
  "github.inspect_write_test": { kinds: ["read"], evidence: "GitHub write test preflight", args: {} },
  "test.unit": { kinds: ["test"], evidence: "GitHub Actions tests", args: {} },
  "github.write_test": { kinds: ["github_write_test"], evidence: "GitHub write-permission test", args: {} },
  "github.verify_write_test": { kinds: ["test"], evidence: "GitHub write test verification", args: {} },
  "edit.propose": { kinds: ["edit"], evidence: "edit_proposal", args: { diagnosisId: "id" } }
});

const PATH_OK = /^[A-Za-z0-9_][A-Za-z0-9_./-]{0,199}$/;
export function validateToolPath(value) {
  if (typeof value !== "string" || !PATH_OK.test(value)) return false;
  if (value.includes("..") || value.includes("//") || value.startsWith("/") || value.endsWith("/")) return false;
  return !value.split("/").some(part => part.startsWith(".")) &&
    !/(^|\/)(\.env|secrets?|id_rsa)([./]|$)/i.test(value);
}

const SECRET_PATTERNS = [
  /\b(sk|gsk|ghp|gho|ghu|ghs|xox[a-z])[-_][A-Za-z0-9_-]{10,}/g,
  /AIza[0-9A-Za-z_-]{20,}/g,
  /Bearer\s+[A-Za-z0-9._~+/=-]{10,}/gi,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g,
  /((?:secret|token|password|passwd|api[_-]?key|authorization)["']?\s*[:=]\s*)["']?[^\s"',;]{4,}/gi
];
export function redactSecrets(text) {
  let out = String(text ?? "");
  for (const re of SECRET_PATTERNS) out = out.replace(re, (m, p1) => (typeof p1 === "string" && p1 ? p1 : "") + "[REDACTED]");
  return out;
}

export async function notConnectedRunner() {
  return { ok: false, summary: "runner_not_connected: لا يوجد مشغّل أدوات حقيقي مربوط بعد", exitCode: null };
}

async function readBody(request) {
  if (Number(request.headers.get("Content-Length") || 0) > MAX_EXEC_BODY_BYTES) return { error: "payload_too_large", status: 413 };
  let text;
  try { text = await request.text(); } catch { return { error: "invalid_body", status: 400 }; }
  if (encoder.encode(text).length > MAX_EXEC_BODY_BYTES) return { error: "payload_too_large", status: 413 };
  try {
    const value = JSON.parse(text || "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return { error: "invalid_body", status: 400 };
    return { value };
  } catch { return { error: "invalid_body", status: 400 }; }
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("runner_timeout")), ms); })])
    .finally(() => clearTimeout(timer));
}

const publicStep = s => ({ id: s.step_id, phase: s.phase, title: s.title, kind: s.kind, risk: s.risk,
  requiresApproval: !!s.requires_approval, status: s.status, failure: s.failure,
  evidence: (s.evidence || []).map(e => ({ ...e, summary: redactSecrets(e.summary) })) });
const publicRun = r => ({ id: r.id, planId: r.plan_id, request: r.request_text, status: r.status,
  createdAt: r.created_at, updatedAt: r.updated_at, completedAt: r.completed_at,
  steps: r.steps.map(publicStep),
  approvals: r.approvals.map(a => ({ id: a.id, stepId: a.step_id, stepHash: a.step_hash, status: a.status, risk: a.risk })),
  patchProposals: (r.patchProposals || []).map(p => ({ id: p.id, stepId: p.step_id,
    diagnosisId: p.diagnosis_id, projectKey: p.project_key, sourceCommit: p.source_commit,
    proposalHash: p.proposal_hash, createdAt: p.created_at, proposal: p.proposal,
    decisionStatus: p.decision_status || "pending", decidedBy: p.decided_by || null,
    decidedAt: p.decided_at || null, branchName: p.branch_name || null, commitSha: p.commit_sha || null,
    pullRequestNumber: p.pull_request_number || null, pullRequestUrl: p.pull_request_url || null,
    failureCode: p.failure_code || null })) });

// Returns a Response-like result via `respond(data, status)`, or null when the
// path is not an execution route (caller continues normal routing).
export async function handleBrainExecutionRoute({ request, url, db, workspace, actor, respond, audit = async () => {}, runner = notConnectedRunner, storeOptions, registry = TOOL_REGISTRY }) {
  const path = url.pathname;
  if (!path.startsWith("/v1/brain/execution/")) return null;
  const parts = path.slice("/v1/brain/execution/".length).split("/");
  const method = request.method;
  let store;
  try { store = createBrainExecutionStore(db, storeOptions); } catch { return respond({ error: "execution_store_unavailable" }, 503); }
  const guard = async fn => {
    try { return await fn(); } catch (error) {
      const msg = String(error?.message || "");
      if (/no such table/i.test(msg)) return respond({ error: "execution_store_unavailable", message: "جداول التنفيذ غير مطبّقة بعد؛ لم يتم تنفيذ شيء." }, 503);
      if (msg === "patch_proposal_not_found") return respond({ error: msg }, 404);
      if (/patch_proposal_(?:hash_mismatch|already_decided)|patch_application_not_claimed/.test(msg)) return respond({ error: msg }, 409);
      if (/UNIQUE/i.test(msg)) return respond({ error: "duplicate_plan" }, 409);
      console.error("brain execution route error", { name: error?.name });
      return respond({ error: "execution_failed" }, 500);
    }
  };

  // POST /plan
  if (method === "POST" && parts.length === 1 && parts[0] === "plan") {
    const body = await readBody(request);
    if (body.error) return respond({ error: body.error }, body.status);
    const text = typeof body.value.request === "string" ? body.value.request.trim() : "";
    if (!text || text.length > MAX_REQUEST_CHARS) return respond({ error: "invalid_request" }, 400);
    return guard(async () => {
      const plan = planRequest(text, { id: "plan-" + crypto.randomUUID().slice(0, 12) });
      const runId = await store.createRun({ workspaceId: workspace, plan, actor: actor.subject });
      await audit("brain.execution.planned", "execution_run", runId, { steps: plan.phases.flatMap(p => p.steps).length });
      return respond({ run: publicRun(await store.getRun(runId, workspace)) }, 201);
    });
  }

  // Owner decision is bound to the immutable proposal hash and workspace.
  // Applying is a separate request and consumes that approval exactly once.
  if (parts[0] === "patch-proposals" && ID.test(parts[1] || "") && parts.length === 3 && method === "POST") {
    const body = await readBody(request);
    if (body.error) return respond({ error: body.error }, body.status);
    if (typeof body.value.proposalHash !== "string" || !/^[a-f0-9]{64}$/.test(body.value.proposalHash)) {
      return respond({ error: "invalid_patch_proposal_hash" }, 400);
    }
    if (parts[2] === "decision") {
      if (typeof body.value.approve !== "boolean") return respond({ error: "invalid_patch_decision" }, 400);
      return guard(async () => {
        const decision = await store.decidePatchProposal({
          proposalId: parts[1], workspaceId: workspace, proposalHash: body.value.proposalHash,
          approve: body.value.approve, actor: actor.subject
        });
        await audit("brain.execution.patch_" + decision.status, "brain_patch_proposal", parts[1],
          { proposalHash: body.value.proposalHash });
        return respond({ decision }, 201);
      });
    }
    if (parts[2] === "apply") {
      return guard(async () => {
        const proposal = await store.getPatchProposal(parts[1], workspace);
        if (!proposal) return respond({ error: "patch_proposal_not_found" }, 404);
        if (proposal.proposal_hash !== body.value.proposalHash) return respond({ error: "patch_proposal_hash_mismatch" }, 409);
        if (proposal.decision_status !== "approved") {
          const consumed = ["applying", "applied", "failed"].includes(proposal.decision_status);
          return respond({ error: consumed ? "patch_proposal_already_consumed" : "patch_proposal_approval_required" },
            consumed ? 409 : 403);
        }
        const claimed = await store.beginPatchApplication({
          proposalId: parts[1], workspaceId: workspace, proposalHash: body.value.proposalHash
        });
        if (!claimed) return respond({ error: "patch_proposal_already_consumed" }, 409);
        let result;
        try {
          result = await withTimeout(Promise.resolve(runner({
            tool: "edit.apply", args: { proposalId: parts[1], proposal: proposal.proposal },
            step: { id: proposal.step_id, kind: "edit" }
          })), PATCH_RUNNER_TIMEOUT_MS);
        } catch (error) {
          result = { ok: false, reasonCode: error?.message === "runner_timeout" ? "patch_apply_timeout" : "patch_apply_runner_error" };
        }
        const applied = result?.ok === true && result?.draft === true &&
          result.merged === false && result.deployed === false &&
          typeof result.branchName === "string" &&
          /^barq-brain\/repair\/(?:barq|admin)\/[a-z0-9]+(?:-[a-z0-9]+){0,5}$/.test(result.branchName) &&
          /^[a-f0-9]{40}$/i.test(result.commitSha || "") &&
          Number.isSafeInteger(result.pullRequestNumber) && result.pullRequestNumber > 0 &&
          typeof result.pullRequestUrl === "string" &&
          result.pullRequestUrl.startsWith("https://github.com/alhmdanybdhmhmwd-cmd/siraj-api-2026/pull/");
        await store.finishPatchApplication({
          proposalId: parts[1], workspaceId: workspace, status: applied ? "applied" : "failed",
          branchName: typeof result?.branchName === "string" ? result.branchName : null,
          commitSha: /^[a-f0-9]{40}$/i.test(result?.commitSha || "") ? result.commitSha : null,
          pullRequestNumber: Number.isSafeInteger(result?.pullRequestNumber) ? result.pullRequestNumber : null,
          pullRequestUrl: typeof result?.pullRequestUrl === "string" ? result.pullRequestUrl : null,
          failureCode: applied ? null : String(result?.reasonCode || "patch_apply_failed").slice(0, 100)
        });
        await audit(applied ? "brain.execution.patch_applied_to_draft_pr" : "brain.execution.patch_apply_failed",
          "brain_patch_proposal", parts[1], { branchName: result?.branchName || null,
            pullRequestNumber: result?.pullRequestNumber || null, failureCode: applied ? null : result?.reasonCode || "patch_apply_failed" });
        return applied
          ? respond({ applied: true, draft: true, branchName: result.branchName,
              commitSha: result.commitSha, pullRequestNumber: result.pullRequestNumber,
              pullRequestUrl: result.pullRequestUrl, merged: false, deployed: false })
          : respond({ error: "patch_apply_failed", reasonCode: result?.reasonCode || "patch_apply_failed",
              retryAllowed: false }, 422);
      });
    }
  }

  // GET /plans/:planId — resolve the public plan identifier to its persisted run.
  // The lookup is workspace-scoped and returns the same run/evidence payload.
  if (method === "GET" && parts[0] === "plans" && parts.length === 2 && ID.test(parts[1])) {
    return guard(async () => {
      const run = await store.getRunByPlanId(parts[1], workspace);
      return run ? respond({ run: publicRun(run) }) : respond({ error: "plan_not_found" }, 404);
    });
  }

  if (parts[0] !== "runs" && parts[0] !== "approvals" && parts[0] !== "patch-proposals") return respond({ error: "not_found" }, 404);

  // POST /approvals/:id  { approve: boolean, stepHash }
  if (parts[0] === "approvals" && method === "POST" && parts.length === 2 && ID.test(parts[1])) {
    const body = await readBody(request);
    if (body.error) return respond({ error: body.error }, body.status);
    if (typeof body.value.approve !== "boolean" || typeof body.value.stepHash !== "string") return respond({ error: "invalid_decision" }, 400);
    return guard(async () => {
      const approval = await store.getApproval(parts[1], workspace);
      if (!approval) return respond({ error: "approval_not_found" }, 404);
      if (approval.status !== "pending") return respond({ error: "approval_not_pending" }, 409);
      // The client must echo the hash of what it saw; the step text itself is
      // always loaded server-side, never taken from the client.
      if (body.value.stepHash !== approval.step_hash) return respond({ error: "approval_text_mismatch" }, 409);
      const run = await store.getRun(approval.run_id, workspace);
      const step = run.steps.find(s => s.step_id === approval.step_id);
      try {
        await store.decideApproval(approval.id, { approve: body.value.approve, actor: actor.subject, stepText: step.title });
      } catch (error) {
        const code = /no_pending_approval|approval_text_mismatch/.test(error.message) ? error.message : null;
        if (code) return respond({ error: code }, 409);
        throw error;
      }
      await audit(body.value.approve ? "brain.execution.approved" : "brain.execution.rejected", "execution_step", approval.run_id + ":" + approval.step_id, { risk: approval.risk });
      return respond({ approval: { id: approval.id, stepId: approval.step_id, status: body.value.approve ? "approved" : "rejected" } });
    });
  }

  if (parts[0] !== "runs" || !ID.test(parts[1] || "")) return respond({ error: "not_found" }, 404);
  const runId = parts[1];

  // GET /runs/:id
  if (method === "GET" && parts.length === 2) {
    return guard(async () => {
      const run = await store.getRun(runId, workspace);
      return run ? respond({ run: publicRun(run) }) : respond({ error: "run_not_found" }, 404);
    });
  }

  if (method === "POST" && parts[2] === "steps" && STEP.test(parts[3] || "") && parts.length === 5) {
    const stepId = parts[3];
    // POST /runs/:id/steps/:step/approval  -> request approval
    if (parts[4] === "approval") {
      return guard(async () => {
        const run = await store.getRun(runId, workspace);
        const step = run?.steps.find(s => s.step_id === stepId);
        if (!step) return respond({ error: "step_not_found" }, 404);
        if (!step.requires_approval) return respond({ error: "approval_not_required" }, 409);
        try {
          const approvalId = await store.requestApproval(runId, stepId);
          await audit("brain.execution.approval_requested", "execution_step", runId + ":" + stepId, { risk: step.risk });
          return respond({ approval: { id: approvalId, stepId, stepText: step.title, stepHash: step.step_hash, risk: step.risk, status: "pending" } }, 201);
        } catch (error) {
          if (error.message === "approval_already_requested") return respond({ error: error.message }, 409);
          throw error;
        }
      });
    }
    // POST /runs/:id/steps/:step/execute  { tool, args }
    if (parts[4] === "execute") {
      const body = await readBody(request);
      if (body.error) return respond({ error: body.error }, body.status);
      const tool = typeof body.value.tool === "string" && Object.hasOwn(registry, body.value.tool) ? registry[body.value.tool] : null;
      if (!tool) return respond({ error: "tool_not_allowed" }, 400);
      const rawArgs = body.value.args ?? {};
      if (typeof rawArgs !== "object" || Array.isArray(rawArgs) || Object.keys(rawArgs).some(k => !Object.hasOwn(tool.args, k))) {
        return respond({ error: "invalid_tool_args" }, 400);
      }
      const args = {};
      for (const [key, type] of Object.entries(tool.args)) {
        if (type === "path") {
          if (!validateToolPath(rawArgs[key])) return respond({ error: "invalid_tool_args" }, 400);
          args[key] = rawArgs[key];
        } else if (type === "id") {
          if (typeof rawArgs[key] !== "string" || !/^[0-9a-f-]{36}$/i.test(rawArgs[key])) {
            return respond({ error: "invalid_tool_args" }, 400);
          }
          args[key] = rawArgs[key];
        }
      }
      return guard(async () => {
        const run = await store.getRun(runId, workspace);
        const step = run?.steps.find(s => s.step_id === stepId);
        if (!step) return respond({ error: "step_not_found" }, 404);
        if (!tool.kinds.includes(step.kind)) return respond({ error: "tool_not_allowed_for_step", kind: step.kind }, 409);
        if (step.status === "completed") return respond({ error: "step_already_completed" }, 409);
        if (step.status === "blocked") return respond({ error: "step_blocked" }, 409);
        if (step.status === "failed" && step.requires_approval) return respond({ error: "step_failed_new_plan_required" }, 409);
        if (run.steps.some(s => s.position < step.position && s.status !== "completed")) return respond({ error: "prerequisite_incomplete" }, 409);
        if (step.requires_approval) {
          const consumed = await store.consumeApproval(runId, stepId); // atomic, single-use
          if (!consumed.ok) return respond({ error: "approval_required", reason: consumed.reason }, 403);
          await audit("brain.execution.approval_consumed", "execution_step", runId + ":" + stepId, {});
        }
        await store.updateStepStatus(runId, stepId, "in_progress", { evidence: step.evidence });
        let result;
        try {
          result = await withTimeout(Promise.resolve(runner({ tool: body.value.tool, args, step: { id: stepId, kind: step.kind } })),
            body.value.tool === "github.write_test" ? WRITE_TEST_RUNNER_TIMEOUT_MS : RUNNER_TIMEOUT_MS);
        } catch (error) {
          result = { ok: false, summary: error.message === "runner_timeout" ? "runner_timeout" : "runner_error", exitCode: null };
        }
        if (result?.ok === true && body.value.tool === "edit.propose" && result.patchProposal) {
          try {
            const proposalId = await store.createPatchProposal({
              workspaceId: workspace, runId, stepId, diagnosisId: result.patchProposal.diagnosisId,
              projectKey: result.patchProposal.projectKey, sourceCommit: result.patchProposal.sourceCommit,
              proposalHash: result.patchProposal.proposalHash, proposal: result.patchProposal.proposal,
              actor: actor.subject
            });
            result.summary = JSON.stringify({ proposalId, diagnosisId: result.patchProposal.diagnosisId,
              projectKey: result.patchProposal.projectKey, sourceCommit: result.patchProposal.sourceCommit,
              proposalHash: result.patchProposal.proposalHash,
              files: result.patchProposal.proposal.files.map(file => file.path), ownerReviewRequired: true });
            await audit("brain.execution.patch_proposed", "brain_patch_proposal", proposalId,
              { runId, stepId, projectKey: result.patchProposal.projectKey,
                fileCount: result.patchProposal.proposal.files.length });
            result.patchProposalPersisted = true;
          } catch (error) {
            result = { ok: false, exitCode: null,
              summary: error?.message === "UNIQUE constraint failed: admin_brain_execution_patch_proposals.run_id, admin_brain_execution_patch_proposals.step_id"
                ? "patch_proposal_already_exists" : "patch_proposal_persistence_failed" };
          }
        }
        const ok = result?.ok === true &&
          (result.exitCode === 0 || result.exitCode === undefined || result.exitCode === null) &&
          (body.value.tool !== "edit.propose" || result.patchProposalPersisted === true);
        const entry = { tool: tool.evidence, ok, summary: redactSecrets(result?.summary).slice(0, 3500),
          exitCode: Number.isInteger(result?.exitCode) ? result.exitCode : null };
        const evidence = [...step.evidence, entry];
        let status = "failed", failure = entry.summary || "tool_failed";
        if (ok && (step.kind !== "test" || TEST_TOOL.test(tool.evidence))) { status = "completed"; failure = ""; }
        else if (ok) failure = "no_test_tool_evidence";
        await store.updateStepStatus(runId, stepId, status, { failure, evidence });
        const after = await store.getRun(runId, workspace);
        const runStatus = after.steps.every(s => s.status === "completed") ? "completed"
          : after.steps.some(s => s.status === "failed") ? "failed" : "running";
        await store.updateRunStatus(runId, runStatus);
        await audit("brain.execution.step_" + status, "execution_step", runId + ":" + stepId, { tool: tool.evidence, ok });
        return respond({ step: publicStep(after.steps.find(s => s.step_id === stepId)), runStatus }, status === "completed" ? 200 : 422);
      });
    }
  }
  return respond({ error: "not_found" }, 404);
}

export { hashStepText };
