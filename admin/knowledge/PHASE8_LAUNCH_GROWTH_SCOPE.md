# BARQ Admin — Phase 8: launch, marketing, and growth companion

Status: **started in parallel by explicit owner direction on 2026-11-30**  
Working PR: #11 — `barq-admin-foundation-2026-11-23`  
Product: BARQ / برق. SPARK / سبارك is the stories feature only. BARQ Admin is the separate owner application; its assistant is BARQ Brain.

## Purpose

Give the owner a practical, evidence-based launch and growth workspace inside BARQ Admin. It should help prepare releases, organize launch tasks, draft approved marketing materials, understand adoption, collect feedback, and recommend safe improvements without changing production or publishing externally on its own.

## Phase 8 workstreams

1. **Launch readiness:** release checklist, blockers, owner approvals, version/build evidence, rollback notes, supported-device/network checklist, and clear separation between source/CI/Preview/device/release status.
2. **Marketing workspace:** campaign briefs, audience hypotheses, channel plans, content drafts in Arabic and English, localization notes, and asset checklist. Drafting is allowed; publishing, external messaging, paid promotion, and account access require explicit owner approval.
3. **Growth experiments:** documented hypothesis, target cohort, success metric, duration, risk, and stop condition. No experiment may silently alter onboarding, permissions, pricing, user data, or production behavior.
4. **Adoption analytics:** privacy-preserving aggregate metrics only where a trusted source exists; show unavailable/unknown rather than fabricate numbers. No private messages, media, contact lists, or unnecessary personal data.
5. **Feedback and quality loop:** collect owner-approved feedback records, classify themes, link them to tasks/issues, and preserve traceability from feedback to proposed change and verification.
6. **BARQ Brain recommendations:** turn evidence into prioritized actions with impact, effort, risks, dependencies, exact target/environment, and approval requirement. Continue safe work only within granted permissions.

## Initial implementation order

- 8.1 Define launch readiness model and typed checklist states: not_started, in_progress, blocked, verified, and owner_approval_required.
- 8.2 Add a persisted, workspace-scoped launch board using Admin-owned `admin_*` records only; every consequential change must be audited.
- 8.3 Add a draft-only campaign/content workspace with Arabic/English fields and explicit draft status. No publish/send integration in this slice.
- 8.4 Add aggregate growth metric contracts with source/evidence timestamp and unavailable state. Do not invent analytics or introduce tracking without approval.
- 8.5 Add feedback-to-task linking and a traceable experiment register.
- 8.6 Add focused Worker/mobile tests for authorization, workspace isolation, audit, privacy, loading/error/empty states, and session invalidation.

## Data, privacy, and safety rules

- Reuse the existing BARQ Admin architecture and namespaced Admin records; do not create a parallel BARQ consumer platform or duplicate consumer identity store.
- Do not expose or ingest private messages, private media, phone/contact books, credentials, tokens, or unnecessary personal data for growth analytics.
- Every owner-only read/write must enforce owner authentication, workspace scoping, bounded input, and append-only audit where applicable.
- Keep all marketing content as drafts until the owner explicitly approves the exact content, audience, channel, and send/publish action.
- No paid resources, campaigns, external communications, public release, production deployment, production migration, or production data mutation without specific owner approval.
- Preserve all existing features and historical records. No feature removal to reduce size.
- Do not claim a launch is ready based only on code or CI; distinguish source, CI, Preview, device, and owner release approval.

## Dependencies and parallel phase status

- Phase 7 remains open with delegated external/provider/Preview/device acceptance tasks assigned to the owner and BARQ Brain in `PHASE6_OWNER_HANDOFF.md`. Phase 8 starts in parallel by explicit owner decision; this does not close or waive Phase 7 gates.
- Phase 5 and Phase 6 acceptance evidence remains independently tracked. BARQ Brain continues its assigned knowledge and operations work when access is available.
- PR #11 remains Draft/open. No merge, APK, production deploy, public campaign, paid spend, or external publication is authorized.

## Acceptance gates

- Launch board and checklist are owner/workspace-scoped, audited, and tested for unauthorized access.
- Marketing workspace is draft-only and cannot publish/send without a separate explicit approval gate.
- Growth metrics are sourced, aggregate, timestamped, privacy-reviewed, and show unknown/unavailable when evidence is absent.
- Experiments include hypothesis, metric, duration, risk, stop condition, and owner approval for any production exposure.
- Feedback links remain traceable to tasks, changes, and verification results.
- Flutter UI covers signed-out, loading, empty, success, error, and expired-session behavior.
- Exact-head CI passes before any feature is called verified; Preview/device/release gates remain separate.


