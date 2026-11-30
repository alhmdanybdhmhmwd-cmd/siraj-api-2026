-- Phase 9.3: bounded, privacy-safe CI run evidence for owner reports.
-- Source only; never auto-applied to shared or production databases.
CREATE TABLE IF NOT EXISTS admin_platform_ci_runs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  workflow_key TEXT NOT NULL CHECK (workflow_key IN ('admin_quality','backend_tests')),
  run_id INTEGER NOT NULL CHECK (run_id > 0),
  commit_sha TEXT NOT NULL CHECK (length(commit_sha) = 40 AND commit_sha NOT GLOB '*[^a-fA-F0-9]*'),
  status TEXT NOT NULL CHECK (status IN ('queued','in_progress','completed')),
  conclusion TEXT CHECK (conclusion IS NULL OR conclusion IN ('success','failure','cancelled','skipped')),
  started_at TEXT NOT NULL,
  completed_at TEXT,
  reported_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (workspace_id) REFERENCES admin_workspaces(id) ON DELETE CASCADE,
  UNIQUE (workspace_id, run_id),
  CHECK ((status = 'completed' AND conclusion IS NOT NULL) OR
         (status <> 'completed' AND conclusion IS NULL)),
  CHECK (completed_at IS NULL OR completed_at >= started_at)
);
CREATE INDEX IF NOT EXISTS idx_admin_platform_ci_runs_workspace_time
  ON admin_platform_ci_runs(workspace_id, started_at DESC, run_id DESC);
CREATE INDEX IF NOT EXISTS idx_admin_platform_ci_runs_workspace_status
  ON admin_platform_ci_runs(workspace_id, status, conclusion, started_at DESC);
