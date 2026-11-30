import sqlite3
from pathlib import Path

root = Path(__file__).resolve().parent
db = sqlite3.connect(":memory:")
db.execute("PRAGMA foreign_keys = ON")
db.executescript((root / "migrations/0001_admin_workspace.sql").read_text())
db.executescript((root / "migrations/0005_owner_identity_sessions.sql").read_text())
db.execute("INSERT INTO admin_workspaces(id, owner_subject) VALUES ('owner:a', 'owner-a')")
db.execute("INSERT INTO admin_workspaces(id, owner_subject) VALUES ('owner:b', 'owner-b')")
db.execute("""
    INSERT INTO admin_owner_devices(id, owner_subject, device_name, platform)
    VALUES ('device:a', 'owner-a', 'A phone', 'android')
""")
db.execute("""
    INSERT INTO admin_owner_devices(id, owner_subject, device_name, platform)
    VALUES ('device:b', 'owner-b', 'B phone', 'android')
""")
db.executescript((root / "migrations/0017_owner_session_device_integrity.sql").read_text())

db.execute("""
    INSERT INTO admin_owner_sessions
      (id, owner_subject, device_id, refresh_token_hash, refresh_expires_at)
    VALUES ('session:a', 'owner-a', 'device:a', 'hash-a', datetime('now', '+30 days'))
""")

def must_reject(statement, params, label):
    try:
        db.execute(statement, params)
    except sqlite3.IntegrityError:
        return
    raise AssertionError(f"{label} unexpectedly succeeded")

must_reject("""
    INSERT INTO admin_owner_sessions
      (id, owner_subject, device_id, refresh_token_hash, refresh_expires_at)
    VALUES (?, ?, ?, ?, datetime('now', '+30 days'))
""", ("session:cross-insert", "owner-a", "device:b", "hash-cross"),
   "Cross-owner session insert")

must_reject("""
    UPDATE admin_owner_sessions SET device_id = ?
    WHERE id = ?
""", ("device:b", "session:a"), "Cross-owner session device reassignment")

must_reject("""
    UPDATE admin_owner_devices SET owner_subject = ?
    WHERE id = ?
""", ("owner-b", "device:a"), "Device owner reassignment with session history")

db.execute("""
    INSERT INTO admin_owner_sessions
      (id, owner_subject, device_id, refresh_token_hash, refresh_expires_at)
    VALUES ('session:b', 'owner-b', 'device:b', 'hash-b', datetime('now', '+30 days'))
""")

assert db.execute("""
    SELECT COUNT(*) FROM admin_owner_sessions s
    JOIN admin_owner_devices d ON d.id = s.device_id
    WHERE s.owner_subject <> d.owner_subject
""").fetchone()[0] == 0

print("Phase 10 session/device ownership integrity checks passed.")
