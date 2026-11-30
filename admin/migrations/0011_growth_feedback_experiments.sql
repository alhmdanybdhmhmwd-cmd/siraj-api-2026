-- Workspace-scoped feedback intake and draft-only growth experiments.
CREATE TABLE IF NOT EXISTS admin_growth_feedback (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('product','usability','reliability','marketing','other')),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  details TEXT NOT NULL CHECK (length(details) BETWEEN 1 AND 4000),
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','triaged','converted_to_task','closed')),
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (workspace_id) REFERENCES admin_workspaces(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_admin_growth_feedback_workspace_updated
  ON admin_growth_feedback(workspace_id, updated_at DESC, id ASC);

CREATE TABLE IF NOT EXISTS admin_growth_experiments (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  feedback_id TEXT,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  hypothesis TEXT NOT NULL CHECK (length(hypothesis) BETWEEN 1 AND 2000),
  success_metric TEXT NOT NULL CHECK (length(success_metric) BETWEEN 1 AND 200),
  audience TEXT NOT NULL DEFAULT '' CHECK (length(audience) <= 500),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status = 'draft'),
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (workspace_id) REFERENCES admin_workspaces(id) ON DELETE CASCADE,
  FOREIGN KEY (feedback_id) REFERENCES admin_growth_feedback(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_admin_growth_experiments_workspace_updated
  ON admin_growth_experiments(workspace_id, updated_at DESC, id ASC);
