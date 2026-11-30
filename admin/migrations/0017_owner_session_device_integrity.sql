-- Phase 10: enforce owner-to-device session integrity at the database boundary.
-- Source only. Never apply to shared/production D1 without explicit owner approval.

CREATE TRIGGER IF NOT EXISTS admin_owner_session_device_owner_insert
BEFORE INSERT ON admin_owner_sessions
WHEN NOT EXISTS (
  SELECT 1 FROM admin_owner_devices
  WHERE id = NEW.device_id AND owner_subject = NEW.owner_subject
)
BEGIN
  SELECT RAISE(ABORT, 'admin session owner must match device owner');
END;

CREATE TRIGGER IF NOT EXISTS admin_owner_session_device_owner_update
BEFORE UPDATE OF owner_subject, device_id ON admin_owner_sessions
WHEN NOT EXISTS (
  SELECT 1 FROM admin_owner_devices
  WHERE id = NEW.device_id AND owner_subject = NEW.owner_subject
)
BEGIN
  SELECT RAISE(ABORT, 'admin session owner must match device owner');
END;

CREATE TRIGGER IF NOT EXISTS admin_owner_device_owner_update_guard
BEFORE UPDATE OF owner_subject ON admin_owner_devices
WHEN EXISTS (
  SELECT 1 FROM admin_owner_sessions
  WHERE device_id = OLD.id AND owner_subject <> NEW.owner_subject
)
BEGIN
  SELECT RAISE(ABORT, 'admin device owner cannot diverge from its sessions');
END;
