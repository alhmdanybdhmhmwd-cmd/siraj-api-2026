-- Separate encrypted credentials for the explicitly selected Gemini and Groq routes.
-- Existing OpenAI-compatible image-generation credentials and FLUX routes remain untouched.
CREATE TABLE IF NOT EXISTS admin_ai_provider_credentials (
  workspace_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('gemini', 'groq')),
  ciphertext TEXT NOT NULL,
  nonce TEXT NOT NULL,
  key_version INTEGER NOT NULL DEFAULT 1,
  base_url TEXT NOT NULL,
  chat_model TEXT NOT NULL,
  vision_model TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_by TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (workspace_id, provider),
  FOREIGN KEY (workspace_id) REFERENCES admin_workspaces(id) ON DELETE CASCADE
);
