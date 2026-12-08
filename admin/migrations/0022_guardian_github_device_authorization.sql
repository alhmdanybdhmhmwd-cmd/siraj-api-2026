-- Store the owner's GitHub App device authorization server-side.
-- Both pending device codes and access tokens are encrypted with BARQ_ADMIN_JWT_SECRET.
CREATE TABLE IF NOT EXISTS admin_guardian_github_credentials (
  workspace_id TEXT PRIMARY KEY,
  ciphertext TEXT NOT NULL,
  nonce TEXT NOT NULL,
  key_version INTEGER NOT NULL,
  github_user_id INTEGER NOT NULL,
  github_login TEXT NOT NULL,
  connected_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (workspace_id) REFERENCES admin_workspaces(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS admin_guardian_github_device_sessions (
  workspace_id TEXT PRIMARY KEY,
  ciphertext TEXT NOT NULL,
  nonce TEXT NOT NULL,
  key_version INTEGER NOT NULL,
  user_code TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  poll_interval_seconds INTEGER NOT NULL,
  last_polled_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (workspace_id) REFERENCES admin_workspaces(id) ON DELETE CASCADE
);
