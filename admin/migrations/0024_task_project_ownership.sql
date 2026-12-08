-- Keep historical tasks unassigned rather than guessing which product owned them.
ALTER TABLE admin_tasks
  ADD COLUMN project_key TEXT NOT NULL DEFAULT 'UNASSIGNED'
  CHECK (project_key IN ('BARQ', 'BARQ_ADMIN', 'UNASSIGNED'));

ALTER TABLE admin_tasks
  ADD COLUMN project_phase TEXT NOT NULL DEFAULT 'not set'
  CHECK (length(project_phase) <= 120);

CREATE INDEX IF NOT EXISTS idx_admin_tasks_project_updated
  ON admin_tasks(workspace_id, project_key, updated_at DESC);
