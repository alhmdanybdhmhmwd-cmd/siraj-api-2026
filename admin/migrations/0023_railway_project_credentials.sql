-- Store a project-scoped Railway token encrypted for BARQ Admin server-side use.
-- Token plaintext is never returned to the mobile client or written to audit logs.
CREATE TABLE IF NOT EXISTS admin_railway_credentials (
  workspace_id TEXT PRIMARY KEY,
  ciphertext TEXT NOT NULL,
  nonce TEXT NOT NULL,
  key_version INTEGER NOT NULL,
  token_type TEXT NOT NULL DEFAULT 'workspace' CHECK (token_type IN ('project', 'workspace')),
  project_id TEXT NOT NULL,
  environment_id TEXT,
  service_id TEXT,
  railway_project_name TEXT,
  connected_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  FOREIGN KEY (workspace_id) REFERENCES admin_workspaces(id) ON DELETE CASCADE
);
