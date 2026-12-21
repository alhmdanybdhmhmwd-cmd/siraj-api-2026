-- Phase 9.5: immutable, workspace-scoped code patch proposals from BARQ Brain.
-- Proposals are stored for owner review only. This migration adds no GitHub write,
-- commit, branch, pull-request, deployment, or production execution capability.
CREATE TABLE IF NOT EXISTS admin_brain_execution_patch_proposals (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  diagnosis_id TEXT NOT NULL,
  project_key TEXT NOT NULL CHECK (project_key IN ('BARQ','BARQ Admin')),
  source_commit TEXT NOT NULL CHECK (length(source_commit) = 40 AND source_commit NOT GLOB '*[^a-fA-F0-9]*'),
  proposal_hash TEXT NOT NULL CHECK (length(proposal_hash) = 64 AND proposal_hash NOT GLOB '*[^a-f0-9]*'),
  proposal_json TEXT NOT NULL CHECK (length(proposal_json) BETWEEN 2 AND 40000),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (run_id, step_id),
  FOREIGN KEY (run_id, step_id) REFERENCES admin_brain_execution_steps(run_id, step_id) ON DELETE CASCADE,
  FOREIGN KEY (diagnosis_id, workspace_id) REFERENCES admin_brain_diagnoses(id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_admin_brain_execution_patch_proposals_workspace
  ON admin_brain_execution_patch_proposals(workspace_id, created_at DESC);
CREATE TRIGGER IF NOT EXISTS admin_brain_execution_patch_proposals_no_update
BEFORE UPDATE ON admin_brain_execution_patch_proposals
BEGIN SELECT RAISE(ABORT, 'brain patch proposals are immutable'); END;
CREATE TRIGGER IF NOT EXISTS admin_brain_execution_patch_proposals_no_delete
BEFORE DELETE ON admin_brain_execution_patch_proposals
BEGIN SELECT RAISE(ABORT, 'brain patch proposals are immutable'); END;
