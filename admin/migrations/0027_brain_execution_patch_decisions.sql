-- One-time owner decisions for immutable Brain patch proposals.
-- Applying a proposal creates a repair branch and a DRAFT PR only; it never merges or deploys.
CREATE TABLE IF NOT EXISTS admin_brain_execution_patch_decisions (
  id TEXT PRIMARY KEY,
  proposal_id TEXT NOT NULL UNIQUE REFERENCES admin_brain_execution_patch_proposals(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  proposal_hash TEXT NOT NULL CHECK (length(proposal_hash) = 64 AND proposal_hash NOT GLOB '*[^a-f0-9]*'),
  status TEXT NOT NULL CHECK (status IN ('approved','rejected','applying','applied','failed')),
  decided_by TEXT NOT NULL,
  decided_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  apply_started_at TEXT,
  applied_at TEXT,
  branch_name TEXT,
  commit_sha TEXT CHECK (commit_sha IS NULL OR (length(commit_sha) = 40 AND commit_sha NOT GLOB '*[^a-fA-F0-9]*')),
  pull_request_number INTEGER,
  pull_request_url TEXT,
  failure_code TEXT,
  FOREIGN KEY (proposal_id) REFERENCES admin_brain_execution_patch_proposals(id)
);
CREATE INDEX IF NOT EXISTS idx_admin_brain_execution_patch_decisions_workspace
  ON admin_brain_execution_patch_decisions(workspace_id, decided_at DESC);
CREATE TRIGGER IF NOT EXISTS admin_brain_execution_patch_decisions_transition_guard
BEFORE UPDATE ON admin_brain_execution_patch_decisions
WHEN NOT (
  (OLD.status = 'approved' AND NEW.status = 'applying' AND
   NEW.id = OLD.id AND NEW.proposal_id = OLD.proposal_id AND
   NEW.workspace_id = OLD.workspace_id AND NEW.proposal_hash = OLD.proposal_hash AND
   NEW.decided_by = OLD.decided_by AND NEW.decided_at = OLD.decided_at AND
   NEW.apply_started_at IS NOT NULL AND NEW.applied_at IS NULL AND
   NEW.pull_request_number IS NULL AND NEW.pull_request_url IS NULL AND NEW.failure_code IS NULL)
  OR
  (OLD.status = 'applying' AND NEW.status IN ('applied','failed') AND
   NEW.id = OLD.id AND NEW.proposal_id = OLD.proposal_id AND
   NEW.workspace_id = OLD.workspace_id AND NEW.proposal_hash = OLD.proposal_hash AND
   NEW.decided_by = OLD.decided_by AND NEW.decided_at = OLD.decided_at AND
   NEW.apply_started_at = OLD.apply_started_at AND NEW.applied_at IS NOT NULL)
)
BEGIN SELECT RAISE(ABORT, 'invalid Brain patch decision transition'); END;
CREATE TRIGGER IF NOT EXISTS admin_brain_execution_patch_decisions_no_delete
BEFORE DELETE ON admin_brain_execution_patch_decisions
BEGIN SELECT RAISE(ABORT, 'Brain patch decisions are immutable'); END;
