import hashlib
import json
import sqlite3
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
MIGRATIONS = [
    "migrations/0001_admin_workspace.sql",
    "migrations/0002_project_knowledge.sql",
    "migrations/0005_owner_identity_sessions.sql",
    "migrations/0017_owner_session_device_integrity.sql",
]
TABLES = [
    "admin_workspaces",
    "admin_tasks",
    "admin_task_checkpoints",
    "admin_audit_events",
    "admin_project_knowledge",
    "admin_owner_devices",
    "admin_owner_sessions",
]


def create_source():
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys = ON")
    for migration in MIGRATIONS:
        db.executescript((ROOT / migration).read_text(encoding="utf-8"))
    db.execute(
        "INSERT INTO admin_workspaces (id, owner_subject) VALUES (?, ?)",
        ("owner:phase10", "phase10-owner"),
    )
    db.execute(
        """INSERT INTO admin_owner_devices (id, owner_subject, device_name, platform)
        VALUES (?, ?, ?, ?)""",
        ("device:phase10", "phase10-owner", "Synthetic Android", "android"),
    )
    db.execute(
        """INSERT INTO admin_owner_sessions
        (id, owner_subject, device_id, refresh_token_hash, refresh_expires_at)
        VALUES (?, ?, ?, ?, datetime('now', '+30 days'))""",
        ("session:phase10", "phase10-owner", "device:phase10", "synthetic-refresh-hash"),
    )
    db.execute(
        """INSERT INTO admin_tasks
        (id, workspace_id, created_by, title, description)
        VALUES (?, ?, ?, ?, ?)""",
        ("task:phase10", "owner:phase10", "phase10-owner", "Synthetic recovery task", "checkpoint fixture"),
    )
    db.execute(
        """INSERT INTO admin_task_checkpoints
        (id, task_id, sequence, input_json, output_json, completed_step, next_action, created_by)
        VALUES (?, ?, 1, '{}', '{}', 'seeded', 'verify restore', ?)""",
        ("checkpoint:phase10", "task:phase10", "phase10-owner"),
    )
    db.execute(
        """INSERT INTO admin_project_knowledge
        (id, workspace_id, source_type, source_path, source_revision, title, content, content_hash, created_by)
        VALUES (?, ?, 'product_requirement', ?, ?, ?, ?, ?, ?)""",
        ("knowledge:phase10", "owner:phase10", "synthetic/phase10.md", "fixture-r1",
         "Synthetic requirement", "Synthetic BARQ Admin recovery fixture",
         hashlib.sha256(b"Synthetic BARQ Admin recovery fixture").hexdigest(), "phase10-owner"),
    )
    db.execute(
        """INSERT INTO admin_audit_events
        (id, workspace_id, actor_subject, actor_device_id, event_type, target_type, target_id, details_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, '{}')""",
        ("audit:phase10", "owner:phase10", "phase10-owner", "device:phase10",
         "phase10.fixture.created", "task", "task:phase10"),
    )
    db.commit()
    return db


def fingerprint(db):
    digest = hashlib.sha256()
    counts = {}
    for table in TABLES:
        info = db.execute(f"PRAGMA table_info({table})").fetchall()
        primary_key = [row[1] for row in sorted((row for row in info if row[5]), key=lambda row: row[5])]
        if not primary_key:
            raise AssertionError(f"{table} has no stable primary key")
        rows = db.execute(
            f"SELECT * FROM {table} ORDER BY " + ", ".join(primary_key)
        ).fetchall()
        counts[table] = len(rows)
        digest.update(table.encode("utf-8"))
        digest.update(json.dumps(rows, separators=(",", ":"), ensure_ascii=False).encode("utf-8"))
    schema = db.execute("""
        SELECT type, name, tbl_name, COALESCE(sql, '')
        FROM sqlite_master
        WHERE type IN ('table', 'index', 'trigger')
        ORDER BY type, name
    """).fetchall()
    digest.update(json.dumps(schema, separators=(",", ":"), ensure_ascii=False).encode("utf-8"))
    return digest.hexdigest(), counts


def assert_integrity(db, label):
    result = db.execute("PRAGMA integrity_check").fetchone()[0]
    if result != "ok":
        raise AssertionError(f"{label} integrity_check: {result}")
    violations = db.execute("PRAGMA foreign_key_check").fetchall()
    if violations:
        raise AssertionError(f"{label} foreign_key_check: {violations[:5]}")


def main():
    source = create_source()
    assert_integrity(source, "source")
    expected_fingerprint, expected_counts = fingerprint(source)

    with tempfile.TemporaryDirectory(prefix="barq-admin-phase10-") as directory:
        backup_path = Path(directory) / "admin-synthetic-backup.sqlite"
        backup = sqlite3.connect(backup_path)
        source.backup(backup)
        backup.close()

        snapshot = sqlite3.connect(backup_path)
        assert_integrity(snapshot, "backup")
        restored = sqlite3.connect(":memory:")
        snapshot.backup(restored)
        snapshot.close()

        assert_integrity(restored, "restored")
        actual_fingerprint, actual_counts = fingerprint(restored)
        if actual_fingerprint != expected_fingerprint or actual_counts != expected_counts:
            raise AssertionError("restored schema/data fingerprint or row counts do not match source")

        for statement in (
            "UPDATE admin_audit_events SET event_type = 'tampered' WHERE id = 'audit:phase10'",
            "DELETE FROM admin_audit_events WHERE id = 'audit:phase10'",
        ):
            try:
                restored.execute(statement)
            except sqlite3.IntegrityError:
                continue
            raise AssertionError("restored database lost an append-only audit trigger")
        restored.rollback()

        tampered = sqlite3.connect(":memory:")
        restored.backup(tampered)
        tampered.execute(
            "UPDATE admin_tasks SET title = ? WHERE id = ?",
            ("Tampered synthetic task", "task:phase10"),
        )
        tampered.commit()
        tampered_fingerprint, _ = fingerprint(tampered)
        if tampered_fingerprint == expected_fingerprint:
            raise AssertionError("tampered restore was not detected")

        print("Phase 10 isolated backup/restore checks passed.")
        print("Integrity and foreign keys: source, backup, restored.")
        print("Schema, table fingerprints, and row counts match after restore.")\n        print("Restored append-only audit triggers still reject updates and deletes.")
        print("Synthetic post-backup tampering is detected.")
        print("No shared or production database was accessed.")
        tampered.close()
        restored.close()

    source.close()


if __name__ == "__main__":
    main()