## Implementation update — launch readiness foundation (2026-11-30)

- Added typed mobile checklist states: `not_started`, `in_progress`, `blocked`, `verified`, and `owner_approval_required`.
- Added stable JSON serialization/deserialization; unknown future status values safely fall back to `not_started` and can never be mistaken for verified.
- Added an Arabic RTL **جاهزية الإطلاق** workspace entry from the dashboard.
- The checklist distinguishes exact-head CI, isolated Preview, real-device acceptance, security/privacy review, recovery planning, and final owner approval.
- Current visible states intentionally retain Preview and device blockers and require owner approval for final release. The screen explicitly says it is not a declaration of launch readiness and does not expose publish/deploy/build actions.
- Added model unit tests for round-trip serialization, unknown status fallback, and explicit external/approval gates.
- Added a widget test for the launch readiness screen and its non-release boundary.
- Source commits: `04f57a99` (model), `bc78d452` (model tests), `93e6362f` (mobile workspace), `08b0f822` (widget test).
- Latest PR head: `08b0f822005890101490d48168c33ddb39cd2aed`. Exact-head CI results are not yet available; formatting, analyzer, and tests are **pending**, not passed.
- This is the 8.1 foundation only. The checklist is currently a read-only baseline; persisted owner-managed launch-board records are the next 8.2 work package.


## Implementation update — persisted launch board (8.2 foundation, 2026-11-30)

- Added additive Admin-only migration `0009_launch_readiness.sql` with workspace-scoped items, constrained status values, bounded evidence text, and an update index. No migration has been applied to Preview or production.
- Added owner-authenticated `GET /v1/launch/readiness`, idempotent `POST /v1/launch/readiness/initialize`, and scoped `PATCH /v1/launch/readiness/:id`.
- Initialization uses a fixed allowlisted checklist and `INSERT OR IGNORE`; it cannot overwrite an owner's existing progress.
- Every list, initialization, and update is audited. Updates are scoped by the authenticated workspace. Unknown statuses and oversized evidence are rejected; marking an item verified requires evidence of at least 8 characters.
- Final release approval is deliberately not mutable through this checklist; it returns a separate approval-required response.
- BARQ Admin mobile now reads and initializes the persisted board and supports evidence-backed status updates. Signed-out users see only the non-sensitive reference checklist and cannot mutate it.
- CI schema validation now includes the new migration and checks workspace isolation, status constraints, and evidence length. The guarded migration workflow includes the new table and correct migration count; it was not run.
- Latest recorded source head at this update: `4b1d30f31d6c8f76169df370a15875139dbaa382`. No exact-head workflow/check runs are currently visible. Backend tests, Flutter formatting/analyzer/widget tests, and schema CI are **pending**; no pass is claimed.
- Live behavior remains blocked until the new migration is applied to an isolated Preview database and tested there. No shared/production D1 migration or deployment was performed.


### Launch board safety hardening

- Initialization and status changes now write their audit event in the same D1 batch as the data mutation, so an audit-write failure cannot leave an unaudited checklist change.
- Added a regression assertion for the atomic batch/audit boundary.
- Corrected the per-item route matcher and updated the guarded schema workflow to include all nine additive Admin migration files and the new table.
- No migration workflow was run; the new schema is not live in any database.


## Implementation update — draft-only marketing workspace (8.3 foundation, 2026-11-30)

- Added additive Admin-only migration `0010_campaign_drafts.sql` with workspace ownership, Arabic/English language, allowlisted channel, bounded content, and a database constraint that permits only `draft` status.
- Added owner-authenticated, workspace-scoped `GET /v1/launch/campaign-drafts` and `POST /v1/launch/campaign-drafts`. Creation and its audit record are committed in one D1 batch.
- Added the `CampaignDraft` mobile model and an Arabic RTL **مسودات التسويق** workspace with draft creation, language/channel selection, and content review.
- Signed-out users cannot see saved drafts or create them. There are no publish, send, external-message, or paid-campaign actions.
- Added Worker source regression coverage, a model test, and a widget test for owner gating/no publishing controls. The isolated schema CI and guarded migration workflow now include migration 0010 and the new table.
- No migration was applied to Preview or production. Exact-head CI remains pending because no GitHub Actions check runs are currently visible; Vercel reports only its external 24-hour deployment rate limit.


