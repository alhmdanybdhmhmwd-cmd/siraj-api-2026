// Isolated persistence for BARQ Brain execution runs, steps and approvals.
// Takes any D1-style database (prepare/bind/run/first/all/batch), so tests
// inject an isolated in-memory/temp DB. Used by brain_execution_routes.js.
import { allSteps, hashStepText } from "./brain_execution.js";
import { validateGuardianRepairProposal } from "./guardian_repair_engine.js";

const nowIso = () => new Date().toISOString();

export function createBrainExecutionStore(db, { now = nowIso, newId = () => crypto.randomUUID() } = {}) {
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") {
    throw new TypeError("A D1-compatible database is required");
  }
  const run = (sql, ...args) => db.prepare(sql).bind(...args).run();
  const first = (sql, ...args) => db.prepare(sql).bind(...args).first();
  const changes = result => Number(result?.meta?.changes ?? 0);

  async function getStep(runId, stepId) {
    const row = await first("SELECT * FROM admin_brain_execution_steps WHERE run_id = ? AND step_id = ?", runId, stepId);
    if (!row) throw new Error("unknown_step");
    return row;
  }

  return {
    async createRun({ workspaceId, plan, actor }) {
      if (!workspaceId || !actor || !plan?.id || !plan?.request) throw new TypeError("workspaceId, actor and plan are required");
      const id = newId();
      const ts = now();
      const stmts = [db.prepare(`INSERT INTO admin_brain_execution_runs
        (id, workspace_id, plan_id, request_text, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .bind(id, workspaceId, plan.id, plan.request, actor, ts, ts)];
      allSteps(plan).forEach((step, position) => stmts.push(db.prepare(`INSERT INTO admin_brain_execution_steps
        (run_id, step_id, position, phase, title, step_hash, kind, risk, requires_approval, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(id, step.id, position, step.phase, step.title, hashStepText(step.title), step.kind, step.risk,
          step.requiresApproval ? 1 : 0, ts, ts)));
      await db.batch(stmts); // atomic: a run never exists without its steps
      return id;
    },

    async getRunByPlanId(planId, workspaceId) {
      const row = await first("SELECT id FROM admin_brain_execution_runs WHERE plan_id = ? AND workspace_id = ?", planId, workspaceId);
      return row ? this.getRun(row.id, workspaceId) : null;
    },

    async getRun(runId, workspaceId) {
      const runRow = await first("SELECT * FROM admin_brain_execution_runs WHERE id = ? AND workspace_id = ?", runId, workspaceId);
      if (!runRow) return null;
      const steps = (await db.prepare("SELECT * FROM admin_brain_execution_steps WHERE run_id = ? ORDER BY position").bind(runId).all()).results || [];
      const approvals = (await db.prepare("SELECT * FROM admin_brain_execution_approvals WHERE run_id = ? ORDER BY requested_at, id").bind(runId).all()).results || [];
      const patchProposals = (await db.prepare(`SELECT p.*, d.status AS decision_status,
        d.decided_by, d.decided_at, d.branch_name, d.commit_sha, d.pull_request_number,
        d.pull_request_url, d.failure_code
        FROM admin_brain_execution_patch_proposals p
        LEFT JOIN admin_brain_execution_patch_decisions d ON d.proposal_id = p.id AND d.workspace_id = p.workspace_id
        WHERE p.run_id = ? AND p.workspace_id = ? ORDER BY p.created_at, p.id`).bind(runId, workspaceId).all()).results || [];
      return { ...runRow, steps: steps.map(s => ({ ...s, evidence: JSON.parse(s.evidence_json) })), approvals,
        patchProposals: patchProposals.map(item => ({ ...item, proposal: JSON.parse(item.proposal_json) })) };
    },

    async createPatchProposal({ workspaceId, runId, stepId, diagnosisId, projectKey, sourceCommit, proposalHash, proposal, actor }) {
      if (!workspaceId || !actor || !/^[0-9a-f-]{36}$/i.test(diagnosisId || "") ||
          !["BARQ", "BARQ Admin"].includes(projectKey) ||
          !/^[a-f0-9]{40}$/i.test(sourceCommit || "") ||
          !/^[a-f0-9]{64}$/.test(proposalHash || "") ||
          !proposal || proposal.projectKey !== projectKey || proposal.sourceCommit?.toLowerCase() !== sourceCommit.toLowerCase() ||
          !Array.isArray(proposal.files) || proposal.files.length < 1 || proposal.files.length > 5) {
        throw new TypeError("invalid_brain_patch_proposal");
      }
      const ownedRun = await first("SELECT id FROM admin_brain_execution_runs WHERE id = ? AND workspace_id = ?", runId, workspaceId);
      if (!ownedRun) throw new Error("unknown_run");
      const step = await getStep(runId, stepId);
      if (step.kind !== "edit") throw new Error("patch_proposal_requires_edit_step");
      const validated = validateGuardianRepairProposal(proposal, projectKey);
      if (!validated.ok) throw new Error(validated.reasonCode || "invalid_brain_patch_proposal");
      const safeProposal = validated.value;
      const serialized = JSON.stringify(safeProposal);
      if (new TextEncoder().encode(serialized).byteLength > 40000) throw new Error("brain_patch_proposal_too_large");
      const canonical = JSON.stringify({ diagnosisId, proposal: safeProposal });
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
      const computedHash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
      if (computedHash !== proposalHash) throw new Error("brain_patch_proposal_hash_mismatch");
      const id = newId();
      await run("INSERT INTO admin_brain_execution_patch_proposals " +
        "(id, workspace_id, run_id, step_id, diagnosis_id, project_key, source_commit, " +
        "proposal_hash, proposal_json, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        id, workspaceId, runId, stepId, diagnosisId, projectKey, sourceCommit.toLowerCase(),
        proposalHash, serialized, actor);
      return id;
    },
    async getPatchProposal(proposalId, workspaceId) {
      const row = await first(`SELECT p.*, d.status AS decision_status, d.decided_by, d.decided_at,
        d.branch_name, d.commit_sha, d.pull_request_number, d.pull_request_url, d.failure_code
        FROM admin_brain_execution_patch_proposals p
        LEFT JOIN admin_brain_execution_patch_decisions d ON d.proposal_id = p.id AND d.workspace_id = p.workspace_id
        WHERE p.id = ? AND p.workspace_id = ?`, proposalId, workspaceId);
      return row ? { ...row, proposal: JSON.parse(row.proposal_json) } : null;
    },

    async decidePatchProposal({ proposalId, workspaceId, proposalHash, approve, actor }) {
      if (typeof approve !== "boolean" || !actor || !/^[a-f0-9]{64}$/.test(proposalHash || "")) {
        throw new TypeError("invalid_brain_patch_decision");
      }
      const proposal = await this.getPatchProposal(proposalId, workspaceId);
      if (!proposal) throw new Error("patch_proposal_not_found");
      if (proposal.proposal_hash !== proposalHash) throw new Error("patch_proposal_hash_mismatch");
      if (proposal.decision_status) throw new Error("patch_proposal_already_decided");
      const id = newId();
      await run(`INSERT INTO admin_brain_execution_patch_decisions
        (id, proposal_id, workspace_id, proposal_hash, status, decided_by)
        VALUES (?, ?, ?, ?, ?, ?)`,
        id, proposalId, workspaceId, proposalHash, approve ? "approved" : "rejected", actor);
      return { id, status: approve ? "approved" : "rejected" };
    },

    async beginPatchApplication({ proposalId, workspaceId, proposalHash }) {
      const result = await run(`UPDATE admin_brain_execution_patch_decisions
        SET status = 'applying', apply_started_at = ?
        WHERE proposal_id = ? AND workspace_id = ? AND proposal_hash = ? AND status = 'approved'`,
        now(), proposalId, workspaceId, proposalHash);
      return changes(result) === 1;
    },

    async finishPatchApplication({ proposalId, workspaceId, status, branchName = null,
      commitSha = null, pullRequestNumber = null, pullRequestUrl = null, failureCode = null }) {
      if (!["applied", "failed"].includes(status)) throw new TypeError("invalid_patch_application_status");
      const result = await run(`UPDATE admin_brain_execution_patch_decisions
        SET status = ?, applied_at = ?, branch_name = ?, commit_sha = ?,
            pull_request_number = ?, pull_request_url = ?, failure_code = ?
        WHERE proposal_id = ? AND workspace_id = ? AND status = 'applying'`,
        status, now(), branchName, commitSha, pullRequestNumber, pullRequestUrl,
        failureCode, proposalId, workspaceId);
      if (changes(result) !== 1) throw new Error("patch_application_not_claimed");
    },

    // Workspace-scoped approval lookup (joins the run so other workspaces never match).
    async getApproval(approvalId, workspaceId) {
      return await first(`SELECT a.* FROM admin_brain_execution_approvals a
        JOIN admin_brain_execution_runs r ON r.id = a.run_id
        WHERE a.id = ? AND r.workspace_id = ?`, approvalId, workspaceId);
    },

    async updateRunStatus(runId, status) {
      const done = ["completed", "failed", "cancelled"].includes(status);
      const ts = now();
      const result = await run(`UPDATE admin_brain_execution_runs SET status = ?, updated_at = ?,
        completed_at = CASE WHEN ? THEN ? ELSE completed_at END WHERE id = ?`, status, ts, done ? 1 : 0, ts, runId);
      if (!changes(result)) throw new Error("unknown_run");
    },

    async updateStepStatus(runId, stepId, status, { failure = "", evidence } = {}) {
      await getStep(runId, stepId);
      const ts = now();
      const result = evidence === undefined
        ? await run("UPDATE admin_brain_execution_steps SET status = ?, failure = ?, updated_at = ? WHERE run_id = ? AND step_id = ?",
            status, String(failure).slice(0, 300), ts, runId, stepId)
        : await run("UPDATE admin_brain_execution_steps SET status = ?, failure = ?, evidence_json = ?, updated_at = ? WHERE run_id = ? AND step_id = ?",
            status, String(failure).slice(0, 300), JSON.stringify(evidence), ts, runId, stepId);
      if (!changes(result)) throw new Error("unknown_step");
    },

    async requestApproval(runId, stepId) {
      const step = await getStep(runId, stepId);
      if (!step.requires_approval) throw new Error("approval_not_required");
      const id = newId();
      try {
        await run(`INSERT INTO admin_brain_execution_approvals
          (id, run_id, step_id, step_hash, action_kind, risk, requested_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          id, runId, stepId, step.step_hash, step.kind, step.risk, now());
      } catch (error) {
        if (/UNIQUE/i.test(String(error?.message))) throw new Error("approval_already_requested");
        throw error;
      }
      return id;
    },

    async decideApproval(approvalId, { approve, actor, stepText }) {
      if (!actor) throw new Error("actor_required");
      const approval = await first("SELECT * FROM admin_brain_execution_approvals WHERE id = ?", approvalId);
      if (!approval || approval.status !== "pending") throw new Error("no_pending_approval");
      if (hashStepText(stepText) !== approval.step_hash) throw new Error("approval_text_mismatch");
      const result = await run(`UPDATE admin_brain_execution_approvals SET status = ?, decided_by = ?, decided_at = ?
        WHERE id = ? AND status = 'pending'`, approve ? "approved" : "rejected", actor, now(), approvalId);
      if (!changes(result)) throw new Error("no_pending_approval");
      if (!approve) await this.updateStepStatus(approval.run_id, approval.step_id, "blocked");
    },

    // Single-use: consumes an approved approval for exactly this run, step and
    // current step hash. The conditional UPDATE is atomic, so a replay or an
    // approval for a different step changes nothing.
    async consumeApproval(runId, stepId) {
      const step = await getStep(runId, stepId);
      const result = await run(`UPDATE admin_brain_execution_approvals SET status = 'consumed', consumed_at = ?
        WHERE run_id = ? AND step_id = ? AND step_hash = ? AND action_kind = ? AND risk = ? AND status = 'approved'`,
        now(), runId, stepId, step.step_hash, step.kind, step.risk);
      if (!changes(result)) return { ok: false, reason: "approval_missing_or_stale" };
      return { ok: true };
    }
  };
}
