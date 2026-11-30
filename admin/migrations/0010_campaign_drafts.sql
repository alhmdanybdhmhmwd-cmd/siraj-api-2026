-- Draft-only marketing workspace. Publishing and external messaging are intentionally unsupported.
CREATE TABLE IF NOT EXISTS admin_campaign_drafts (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  language TEXT NOT NULL CHECK (language IN ('ar','en')),
  channel TEXT NOT NULL CHECK (channel IN ('social','store_listing','community','press','in_app','other')),
  content TEXT NOT NULL CHECK (length(content) BETWEEN 1 AND 12000),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status = 'draft'),
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (workspace_id) REFERENCES admin_workspaces(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_admin_campaign_drafts_workspace_updated
  ON admin_campaign_drafts(workspace_id, updated_at DESC, id ASC);
