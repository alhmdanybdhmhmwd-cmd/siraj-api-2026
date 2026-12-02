-- Owner-scoped, encrypted BARQ Brain provider credentials.
-- Plaintext API keys are never stored in the database.
CREATE TABLE IF NOT EXISTS admin_ai_provider_secrets (
  workspace_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider = 'openai_compatible'),
  ciphertext TEXT NOT NULL,
  nonce TEXT NOT NULL,
  key_version INTEGER NOT NULL DEFAULT 1,
  base_url TEXT NOT NULL DEFAULT 'https://api.openai.com/v1',
  chat_model TEXT NOT NULL DEFAULT 'gpt-4o-mini',
  vision_model TEXT NOT NULL DEFAULT 'gpt-4o-mini',
  image_model TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (workspace_id, provider),
  FOREIGN KEY (workspace_id) REFERENCES admin_workspaces(id) ON DELETE CASCADE
);
