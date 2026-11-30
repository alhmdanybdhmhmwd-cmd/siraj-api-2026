-- Workspace-scoped BARQ Admin launch readiness board. Additive only.
CREATE TABLE IF NOT EXISTS admin_launch_readiness_items (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  item_key TEXT NOT NULL,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 180),
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'not_started'
    CHECK (status IN ('not_started','in_progress','blocked','verified','owner_approval_required')),
  evidence TEXT NOT NULL DEFAULT '' CHECK (length(evidence) <= 1000),
  updated_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (workspace_id) REFERENCES admin_workspaces(id) ON DELETE CASCADE,
  UNIQUE (workspace_id, item_key)
);

CREATE INDEX IF NOT EXISTS idx_admin_launch_readiness_workspace_updated
  ON admin_launch_readiness_items(workspace_id, updated_at DESC, id ASC);
