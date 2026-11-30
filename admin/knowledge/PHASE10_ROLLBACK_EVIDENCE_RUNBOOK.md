# BARQ Admin — Phase 10 rollback and evidence preservation

## Scope and safety

This document defines a controlled rollback and evidence-preservation procedure for isolated Phase 10 rehearsals. It does not authorize a rollback, migration, deployment, database write, queue operation, secret/permission change, or production action.

**Never run these steps against shared BARQ D1, production, or a live Preview environment without separate written owner approval naming the exact target and maintenance window.** Do not use rollback as a substitute for diagnosing a failed test.

## Stop conditions

Stop the operation immediately and preserve the current state if any of the following occurs:

- The account, environment, database identifier, branch, commit, or target snapshot is ambiguous.
- A source database or shared environment is unexpectedly selected.
- The migration version differs from the approved plan.
- Integrity, foreign-key, owner/workspace isolation, row-count, or checksum checks fail.
- A lease is still active, a worker may still be writing, or queue ownership is uncertain.
- An unexpected write, missing record, duplicate execution, or audit mutation is observed.
- Required logs or correlation identifiers cannot be captured.

Do not retry destructive steps. Record the failure and request owner review.

## Rollback boundaries

### Phase 10 migration 0017

Migration `0017_owner_session_device_integrity.sql` adds three SQLite/D1 triggers:

- `admin_owner_session_device_owner_insert`
- `admin_owner_session_device_owner_update`
- `admin_owner_device_owner_update_guard`

The migration is additive. A rollback of this migration would remove only these three triggers; it would **remove the database-level owner/device integrity guard** and must therefore be treated as a security downgrade.

For an approved isolated rehearsal only:

1. Stop writers and confirm no worker or operator is changing the target.
2. Capture the evidence listed below and record the current migration version.
3. Verify the target is the explicitly approved isolated database, not shared BARQ D1 or production.
4. Have the owner approve the security downgrade and the exact rollback target.
5. In that isolated target only, remove the three named triggers using a reviewed rollback script, then verify their absence and run integrity/foreign-key checks.
6. Preserve the before/after schema snapshots and all command output. Reapply the forward migration only under a separately reviewed approval.

Do not delete sessions, devices, workspaces, audit rows, task rows, or checkpoints to make a rollback pass. Do not rewrite migration history or mark a migration reverted unless the migration system's documented procedure explicitly requires it and the owner approves it.

### Application or worker rollback

- Pin the exact last-known-good commit and the candidate commit; never use a floating branch name as the only evidence.
- Stop or drain only the explicitly approved isolated worker/queue. Do not purge queues or acknowledge messages to clear a failure.
- Preserve active lease owner, lease expiry, attempt count, checkpoint version, message identifiers, and dead-letter metadata before changing execution state.
- Confirm that the older worker is compatible with the current schema before any rollback. If compatibility is unknown, stop; do not reverse schema changes speculatively.
- Verify idempotency and checkpoint fencing after rollback with synthetic records.

## Evidence bundle

For every rehearsal, retain an immutable, access-controlled record containing:

- UTC start/end timestamps and operator identity.
- Repository, PR, branch, full commit SHA, workflow run ID/attempt, job IDs, and exact test commands.
- Environment label and non-secret resource identifiers; never include tokens, private keys, passwords, or raw secrets.
- Migration version and before/after schema fingerprints.
- Backup artifact identifier, byte size, SHA-256 checksum, and storage location/access policy.
- Integrity and foreign-key check output, table coverage, row counts, deterministic checksums, and comparison results.
- Workspace/owner boundary checks and representative synthetic task/checkpoint/session/audit identifiers.
- Queue message IDs, retry counts, DLQ reason, lease owner/expiry, checkpoint version, and correlation IDs where relevant.
- Error output, screenshots/log references, stop condition, rollback decision, approver, and final disposition.

Keep original backup artifacts and failed-restore evidence unchanged. Store redacted copies for review; never overwrite the original evidence with a retry. Record retention and access restrictions according to the project's security policy.

## Acceptance criteria

A rollback rehearsal is accepted only when the isolated target is identified unambiguously, the rollback changes exactly the approved objects, no business/audit records are deleted or rewritten, integrity checks pass, and the evidence bundle is complete. Passing this rehearsal does not authorize production rollback or release.

## Current Phase 10 status

- This is a procedural control document only; no rollback was executed.
- Migration 0017 remains source-only and has not been applied to any live database.
- Real D1 backup/restore, Preview crash recovery, and Galaxy S7 acceptance remain separate approval-gated activities.
