# BARQ Admin — Phase 9: Alerts, Reports, and Monitoring

Status: implementation started; acceptance is open.
Branch: barq-admin-phase9-monitoring-2026-11-30
Base: c4aea1fb43c0d4f53f36a4c0d4800bb72f07b53e
Owner approval: Phase 9 implementation in an isolated branch and CI is authorized. Production changes, merge, APK, paid resources, secrets, DNS, migrations against shared/production databases, and external notifications are not authorized.

## Goals

Build a lightweight, owner-only monitoring and incident workflow for BARQ and BARQ Admin without mixing their data, credentials, or permissions.

1. Health inventory: report service/runtime availability, database connectivity, queue state where observable, storage configuration/availability where observable, and AI binding configuration separately from actual model reachability.
2. Alerts: classify events by severity, source, first/last observed time, recurrence, and evidence. Avoid fabricated health or usage values; unknown must remain unknown.
3. Reports: bounded time-window summaries of incidents, availability observations, CI results, and operational trends with freshness and source attribution.
4. Incident history: append-only, workspace-scoped records with lifecycle transitions, evidence references, and audit events.
5. BARQ Brain assistance: correlate evidence, explain likely causes with confidence, suggest bounded repairs, and record verification outcomes.
6. Mobile UX: Arabic RTL, concise, low-memory, paginated, and resilient on Android 8 / Galaxy S7. No constant polling; use backoff and manual refresh where appropriate.

## Autonomy and offline behavior

- Cloud-side scheduled work may continue while the owner's phone is closed, provided the hosted service, network, credentials, and scheduler are available. The phone itself cannot receive fresh remote monitoring or issue remote commands while it is offline.
- Offline on the phone: show the last synchronized snapshot with its timestamp, queue permitted local notes/actions, and synchronize safely when connectivity returns. Never label stale data as live.
- Autonomous actions allowed without per-action approval: read-only checks; log/correlate incidents; retry idempotent read-only checks; create a repair branch; edit code in that branch; run local/CI tests; produce a proposed patch and report. Every action must be bounded, auditable, and reversible.
- Automatic repair may run only in isolated local/test/Preview resources explicitly designated for automation, with scoped credentials and rollback evidence. If no isolated target or reliable rollback exists, stop at diagnosis and proposal.
- Owner approval remains required before merge, production deployment, production database/schema/data changes, DNS/routing/secrets/permissions changes, paid-resource creation, account/user-impacting actions, destructive operations, and external messages/notifications.
- No unattended access to BARQ user messages, media contents, phone numbers, or private group content for monitoring. Prefer aggregate health metadata and redact identifiers.

## Delivery slices

### 9.1 Monitoring contracts and source registry
Typed health/observation contract; explicit healthy/degraded/down/unknown states; source, timestamp, freshness, scope, and confidence.

### 9.2 Incident and alert lifecycle
Deduplication, severity, acknowledgement, resolution, recurrence, append-only audit, workspace isolation.

### 9.3 Reports
Owner-only bounded reports for health, incidents, and CI with pagination and export-safe redaction.

### 9.4 BARQ Brain diagnosis and bounded repair
Evidence-linked diagnosis, confidence, repair plan, isolated branch/test workflow, verification and rollback record.

### 9.5 Background scheduling and offline synchronization
Cloud-side scheduled checks, backoff/rate limits, stale snapshot labels, local queue reconciliation, and no duplicate execution.

### 9.6 Security, performance, and acceptance
Authorization/privacy tests, injection-resistant evidence handling, concurrency/idempotency, low-memory UI tests, and exact-HEAD CI.

## Acceptance gates

- No invented metrics; unknown/unavailable states are explicit.
- Owner authentication and workspace isolation on every private endpoint.
- All state-changing incident actions are audited and idempotent where possible.
- Monitoring cannot read consumer message/media content.
- Scheduled jobs are bounded, rate-limited, observable, and safe under duplicate delivery.
- Offline UI clearly distinguishes cached/stale data from current observations.
- Automated repair never crosses the autonomy boundary above.
- Exact-HEAD CI passes. Preview and physical-device tests remain separate gates.
- Phase 8 Preview/migration and Galaxy S7 checks remain deferred carryover tasks for BARQ Brain; this phase does not mark them complete.

