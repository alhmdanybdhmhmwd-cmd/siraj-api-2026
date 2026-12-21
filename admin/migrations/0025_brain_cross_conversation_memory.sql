-- Preserve all existing chat history while enabling cross-conversation memory retrieval
-- with explicit product scope. This is additive to the shared BARQ D1 schema and
-- must not be applied to production without the separate owner approval gate.
CREATE TABLE admin_brain_messages_next (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content TEXT NOT NULL CHECK (length(content) BETWEEN 1 AND 36000),
  source_refs_json TEXT NOT NULL DEFAULT '[]',
  model TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  project_key TEXT NOT NULL DEFAULT 'UNASSIGNED'
    CHECK (project_key IN ('BARQ', 'BARQ_ADMIN', 'UNASSIGNED')),
  project_phase TEXT NOT NULL DEFAULT 'not set'
    CHECK (length(project_phase) <= 120),
  FOREIGN KEY (conversation_id) REFERENCES admin_brain_conversations(id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id) REFERENCES admin_workspaces(id) ON DELETE CASCADE
);

INSERT INTO admin_brain_messages_next
  (id, conversation_id, workspace_id, role, content, source_refs_json, model, created_at)
SELECT id, conversation_id, workspace_id, role, content, source_refs_json, model, created_at
FROM admin_brain_messages;

DROP TABLE admin_brain_messages;
ALTER TABLE admin_brain_messages_next RENAME TO admin_brain_messages;

CREATE INDEX idx_admin_brain_messages_conversation_time
  ON admin_brain_messages(conversation_id, created_at ASC);

CREATE INDEX idx_admin_brain_messages_workspace_project_time
  ON admin_brain_messages(workspace_id, project_key, created_at DESC);
