-- Phase 9.2: owner-scoped alert and incident lifecycle. Source only; never auto-applied.
-- Enforce same-workspace evidence references at the database boundary too.
CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_platform_observations_id_workspace
  ON admin_platform_observations(id, workspace_id);

CREATE TABLE IF NOT EXISTS admin_platform_incidents (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL CHECK (length(fingerprint) = 64 AND fingerprint NOT GLOB '*[^a-fA-F0-9]*'),
  source_id TEXT NOT NULL CHECK (source_id IN (
    'admin_database','ai_binding','task_queue','deployment','media_storage','barq_api'
  )),
  severity TEXT NOT NULL CHECK (severity IN ('info','warning','error','critical')),
  reason_code TEXT NOT NULL CHECK (length(reason_code) BETWEEN 1 AND 80),
  status TEXT NOT NULL CHECK (status IN ('open','acknowledged','resolved')),
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  recurrence_count INTEGER NOT NULL DEFAULT 1 CHECK (recurrence_count >= 1),
  evidence_observation_id TEXT,
  created_by TEXT NOT NULL,
  acknowledged_by TEXT,
  acknowledged_at TEXT,
  resolved_by TEXT,
  resolved_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (workspace_id) REFERENCES admin_workspaces(id) ON DELETE CASCADE,
  FOREIGN KEY (evidence_observation_id, workspace_id) REFERENCES admin_platform_observations(id, workspace_id),
  UNIQUE (id, workspace_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_platform_incidents_active_fingerprint
  ON admin_platform_incidents(workspace_id, fingerprint)
  WHERE status IN ('open','acknowledged');
CREATE INDEX IF NOT EXISTS idx_admin_platform_incidents_workspace_status
  ON admin_platform_incidents(workspace_id, status, last_seen_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_admin_platform_incidents_workspace_severity
  ON admin_platform_incidents(workspace_id, severity, last_seen_at DESC);

CREATE TABLE IF NOT EXISTS admin_platform_incident_events (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  incident_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'alert.opened','alert.recurred','incident.acknowledged','incident.resolved'
  )),
  actor_subject TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}' CHECK (length(details_json) <= 2000),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (workspace_id) REFERENCES admin_workspaces(id) ON DELETE CASCADE,
  FOREIGN KEY (incident_id, workspace_id) REFERENCES admin_platform_incidents(id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_admin_platform_incident_events_workspace_time
  ON admin_platform_incident_events(workspace_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_admin_platform_incident_events_incident
  ON admin_platform_incident_events(incident_id, created_at ASC, id ASC);

CREATE TRIGGER IF NOT EXISTS admin_platform_incident_events_no_update
BEFORE UPDATE ON admin_platform_incident_events
BEGIN
  SELECT RAISE(ABORT, 'platform incident events are immutable');
END;
CREATE TRIGGER IF NOT EXISTS admin_platform_incident_events_no_delete
BEFORE DELETE ON admin_platform_incident_events
BEGIN
  SELECT RAISE(ABORT, 'platform incident events are immutable');
END;