## Initial implementation order

Start with typed contracts, privacy-safe health observation storage/read APIs, and unit/schema tests. Do not add production bindings, deploy, or apply migrations as part of this initial slice.


## Implementation update — 9.2 started (2026-11-30)

- Branch: `barq-admin-phase9-2-alerts-incidents-2026-11-30`.
- Draft PR #20: https://github.com/alhmdanybdhmhmwd-cmd/siraj-api-2026/pull/20 (unmerged).
- Added `admin_platform_incidents` with workspace-scoped active fingerprint deduplication, severity, timestamps, recurrence count, acknowledgement/resolution metadata, and optional evidence link to a same-workspace platform observation.
- Added append-only `admin_platform_incident_events`; incident lifecycle mutations also append to the existing owner audit log.
- Added bounded POST/GET alert APIs and idempotent acknowledgement/resolution actions. External notifications and production auto-remediation are not included.
- Added alert contract/privacy/auth tests and migration 0013 to isolated SQLite CI validation.
- CI for PR #20 is pending; no code or schema validation result is claimed yet. Migration remains source-only.


### 9.2 verification update — 2026-11-30

- Latest verified PR head: `912ae8a05756e968d08fc88c12685cffa6b270ba`.
- Backend tests: success on exact HEAD `912ae8a` (run `46509436186`).
- BARQ Admin Quality: success on exact HEAD `912ae8a` (run `46509436185`, admin-quality job), including Worker syntax, Admin unit tests, isolated schema/audit checks, and new phase 9.2 SQL checks.
- SQL checks include active fingerprint uniqueness, immutable incident events, and rejection of cross-workspace incident-event references.
- Flutter/Android mobile job in run `46509436185` remains in progress at the Flutter setup step; no final mobile acceptance claim yet.
- 9.2 remains in progress until exact-HEAD mobile CI completes; no merge, deployment, APK, or real D1 migration.

### Implementation update — 9.3 started (2026-11-30)

- Branch: `barq-admin-phase9-3-reports-2026-11-30`, based on verified 9.2 HEAD `02264d6059897334df021d4071b148843bccb8a9`.
- Added owner-only bounded report endpoints for summary, health observations, incidents, and CI run metadata. Report windows are limited to 31 days and lists are paginated (maximum 50 rows per page).
- Added an owner-only, allowlisted CI metadata ingestion contract and migration 0014; CI records are workspace-scoped and idempotent by run ID.
- Export-safe report fields omit owner/actor identifiers and incident fingerprints; commit hashes are shortened in report output.
- Empty CI windows are explicitly marked unavailable; no CI result or metric is fabricated.
- Source changes are under CI validation; no migration has been applied to Preview or production.


### 9.4 implementation started — 2026-12-01

- Branch: `barq-admin-phase9-4-brain-diagnosis-2026-12-01`, based on the Phase 9.3 exact-head candidate `a28ab2d36cd41dbe2427539cb11c89bf18ebdbc1`.
- Added source-only migration 0015 for workspace-scoped Brain diagnoses, typed evidence references, repair plans, and append-only repair workflow events.
- Added an AI-backed `POST /v1/brain/diagnose` route that grounds structured diagnosis and repair proposals in verified workspace-scoped incident/observation/CI metadata plus project knowledge. Added owner-authenticated create/list/detail, repair-plan, isolated-branch registration, and paginated event APIs.
- Added an Arabic RTL mobile screen to select an open incident, ask BARQ Brain for an evidence-linked diagnosis, and review confidence, proposed repair, risk, branch, and tested commit metadata. The screen explicitly keeps private consumer content out of monitoring.
- Evidence records contain identifiers only; no message bodies, media URLs, phone numbers, raw logs, secrets, or arbitrary external content are copied into the diagnosis ledger.
- Branch registration is deliberately separate from branch creation: an isolated Git branch must exist first; the API records its name and exact base/head SHAs. Tests and verification are recorded as allowlisted metadata, not raw CI logs.
- Added contract/auth/schema tests and extended isolated CI schema checks. Exact-head CI for 9.4 is pending.
- No Preview/production migration, GitHub branch auto-creation from the Worker, merge, deployment, APK, or production change has occurred. Full workflow integration and UI remain open.


