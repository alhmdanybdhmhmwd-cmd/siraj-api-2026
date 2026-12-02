-- Link an owner-scoped Brain conversation to a single task card.
-- Task progress remains in admin_tasks/checkpoints; this table only associates the card with its conversation.
CREATE TABLE IF NOT EXISTS admin_brain_task_cards (
  task_id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (task_id) REFERENCES admin_tasks(id) ON DELETE CASCADE,
  FOREIGN KEY (conversation_id) REFERENCES admin_brain_conversations(id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id) REFERENCES admin_workspaces(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_admin_brain_task_cards_conversation
  ON admin_brain_task_cards(workspace_id, conversation_id, created_at ASC);
