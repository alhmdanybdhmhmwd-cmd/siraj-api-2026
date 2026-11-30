# BARQ Admin — Phase 10 reliability and acceptance evidence matrix

## Purpose

Map the existing task/queue safeguards to executable regression tests without reimplementing the already-present lease, checkpoint, idempotency, retry, and dead-letter mechanisms. This matrix is source/CI evidence only; it is not a live Preview or device acceptance report.

## Existing implementation and regression coverage

| Reliability property | Existing evidence | What the test establishes |
|---|---|---|
| Atomic task lease claim | `admin/worker.test.mjs` — "task consumer uses an atomic lease claim so duplicate queue deliveries cannot start two workers" | Claim is conditional on task/workspace and queued or expired/missing lease state; a failed claim does not start another worker. |
| Lease expiry and recovery | Same test; dead-letter tests in `admin/worker.test.mjs` | Expired/missing leases are reclaimable; active lease owned by another worker is not overwritten. |
| Worker ownership fencing | `admin/worker.test.mjs` — "task completion and failure are fenced by the exact active lease owner" | Completion/failure writes require exact lease owner, running status, checkpoint version, and unexpired lease. |
| Duplicate delivery | `admin/worker.test.mjs` — "duplicate task delivery waits for the active lease owner without invoking BARQ Brain twice" | A competing delivery retries rather than invoking AI twice. |
| Lease heartbeat | `admin/worker.test.mjs` — lease renewal tests | Renewal extends only the exact active worker's lease; stale ownership returns false. |
| Missing DB / AI bindings | `admin/worker.test.mjs`, `admin/phase6_recovery.test.mjs` | Messages are retried and task state is not falsely acknowledged as completed. |
| Dead-letter live lease | `admin/worker.test.mjs` | DLQ delivery waits/retries while a different worker still owns a live lease. |
| Dead-letter requeue | `admin/worker.test.mjs` | An abandoned task can be returned to queued state and republished when the queue is available. |
| Queue publish failure | `admin/worker.test.mjs` | Failed republish is retried and the task remains recoverable. |
| Terminal task redelivery | `admin/worker.test.mjs` | A completed task is acknowledged without being overwritten or re-audited. |
| Malformed DLQ payload | `admin/phase6_recovery.test.mjs` | Invalid payload is acknowledged without database access. |
| Missing runtime bindings | `admin/phase6_recovery.test.mjs` | A queued task is preserved and retried without a state mutation when runtime bindings are absent. |

## Phase 10 exact-head CI evidence

- Commit: `47eb62ea4cc645082029470f863eefb7597eaa58`
- PR: #27 (Draft/Open, not merged)
- BARQ Admin Quality run: `46534737936` — completed/success.
- Jobs successful: `phase10-security-regressions`, `phase10-recovery-regressions`, `phase10-isolation-regressions`, `admin-quality`, `admin-mobile-quality`.
- Mobile job included Flutter dependency resolution, formatting, analysis, tests, Android AppAuth wiring validation, and Kotlin debug-source compilation without packaging an APK.
- Backend tests run `46534737981`: success (recorded on the same phase 10 head in the project progress record).

## Remaining proof gaps

1. The task/queue regressions above are deterministic unit tests with mocked bindings; they do not simulate Cloudflare Queue delivery guarantees or a real worker process crash.
2. No Preview environment has been provisioned or exercised for Phase 10.
3. No real D1 backup/export/restore has been performed; the SQLite rehearsal uses synthetic local data only.
4. No crash-recovery or process-kill rehearsal has been performed.
5. No Galaxy S7 / Android 8 acceptance test has been performed on a Phase 10 APK. CI deliberately compiles Kotlin without producing an APK.
6. Migration `0017_owner_session_device_integrity.sql` remains source-only and has not been applied to any database.

## Acceptance decision

The current exact-head CI evidence supports the isolated source-level security, workspace isolation, SQLite backup/restore, Admin quality, and Android compile checks. It does **not** close Phase 10. Keep Preview, real crash recovery, device acceptance, and owner approval open. No merge, deployment, APK, live migration, or production action is authorized by this matrix.
