import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parent
MIGRATIONS = sorted((ROOT / "migrations").glob("*.sql"))


def reject_cross_workspace(db, statement, params, label):
    try:
        db.execute(statement, params)
    except sqlite3.IntegrityError:
        return
    raise AssertionError(f"{label}: cross-workspace reference was accepted")


def main():
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys = ON")
    for migration in MIGRATIONS:
        db.executescript(migration.read_text(encoding="utf-8"))

    db.executemany(
        "INSERT INTO admin_workspaces(id, owner_subject) VALUES (?, ?)",
        [("workspace:a", "owner-a"), ("workspace:b", "owner-b")],
    )
    db.execute("""
        INSERT INTO admin_platform_observations
          (id, workspace_id, source_id, status, scope, observed_at, confidence, created_by)
        VALUES ('observation:a', 'workspace:a', 'admin_database', 'healthy',
          'workspace', '2026-12-01T00:00:00Z', 'high', 'owner-a')
    """)

    reject_cross_workspace(db, """
        INSERT INTO admin_platform_incidents
          (id, workspace_id, fingerprint, source_id, severity, reason_code, status,
           first_seen_at, last_seen_at, evidence_observation_id, created_by)
        VALUES (?, ?, ?, 'admin_database', 'warning', 'synthetic.cross_workspace',
          'open', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ?, ?)
    """, ("incident:b", "workspace:b", "a" * 64, "observation:a", "owner-b"),
       "Incident cannot reference another workspace's observation")

    db.execute("""
        INSERT INTO admin_platform_incidents
          (id, workspace_id, fingerprint, source_id, severity, reason_code, status,
           first_seen_at, last_seen_at, evidence_observation_id, created_by)
        VALUES ('incident:a', 'workspace:a', ?, 'admin_database', 'warning',
          'synthetic.valid', 'open', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP,
          'observation:a', 'owner-a')
    """, ("b" * 64,))

    reject_cross_workspace(db, """
        INSERT INTO admin_platform_incident_events
          (id, workspace_id, incident_id, event_type, actor_subject)
        VALUES (?, ?, ?, 'alert.opened', ?)
    """, ("incident-event:b", "workspace:b", "incident:a", "owner-b"),
       "Incident event cannot reference another workspace's incident")

    db.execute("""
        INSERT INTO admin_brain_diagnoses
          (id, workspace_id, incident_id, project_key, cause_code, summary,
           confidence, status, created_by)
        VALUES ('diagnosis:a', 'workspace:a', 'incident:a', 'BARQ Admin',
          'synthetic.cross_scope', 'Synthetic isolation fixture', 'high',
          'diagnosed', 'owner-a')
    """)

    reject_cross_workspace(db, """
        INSERT INTO admin_brain_diagnosis_evidence
          (id, workspace_id, diagnosis_id, evidence_type, evidence_id)
        VALUES (?, ?, ?, 'incident', ?)
    """, ("diagnosis-evidence:b", "workspace:b", "diagnosis:a", "incident:a"),
       "Diagnosis evidence cannot reference another workspace's diagnosis")

    reject_cross_workspace(db, """
        INSERT INTO admin_brain_repair_plans
          (id, workspace_id, diagnosis_id, summary, risk_level, status, created_by)
        VALUES (?, ?, ?, ?, 'low', 'proposed', ?)
    """, ("repair:b", "workspace:b", "diagnosis:a", "Synthetic plan", "owner-b"),
       "Repair plan cannot reference another workspace's diagnosis")

    db.execute("""
        INSERT INTO admin_brain_repair_plans
          (id, workspace_id, diagnosis_id, summary, risk_level, status, created_by)
        VALUES ('repair:a', 'workspace:a', 'diagnosis:a', 'Synthetic valid plan',
          'low', 'proposed', 'owner-a')
    """)
    reject_cross_workspace(db, """
        INSERT INTO admin_brain_repair_events
          (id, workspace_id, repair_plan_id, event_type, created_by)
        VALUES (?, ?, ?, 'repair.proposed', ?)
    """, ("repair-event:b", "workspace:b", "repair:a", "owner-b"),
       "Repair evidence cannot reference another workspace's repair plan")

    assert db.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    assert db.execute("PRAGMA foreign_key_check").fetchall() == []
    assert db.execute("""
        SELECT COUNT(*) FROM admin_platform_incidents i
        JOIN admin_platform_observations o
          ON o.id = i.evidence_observation_id
         AND o.workspace_id = i.workspace_id
    """).fetchone()[0] == 1
    print(f"Phase 10 workspace isolation checks passed across {len(MIGRATIONS)} migrations.")
    print("Cross-workspace incident, diagnosis, evidence, and repair references were rejected.")
    print("Foreign-key and database integrity checks passed.")
    db.close()


if __name__ == "__main__":
    main()
