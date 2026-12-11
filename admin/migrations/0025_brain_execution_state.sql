-- Isolated BARQ Brain execution state: runs, steps and step-bound approvals.
-- Additive only. No foreign keys to users/messages/conversations. Do not apply
-- to any live database without explicit owner approval.
CREATE TABLE IF NOT EXISTS admin_brain_execution_runs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  request_text TEXT NOT NULL CHECK (length(request_text) BETWEEN 1 AND 12000),
  status TEXT NOT NULL DEFAULT 'planned'
    CHECK (status IN ('planned','running','completed','failed','blocked','cancelled')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at TEXT,
  UNIQUE (workspace_id, plan_id)
);

CREATE INDEX IF NOT EXISTS idx_admin_brain_execution_runs_workspace_updated
  ON admin_brain_execution_runs(workspace_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS admin_brain_execution_steps (
  run_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  phase TEXT NOT NULL CHECK (phase IN ('inspect','execute','verify')),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 2000),
  step_hash TEXT NOT NULL CHECK (length(step_hash) = 64),
  kind TEXT NOT NULL,
  risk TEXT NOT NULL CHECK (risk IN ('low','medium','high','critical')),
  requires_approval INTEGER NOT NULL DEFAULT 0 CHECK (requires_approval IN (0,1)),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','in_progress','completed','failed','blocked')),
  failure TEXT NOT NULL DEFAULT '',
  evidence_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (run_id, step_id),
  UNIQUE (run_id, position),
  FOREIGN KEY (run_id) REFERENCES admin_brain_execution_runs(id) ON DELETE CASCADE
);

-- A step's text, hash, kind and risk are immutable: approvals bind to them.
CREATE TRIGGER IF NOT EXISTS trg_admin_brain_execution_steps_immutable
BEFORE UPDATE OF title, step_hash, kind, risk, requires_approval, run_id, step_id
ON admin_brain_execution_steps
BEGIN
  SELECT RAISE(ABORT, 'brain_step_immutable');
END;

CREATE TABLE IF NOT EXISTS admin_brain_execution_approvals (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  step_hash TEXT NOT NULL CHECK (length(step_hash) = 64),
  action_kind TEXT NOT NULL,
  risk TEXT NOT NULL CHECK (risk IN ('high','critical')),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected','consumed')),
  requested_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  decided_at TEXT,
  decided_by TEXT,
  consumed_at TEXT,
  UNIQUE (run_id, step_id, step_hash),
  FOREIGN KEY (run_id, step_id) REFERENCES admin_brain_execution_steps(run_id, step_id) ON DELETE CASCADE,
  CHECK (status = 'pending' OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK ((status = 'consumed') = (consumed_at IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_admin_brain_execution_approvals_status
  ON admin_brain_execution_approvals(status, requested_at);

-- An approval must carry the exact hash, kind and risk of the step it targets.
CREATE TRIGGER IF NOT EXISTS trg_admin_brain_execution_approvals_match_step
BEFORE INSERT ON admin_brain_execution_approvals
WHEN NOT EXISTS (
  SELECT 1 FROM admin_brain_execution_steps s
  WHERE s.run_id = NEW.run_id AND s.step_id = NEW.step_id
    AND s.step_hash = NEW.step_hash AND s.kind = NEW.action_kind AND s.risk = NEW.risk
)
BEGIN
  SELECT RAISE(ABORT, 'brain_approval_step_mismatch');
END;
