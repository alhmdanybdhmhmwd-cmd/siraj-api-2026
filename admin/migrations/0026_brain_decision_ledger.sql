-- Structured, owner-authored decision ledger for BARQ Brain continuity.
-- A row is created only from an explicit owner decision signal and points to its source message.
CREATE TABLE admin_brain_decisions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_key TEXT NOT NULL CHECK (project_key IN ('BARQ', 'BARQ_ADMIN')),
  project_phase TEXT NOT NULL DEFAULT 'not set' CHECK (length(project_phase) <= 120),
  status TEXT NOT NULL CHECK (status IN ('accepted', 'rejected', 'postponed', 'superseded')),
  decision_text TEXT NOT NULL CHECK (length(decision_text) BETWEEN 1 AND 4000),
  source_conversation_id TEXT NOT NULL,
  source_message_id TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (workspace_id) REFERENCES admin_workspaces(id) ON DELETE CASCADE,
  FOREIGN KEY (source_conversation_id) REFERENCES admin_brain_conversations(id) ON DELETE CASCADE,
  FOREIGN KEY (source_message_id) REFERENCES admin_brain_messages(id) ON DELETE CASCADE
);
CREATE INDEX idx_admin_brain_decisions_scope_status_time
  ON admin_brain_decisions(workspace_id, project_key, status, updated_at DESC);
