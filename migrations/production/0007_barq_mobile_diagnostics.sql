CREATE TABLE IF NOT EXISTS barq_mobile_diagnostics (
  user_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  category TEXT NOT NULL,
  area TEXT NOT NULL,
  error_type TEXT NOT NULL,
  app_version TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, event_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_barq_mobile_diagnostics_received
  ON barq_mobile_diagnostics(received_at);

CREATE INDEX IF NOT EXISTS idx_barq_mobile_diagnostics_user_received
  ON barq_mobile_diagnostics(user_id, received_at);
