# BARQ Admin — Phase 10 isolated backup/restore runbook

## Purpose and safety boundary

This runbook defines the evidence required before any recovery is accepted. The automated check is a **local SQLite model using synthetic records only**. It is not proof that a Cloudflare D1 export, remote object, production database, or live restore works.

Never point this procedure at the shared BARQ D1 or production. No live export, restore, migration apply, DNS change, secret change, or deployment is authorized by this document.

## Automated isolated rehearsal

From the repository root:

```sh
python3 admin/phase10_recovery.test.py
```

The test creates an in-memory database from the existing Admin migrations, inserts synthetic workspace, device/session, task/checkpoint, project-knowledge, and append-only audit records, then:

1. Runs SQLite `integrity_check` and `foreign_key_check` on the source.
2. Creates a SQLite online backup into a temporary file.
3. Opens the backup and checks integrity and foreign keys.
4. Restores into a fresh in-memory database.
5. Compares stable primary-key-ordered row counts and SHA-256 fingerprints for every covered table.
6. Mutates a synthetic restored task and confirms the fingerprint detects the change.

A successful result proves only that this isolated SQLite rehearsal preserves the listed fixture tables and detects the tested tampering.

## Any future D1 recovery — approval-gated checklist

Before an operator is authorized to perform a real backup or restore, require a separate written approval naming the exact account, database, environment, source snapshot, target database, and maintenance window.

- Confirm the source database identity and environment through the provider dashboard/API; stop if any identifier is ambiguous.
- Record UTC start time, source database identifier, latest migration version, application commit SHA, and the reason for recovery.
- Use the provider-supported export/backup mechanism and preserve the original artifact unchanged; record its size and cryptographic checksum.
- Never restore over the source. Restore only into a newly created, isolated recovery database approved for this rehearsal.
- Apply only the migration sequence explicitly approved for that isolated target; do not silently skip, reorder, or replay migrations.
- Verify provider-reported integrity where available, foreign-key consistency, required table presence, row counts, and deterministic checksums for agreed critical tables.
- Verify owner/workspace boundaries, session/device ownership, checkpoint continuity, audit immutability, and representative BARQ/Admin records with synthetic or explicitly approved sanitized fixtures.
- Compare the restored result with the recorded source evidence. Preserve all logs and correlation identifiers.
- Stop on missing tables, count/hash mismatch, ownership mismatch, failed integrity checks, unknown migration state, or any unexpected write to the source.
- Keep the original snapshot and failed restore evidence. Do not delete or overwrite evidence during retries.
- Production cutover, DNS changes, secret/permission changes, or deployment require a separate explicit owner approval and a separately reviewed rollback plan.

## Acceptance status

- Automated SQLite synthetic rehearsal: implemented; pending exact-head CI.
- Cloudflare D1 export/restore rehearsal: not run and not authorized.
- Production backup/restore: not run and not authorized.
