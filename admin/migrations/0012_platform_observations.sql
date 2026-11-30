-- Phase 9 privacy-safe platform health observations. Apply only through the approved isolated Preview workflow.
CREATE TABLE IF NOT EXISTS admin_platform_observations (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  source_id TEXT NOT NULL CHECK (source_id IN (
    'admin_database','ai_binding','task_queue','deployment','media_storage','barq_api'
  )),
  status TEXT NOT NULL CHECK (status IN ('healthy','degraded','down','unknown')),
  scope TEXT NOT NULL CHECK (scope IN ('workspace','service')),
  observed_at TEXT NOT NULL,
  freshness_seconds INTEGER CHECK (
    freshness_seconds IS NULL OR freshness_seconds BETWEEN 0 AND 31536000
  ),
  confidence TEXT NOT NULL CHECK (confidence IN ('high','medium','low','none')),
  reason_code TEXT NOT NULL DEFAULT '' CHECK (length(reason_code) <= 80),
  correlation_id TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (workspace_id) REFERENCES admin_workspaces(id) ON DELETE CASCADE,
  UNIQUE (workspace_id, source_id, observed_at)
);

CREATE INDEX IF NOT EXISTS idx_admin_platform_observations_workspace_time
  ON admin_platform_observations(workspace_id, observed_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_admin_platform_observations_workspace_source
  ON admin_platform_observations(workspace_id, source_id, status, observed_at DESC);

-- Observations are evidence records: corrections are new observations, never edits.
CREATE TRIGGER IF NOT EXISTS admin_platform_observations_no_update
BEFORE UPDATE ON admin_platform_observations
BEGIN
  SELECT RAISE(ABORT, 'platform observations are immutable');
END;

CREATE TRIGGER IF NOT EXISTS admin_platform_observations_no_delete
BEFORE DELETE ON admin_platform_observations
BEGIN
  SELECT RAISE(ABORT, 'platform observations are immutable');
END;
