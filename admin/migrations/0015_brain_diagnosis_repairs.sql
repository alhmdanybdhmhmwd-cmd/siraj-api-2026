-- Phase 9.4: evidence-linked BARQ Brain diagnosis and bounded repair ledger.
-- Source only. This migration is never applied automatically to shared or production databases.
CREATE TABLE IF NOT EXISTS admin_brain_diagnoses (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  incident_id TEXT,
  project_key TEXT NOT NULL CHECK (project_key IN ('BARQ','BARQ Admin')),
  cause_code TEXT NOT NULL CHECK (length(cause_code) BETWEEN 1 AND 80 AND cause_code NOT GLOB '*[^a-z0-9_.-]*'),
  summary TEXT NOT NULL CHECK (length(summary) BETWEEN 1 AND 2400),
  confidence TEXT NOT NULL CHECK (confidence IN ('high','medium','low')),
  status TEXT NOT NULL CHECK (status IN ('diagnosed','repair_proposed','verified','blocked','rolled_back')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (workspace_id) REFERENCES admin_workspaces(id) ON DELETE CASCADE,
  FOREIGN KEY (incident_id, workspace_id) REFERENCES admin_platform_incidents(id, workspace_id),
  UNIQUE (id, workspace_id)
);
CREATE INDEX IF NOT EXISTS idx_admin_brain_diagnoses_workspace_time
  ON admin_brain_diagnoses(workspace_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_admin_brain_diagnoses_workspace_status
  ON admin_brain_diagnoses(workspace_id, status, updated_at DESC);

-- Evidence references are identifiers only; source content is never copied into the diagnosis ledger.
CREATE TABLE IF NOT EXISTS admin_brain_diagnosis_evidence (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  diagnosis_id TEXT NOT NULL,
  evidence_type TEXT NOT NULL CHECK (evidence_type IN ('observation','incident','ci_run')),
  evidence_id TEXT NOT NULL CHECK (length(evidence_id) BETWEEN 1 AND 80),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (workspace_id) REFERENCES admin_workspaces(id) ON DELETE CASCADE,
  FOREIGN KEY (diagnosis_id, workspace_id) REFERENCES admin_brain_diagnoses(id, workspace_id) ON DELETE CASCADE,
  UNIQUE (diagnosis_id, evidence_type, evidence_id)
);
CREATE INDEX IF NOT EXISTS idx_admin_brain_diagnosis_evidence_lookup
  ON admin_brain_diagnosis_evidence(workspace_id, evidence_type, evidence_id);

CREATE TABLE IF NOT EXISTS admin_brain_repair_plans (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  diagnosis_id TEXT NOT NULL,
  summary TEXT NOT NULL CHECK (length(summary) BETWEEN 1 AND 2400),
  risk_level TEXT NOT NULL CHECK (risk_level IN ('low','medium','high')),
  status TEXT NOT NULL CHECK (status IN ('proposed','branch_created','testing','verified','blocked','rolled_back')),
  branch_name TEXT CHECK (branch_name IS NULL OR (length(branch_name) BETWEEN 8 AND 120)),
  base_sha TEXT CHECK (base_sha IS NULL OR (length(base_sha) = 40 AND base_sha NOT GLOB '*[^a-fA-F0-9]*')),
  head_sha TEXT CHECK (head_sha IS NULL OR (length(head_sha) = 40 AND head_sha NOT GLOB '*[^a-fA-F0-9]*')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (diagnosis_id, workspace_id) REFERENCES admin_brain_diagnoses(id, workspace_id) ON DELETE CASCADE,
  UNIQUE (id, workspace_id),
  CHECK ((branch_name IS NULL AND base_sha IS NULL AND head_sha IS NULL) OR
         (branch_name IS NOT NULL AND base_sha IS NOT NULL AND head_sha IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_brain_repair_plans_one_per_diagnosis
  ON admin_brain_repair_plans(workspace_id, diagnosis_id);
CREATE INDEX IF NOT EXISTS idx_admin_brain_repair_plans_workspace_status
  ON admin_brain_repair_plans(workspace_id, status, updated_at DESC);

-- Append-only workflow evidence: bounded test metadata and rollback references, never raw logs or secrets.
CREATE TABLE IF NOT EXISTS admin_brain_repair_events (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  repair_plan_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'repair.proposed','branch.created','tests.started','tests.completed',
    'verification.passed','verification.failed','repair.blocked','rollback.recorded'
  )),
  test_key TEXT CHECK (test_key IS NULL OR test_key IN ('backend_tests','admin_quality','admin_mobile_quality')),
  conclusion TEXT CHECK (conclusion IS NULL OR conclusion IN ('success','failure','cancelled','skipped')),
  commit_sha TEXT CHECK (commit_sha IS NULL OR (length(commit_sha) = 40 AND commit_sha NOT GLOB '*[^a-fA-F0-9]*')),
  reason_code TEXT CHECK (reason_code IS NULL OR (length(reason_code) BETWEEN 1 AND 80)),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (repair_plan_id, workspace_id) REFERENCES admin_brain_repair_plans(id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_admin_brain_repair_events_plan_time
  ON admin_brain_repair_events(workspace_id, repair_plan_id, created_at ASC, id ASC);
CREATE TRIGGER IF NOT EXISTS admin_brain_diagnosis_evidence_no_update
BEFORE UPDATE ON admin_brain_diagnosis_evidence
BEGIN SELECT RAISE(ABORT, 'brain diagnosis evidence is immutable'); END;
CREATE TRIGGER IF NOT EXISTS admin_brain_diagnosis_evidence_no_delete
BEFORE DELETE ON admin_brain_diagnosis_evidence
BEGIN SELECT RAISE(ABORT, 'brain diagnosis evidence is immutable'); END;
CREATE TRIGGER IF NOT EXISTS admin_brain_repair_events_no_update
BEFORE UPDATE ON admin_brain_repair_events
BEGIN SELECT RAISE(ABORT, 'brain repair events are immutable'); END;
CREATE TRIGGER IF NOT EXISTS admin_brain_repair_events_no_delete
BEFORE DELETE ON admin_brain_repair_events
BEGIN SELECT RAISE(ABORT, 'brain repair events are immutable'); END;