## 9.4 verification follow-up — 2026-12-01

- On PR #22 HEAD `3c87b99`, backend tests and `admin-quality` passed; Flutter analysis/format passed but one widget test failed because the dashboard test attempted to scroll before a scrollable dashboard was available.
- A test-only correction was committed to PR #22 as `03ba0f3`: wait for the dashboard list, drag it into view, then tap the BARQ Brain card. This is not yet verified by a subsequent exact-HEAD CI run.
- No feature assertion was removed or skipped. 9.4 remains open pending exact-HEAD CI.

## 9.5 implementation started — 2026-12-01

- Branch: `barq-admin-phase9-5-background-sync-2026-12-01`, based on 9.4 source head `3c87b99`; Draft PR creation and exact-head CI are pending.
- Added source-only migration 0016 for owner-opt-in per-workspace monitoring schedules (disabled by default), bounded intervals (15–1440 minutes), unique schedule-slot execution records, and immutable run deletion protection.
- Added owner-authenticated GET/PUT `/v1/platform/schedule`; enabling is explicit and interval input is validated. No production scheduler or binding is configured by this code change.
- Added a Cloudflare Worker `scheduled()` handler with a maximum of 20 due workspaces per invocation and unique workspace/slot claims to avoid duplicate runs. It records a real D1 `SELECT 1` result; queue and AI binding presence are recorded as unknown/unverified, never as healthy reachability.
- Added a 15-minute cron only to the isolated example Wrangler configuration. This does not deploy or configure any live Worker.
- Added an Arabic RTL settings screen for enabling/disabling checks and selecting intervals. Added an explicit stale-snapshot banner with the last successful sync timestamp when the phone is offline. The existing local task outbox retains its stable idempotency key and only removes items after a successful server response.
- Added Node tests for bounded opt-in schedule input, owner authentication, no-DB safe skip, schema isolation, and duplicate-slot protection; extended isolated schema CI to migration 0016 and added a mobile widget test for schedule guidance.
- Exact-HEAD CI is pending. Migration 0016 is source-only; no migration, Preview, shared database, production service, or real scheduled trigger has been changed.

- Scheduling retries use bounded exponential backoff (capped at 24 hours); success resets the consecutive-failure counter. The schedule screen displays that counter and allows the owner to disable future checks.

- Mobile outbox reconciliation retries only while pending tasks exist, with a bounded 30-second to 10-minute backoff and an immediate retry on app resume; no constant polling or extra connectivity plugin is required.


## 9.6 implementation started — 2026-12-01

- Branch: `barq-admin-phase9-6-security-performance-acceptance-2026-12-01`, based on the current 9.5 source head `ebd9e6b3ecb55efa88755d3b3a89ce8cbcfba11e`.
- Hardened scheduled-check claiming with an atomic database-side recheck of owner opt-in and the exact due slot. A concurrent disable/reschedule now prevents a stale scheduler invocation from starting a check.
- Scheduler completion/failure updates now compare the original `next_run_at`, preventing an older in-flight run from overwriting a newer owner schedule choice.
- Added `admin/phase9_security_performance.test.mjs` for bounded task/checkpoint payloads, typed and workspace-scoped Brain evidence metadata, injection boundary assertions, scheduler opt-out race behavior, compare-and-swap schedule updates, 20-workspace bound, and unauthenticated route isolation.
- Updated the existing scheduling idempotency mock for the atomic claim SQL. Exact-HEAD CI is not yet available; no test success is claimed at this point.
- This is an isolated source branch only. No migration, Preview, production resource, cron, APK, merge, or deployment was changed.