## Implementation update — growth metrics and feedback loop (8.4–8.5, 2026-11-30)

### 8.4 — source-aware growth metrics

- Added owner-authenticated GET /v1/launch/growth-metrics with workspace-scoped, audited reads.
- Defined metrics for new users, activated users, active users, 7-day retention, referrals, and campaign conversion.
- Every metric carries source identity/status, value, unit, period, workspace scope, freshness, confidence, and reason.
- No trusted analytics provider is connected yet; values intentionally remain null with status unavailable and confidence none. No synthetic, estimated, or fabricated counts are shown.
- Added the GrowthMetric mobile model and Arabic RTL screen. It displays source, source state, period, scope, confidence, and freshness; signed-out users see an owner gate.

### 8.5 — feedback, task conversion, and experiment drafts

- Added additive Admin-only migration 0011_growth_feedback_experiments.sql:
  - admin_growth_feedback: workspace-scoped feedback, category allowlist, bounded title/details, and triage status.
  - admin_growth_experiments: workspace-scoped experiment register, optional feedback link, bounded hypothesis/success metric/audience, and a database constraint that keeps every experiment in draft status.
- Added owner-authenticated, workspace-scoped endpoints to list/create feedback, convert feedback to an Admin task, and list/create growth experiment drafts.
- Feedback-to-task conversion uses a stable idempotency key and updates the feedback state in the same D1 batch as the task/audit writes.
- Experiment creation is draft-only. There is no experiment start/run, publish, send, external message, or paid campaign endpoint.
- Added Arabic RTL UI to record feedback, convert it to a task, and save experiment drafts. Actions are hidden from signed-out users.
- Added Worker regression tests for workspace scoping, bounded validation, audit writes, task idempotency, and draft-only experiment status. Added isolated SQLite schema checks for both tables and the draft-only database constraint.
- The guarded migration workflow now expects 11 reviewed Admin migrations and includes the new tables. It was not run; migration 0011 has not been applied to Preview or production.

### Exact-head CI checkpoint

- PR #11 HEAD at code verification: e923de0d7e68879f32a94c35496a94737a5c82fb.
- BARQ Admin Quality run 46501752757 passed both admin-quality and admin-mobile-quality.
- Mobile checks passed: Dart format, flutter analyze, 17/17 Flutter tests, Android SDK/NDK setup, AppAuth platform wiring, and Kotlin debug-source compilation without packaging an APK.
- Backend tests run 46501764062 passed on the same HEAD.
- Worker Bundle Diagnostics run 46501753433 passed on the same HEAD.
- Android Preview APK run 46501753150 was skipped; no APK was produced.
- CI proves source-level checks only. Isolated Preview migrations/runtime, real Galaxy S7 acceptance, and owner release approval remain open.

### Exact-head revalidation after ledger documentation (2026-11-30)

- PR #11 HEAD: `f49f69fac2d219e890cf56bc37648d66bbfa43d4`.
- BARQ Admin Quality run `46502982068`: `admin-quality` and `admin-mobile-quality` both succeeded.
- The mobile job completed Dart formatter, `flutter analyze`, all 17 Flutter tests, Android SDK/NDK setup, AppAuth wiring validation, and Kotlin debug-source compilation without packaging an APK.
- Backend tests run `46502982066`: success on the same HEAD.
- Worker Bundle Diagnostics run `46502969446`: success on the same HEAD.
- The PR remains Draft/Open and unmerged. The APK workflow was not invoked for this HEAD; no APK was built.
- The unified stage ledger is `admin/knowledge/PROJECT_BUILD_PROGRESS_LEDGER_AR.md`; owner context links to it.

### Phase 8 current status

8.1–8.5 are implemented in source. Automated 8.6 CI checks passed on exact HEAD `f49f69f` (Admin Quality, backend tests, Worker Bundle Diagnostics). Phase 8 is **not accepted/closed**: isolated Preview and physical-device acceptance remain outstanding, and prior Phase 5/6/7 acceptance work remains independently open. No merge, APK, Preview migration, production deployment, or production mutation was performed.
