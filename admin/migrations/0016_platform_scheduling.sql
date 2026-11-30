-- Phase 9.5: opt-in bounded background health scheduling.
-- Source only; do not apply to shared/production D1 without explicit owner approval.
CREATE TABLE IF NOT EXISTS admin_platform_schedule_settings (
  workspace_id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  interval_minutes INTEGER NOT NULL DEFAULT 60 CHECK (interval_minutes BETWEEN 15 AND 1440),
  next_run_at TEXT,
  last_started_at TEXT,
  last_completed_at TEXT,
  last_status TEXT NOT NULL DEFAULT 'unknown' CHECK (last_status IN ('unknown','running','success','failure')),
  failure_count INTEGER NOT NULL DEFAULT 0 CHECK (failure_count BETWEEN 0 AND 100),
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (workspace_id) REFERENCES admin_workspaces(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_admin_platform_schedule_due
  ON admin_platform_schedule_settings(enabled, next_run_at);

CREATE TABLE IF NOT EXISTS admin_platform_schedule_runs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  slot_key TEXT NOT NULL CHECK (length(slot_key) BETWEEN 1 AND 32),
  status TEXT NOT NULL CHECK (status IN ('running','success','failure')),
  reason_code TEXT CHECK (reason_code IS NULL OR (length(reason_code) BETWEEN 1 AND 80)),
  started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at TEXT,
  FOREIGN KEY (workspace_id) REFERENCES admin_workspaces(id) ON DELETE CASCADE,
  UNIQUE (workspace_id, slot_key)
);
CREATE INDEX IF NOT EXISTS idx_admin_platform_schedule_runs_workspace_time
  ON admin_platform_schedule_runs(workspace_id, started_at DESC);
CREATE TRIGGER IF NOT EXISTS admin_platform_schedule_runs_no_delete
BEFORE DELETE ON admin_platform_schedule_runs
BEGIN SELECT RAISE(ABORT, 'platform schedule run history is immutable'); END;
