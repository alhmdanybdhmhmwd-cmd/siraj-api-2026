import { createHash, randomUUID } from "node:crypto";
import { redactSecrets } from "./guardian_monitor.js";

const CHECK_SOURCE = Object.freeze({
  readiness: "barq_api",
  latency: "barq_api",
  database: "admin_database",
  media: "media_storage",
  resources: "barq_api"
});

function incidentIdentity(check) {
  const sourceId = CHECK_SOURCE[check];
  if (!sourceId) return null;
  const fingerprint = createHash("sha256").update("barq-guardian:" + check).digest("hex");
  return { sourceId, fingerprint, reasonCode: "guardian_" + check + "_unhealthy" };
}

/**
 * Persists Guardian outage/recovery events in BARQ Admin's owner-scoped
 * incident inbox. The notifier never performs a repair or changes production.
 */
export function createGuardianIncidentNotifier({ db, ownerSubject, logger = console, now = () => new Date() } = {}) {
  if (!db || typeof db.prepare !== "function" || !ownerSubject) {
    return { onAlert: async () => {}, onRecovery: async () => {} };
  }

  let workspacePromise;
  const getWorkspace = () => {
    workspacePromise ||= db.prepare(
      "SELECT id FROM admin_workspaces WHERE owner_subject = ? LIMIT 1"
    ).bind(ownerSubject).first().then(row => row?.id || null);
    return workspacePromise;
  };

  async function writeAudit(workspaceId, eventType, targetId, details) {
    await db.prepare(`INSERT INTO admin_audit_events
      (id, workspace_id, actor_subject, actor_device_id, event_type, target_type, target_id, details_json)
      VALUES (?, ?, ?, '', ?, 'platform_incident', ?, ?)`)
      .bind(randomUUID(), workspaceId, ownerSubject, eventType, targetId,
        JSON.stringify(redactSecrets(details))).run();
  }

  async function onAlert({ check, detail }) {
    const identity = incidentIdentity(check);
    if (!identity) return;
    const workspaceId = await getWorkspace();
    if (!workspaceId) throw new Error("guardian_owner_workspace_not_found");
    const observedAt = now().toISOString();
    const id = randomUUID();
    const severity = check === "resources" ? "warning" : "error";
    const saved = await db.prepare(`INSERT INTO admin_platform_incidents
      (id, workspace_id, fingerprint, source_id, severity, reason_code, status,
       first_seen_at, last_seen_at, recurrence_count, evidence_observation_id, created_by)
      VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, 1, NULL, ?)
      ON CONFLICT(workspace_id, fingerprint) WHERE status IN ('open','acknowledged')
      DO UPDATE SET last_seen_at = excluded.last_seen_at,
        severity = CASE
          WHEN CASE excluded.severity WHEN 'critical' THEN 4 WHEN 'error' THEN 3 WHEN 'warning' THEN 2 ELSE 1 END >
               CASE admin_platform_incidents.severity WHEN 'critical' THEN 4 WHEN 'error' THEN 3 WHEN 'warning' THEN 2 ELSE 1 END
          THEN excluded.severity ELSE admin_platform_incidents.severity END,
        recurrence_count = admin_platform_incidents.recurrence_count + 1
      RETURNING id, recurrence_count`)
      .bind(id, workspaceId, identity.fingerprint, identity.sourceId, severity,
        identity.reasonCode, observedAt, observedAt, ownerSubject).first();
    if (!saved?.id) throw new Error("guardian_incident_persistence_failed");
    const duplicate = saved.id !== id;
    const details = { check, detail: redactSecrets(detail || ""), recurrenceCount: Number(saved.recurrence_count || 1) };
    await db.prepare(`INSERT INTO admin_platform_incident_events
      (id, workspace_id, incident_id, event_type, actor_subject, details_json)
      VALUES (?, ?, ?, ?, ?, ?)`)
      .bind(randomUUID(), workspaceId, saved.id, duplicate ? "alert.recurred" : "alert.opened",
        ownerSubject, JSON.stringify(details)).run();
    await writeAudit(workspaceId, duplicate ? "platform.alert.deduplicated" : "platform.alert.opened", saved.id, details);
    logger.warn?.("BARQ Guardian incident recorded", { check, detail: redactSecrets(detail || ""), incidentId: saved.id, duplicate });
  }

  async function onRecovery({ check, downSince, failures }) {
    const identity = incidentIdentity(check);
    if (!identity) return;
    const workspaceId = await getWorkspace();
    if (!workspaceId) throw new Error("guardian_owner_workspace_not_found");
    const resolvedAt = now().toISOString();
    const resolved = await db.prepare(`UPDATE admin_platform_incidents
      SET status = 'resolved', resolved_by = ?, resolved_at = ?, updated_at = CURRENT_TIMESTAMP
      WHERE workspace_id = ? AND fingerprint = ? AND status IN ('open','acknowledged')
      RETURNING id`)
      .bind(ownerSubject, resolvedAt, workspaceId, identity.fingerprint).first();
    if (!resolved?.id) return;
    const details = { check, downSince: downSince || null, failures: Number(failures || 0), resolvedAt };
    await db.prepare(`INSERT INTO admin_platform_incident_events
      (id, workspace_id, incident_id, event_type, actor_subject, details_json)
      VALUES (?, ?, ?, 'incident.resolved', ?, ?)`)
      .bind(randomUUID(), workspaceId, resolved.id, ownerSubject, JSON.stringify(details)).run();
    await writeAudit(workspaceId, "platform.incident.resolved", resolved.id, details);
    logger.info?.("BARQ Guardian incident recovered", { check, incidentId: resolved.id });
  }

  return { onAlert, onRecovery };
}
