-- Store the Cloudflare account API token encrypted for BARQ Admin server-side use.
-- Tokens are never returned to the mobile client or written to audit logs.
CREATE TABLE IF NOT EXISTS admin_cloudflare_credentials (
  workspace_id TEXT PRIMARY KEY,
  ciphertext TEXT NOT NULL,
  nonce TEXT NOT NULL,
  key_version INTEGER NOT NULL,
  account_id TEXT NOT NULL,
  account_name TEXT,
  connected_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  FOREIGN KEY (workspace_id) REFERENCES admin_workspaces(id) ON DELETE CASCADE
);
