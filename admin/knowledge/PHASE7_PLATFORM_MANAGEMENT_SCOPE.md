# BARQ Admin — Phase 7: BARQ platform management

Status: **preparation started; phase transition and acceptance are not declared**  
Working PR: #11 — `barq-admin-foundation-2026-11-23`

## Purpose

Give the owner a safe, unified operational view of the existing BARQ platform from BARQ Admin. BARQ remains the consumer product; SPARK remains its stories feature. BARQ Admin is a separate owner-only control surface, and BARQ Brain is its single assistant/guardian identity.

Phase 7 must manage the existing BARQ platform rather than create a parallel consumer platform, duplicate user database, or separate production runtime.

## Implemented preparation slice

### Platform overview — read-only

- Owner-authenticated `GET /admin/v1/platform/overview` (Admin handler path: `/v1/platform/overview`).
- Returns aggregate user and group totals only; no user identifiers, phone numbers, credentials, messages, media, or group content.
- Group count is explicitly marked unavailable when the existing group tables are not present; the endpoint does not create or migrate tables.
- Records the read in the append-only Admin audit trail.
- Arabic RTL mobile destination **إدارة المنصة**, with loading/error/owner-gated states and manual refresh.
- No local cache of platform totals and no write controls.

This is source-level implementation. Live Preview, physical-device, and production integration are not verified.

## Implemented health indicators (source-level; exact-head CI verified)

The read-only overview now also probes the Admin D1 binding with `SELECT 1` and reports:
- Admin database probe success/failure.
- Whether the BARQ Brain AI binding is configured (configuration presence only, not proof of model-service reachability).
- Runtime mode label (`shared` or `preview`).

The UI labels these precisely and avoids presenting health data while signed out. No secrets, binding values, or private records are returned. Backend tests, Admin Quality, and Admin Mobile Quality passed on code head `84e721b6a941c077f4c9dbaa19319c5af44cb049`; this verifies source/CI only, not live Preview or device behavior.

## Implemented operational activity slice

### Searchable audit feed — read-only

- Extended owner-authenticated `GET /admin/v1/audit` with bounded query and pagination (`q` up to 80 characters; page size 1–50).
- Search is restricted to event type, target type, and target ID; it does not search or return actor subjects/device identifiers.
- Response contains only event metadata, parsed allowlisted audit details, timestamp, and pagination totals. No message/media/account content is queried.
- Every audit-feed read is itself recorded as an audit event with query length and paging metadata only; the search text is not copied into the audit trail.
- BARQ Admin Arabic RTL activity screen now supports search, refresh, result totals, and previous/next pages.
- Invalid page/page-size/query inputs are rejected before audit-table queries.
- Source and tests are committed. On code head `90c0e7b1d344899b6e36fa5693b07f951dbc32c9`, Backend tests passed (run `46480812216`) and Admin Quality passed (run `46480812162`, job `admin-quality`). Flutter formatter, analyzer, and widget tests passed in job `admin-mobile-quality` on that same run; Android AppAuth manifest validation was still in progress and Kotlin compilation had not started at the latest poll. No live Preview or physical-device verification is claimed.

## Capability registry and configuration inventory

Added `admin/knowledge/PHASE7_CAPABILITY_REGISTRY.md` as an evidence-based inventory of capabilities already present in source. It distinguishes source presence, CI verification, live-unverified behavior, and owner-approval requirements. It records only non-secret configuration facts from the existing root `wrangler.toml` and the Admin Preview template; it does not claim that Preview resources are provisioned or that runtime bindings are healthy. No secret values or production identifiers are included.

### Owner-only configuration inventory endpoint and screen

- Added `GET /admin/v1/platform/configuration` (Admin handler path `/v1/platform/configuration`).
- Returns only boolean presence flags for named bindings/configuration (Admin D1, AI, task queue, media-bucket variable, owner identity, signing-secret presence) and a runtime-mode label. It never returns secret values, IDs, owner identifiers, or effective secret contents.
- The read is recorded in the append-only audit log as `platform.configuration.viewed`, with only the same safe presence flags.
- Arabic RTL إدارة المنصة now loads and displays this inventory after the overview, with loading/error states and request-generation protection. It is cleared and invalidated with owner-session data.
- Added backend tests for owner-auth gating and the bounded, non-secret, audited response, plus a widget assertion that signed-out users cannot see the inventory.
- On code head `400a41ee9b51ba9a816fe29ce3a743a633b9c4d7`, Admin Quality passed (run `46482000739`, job `admin-quality`); Worker bundle diagnostics passed (run `46481987128`). Backend tests passed on preceding code SHA `867b7cceb5f76ebfc2f9698b6218e65b17c52f30` (run `46481816764`), which contains the backend route/tests and differs from `400a41e` only by the mobile formatter correction. Flutter quality on `400a41e` remains in progress at the latest poll; the prior attempt failed only the formatter check, which was corrected in `400a41e`. No Flutter pass is claimed yet.

## Service health diagnostics — implementation slice

- Added owner-authenticated `GET /admin/v1/platform/health` (Worker handler `/v1/platform/health`).
- The Admin D1 status is based on a live `SELECT 1` probe and reports `healthy`, `unavailable`, or `unknown`; probe errors are logged with a correlation ID, not raw exception text in the response.
- AI and task-queue bindings are explicitly labeled `configured_unverified` when present, or `not_configured`; their presence is not treated as proof of service reachability.
- Deployment status remains `unknown` until an authorized deployment provider is connected; the endpoint does not invent build/deployment health.
- Each successful diagnostics response is audited as `platform.health.checked` with status metadata and a correlation ID. No secrets, private records, message content, or user identifiers are returned.
- Arabic RTL إدارة المنصة now shows the service evidence levels, last-check timestamp, correlation ID, and a manual health-check action. Data is cleared and requests invalidated with owner-session data.
- Backend route coverage checks owner authentication before DB access and asserts that unknown/configured-only services are not presented as healthy. Widget coverage keeps diagnostics hidden while signed out.
- This slice is source implementation only until exact-head CI completes. No live Preview, production, or physical-device health is claimed.

## Exact-head CI checkpoint

- Previous verified code head: `a715d88ecca2d0bbd7cada86b86484301dc2cb97`.
- Backend tests run `46482206130`: success.
- Admin Quality run `46482205666`: success, including both `admin-quality` and `admin-mobile-quality`; Flutter dependencies, formatter, analyzer, widget tests, AppAuth validation, and Kotlin debug-source compilation passed without packaging an APK.
- New health-diagnostics changes are later commits and require their own CI evidence before being marked verified.

## Phase 7 work packages

1. **Platform overview:** aggregate service/account/group indicators, timestamps, availability state, and safe error reporting.
2. **Service health and diagnostics:** read-only health summaries, recent incident references, deployment/build status where an authorized integration exposes it, and correlation IDs. Never fabricate a healthy status when evidence is missing.
3. **Platform configuration inventory:** read-only view of effective configuration names and non-secret values only. Never display secret values, tokens, signing material, or private keys.
4. **Feature and capability registry:** document existing BARQ capabilities and their state before proposing changes. Any enable/disable operation requires a preview, explicit owner approval, audit entry, and rollback plan.
5. **Account and group operations:** preserve the existing Users/Groups pages. Do not add suspension, restoration, deletion, group removal, or membership changes until product rules, authorization, confirmation, recovery, and audit behavior are specified and tested.
6. **Operational activity:** searchable audit/incident views with strict pagination and privacy boundaries.
7. **Owner approvals:** route consequential actions through the existing approval workflow; an approval must identify the exact action, target, impact, environment, and expiry.

## Data and safety rules

- Reuse the existing BARQ Worker and D1 binding; keep Admin-owned records in the `admin_*` namespace.
- Read only the minimum data needed. Aggregate counts are preferred over individual records.
- Never expose passwords, password hashes/salts, access/refresh tokens, secrets, private messages, private media, or unnecessary personal data.
- Every privileged read or write must be owner-authenticated and audited. Do not cache sensitive platform data on the phone.
- No automatic destructive cleanup. Preserve account, message, media, group, audit, and historical records.
- No production migration, production data mutation, secret/permission change, paid-resource change, external communication, merge, or deployment without specific owner approval.
- Keep operational repair isolated until the repair workflow has passed end-to-end tests and explicit production runbooks are approved.

## Acceptance gates

- API tests prove authentication is checked before any BARQ data query.
- Aggregate response schema is bounded and contains no personal/private fields.
- Missing optional tables produce a documented unavailable state, not a false zero or an unhandled exception.
- Audit events are append-only and contain no sensitive payloads.
- Flutter widget tests cover owner-gated, loading, error, and successful aggregate states.
- Isolated Preview tests use synthetic data and verify no production resource is touched.
- Real-device usability is verified on the supported target device before release.
- Every mutating capability has a written policy, exact confirmation preview, audit evidence, recovery/rollback, and owner approval gate.

## Current boundaries

- Phase 7 preparation may proceed alongside the unfinished Phase 5/6 acceptance backlog as explicitly agreed by the owner.
- This does **not** mark Phase 5 or Phase 6 technically complete and does not authorize skipping their outstanding gates.
- No merge, APK packaging, live deployment, production migration, production data change, or destructive action is authorized by this scope document.


## Latest documentation update

- Capability registry added in commit `52cb911d276dfd4a8f55bae61377bee7113bd50f`.
- This is documentation/inventory work only; it does not change runtime behavior or grant mutation permissions.
- Phase 7 remains in progress. Isolated Preview and supported physical-device acceptance remain open, along with completion of the Android AppAuth/Kotlin CI steps.


## Owner + BARQ Brain blocker assignment — 2026-11-30

The owner requested that any Phase 7 work requiring external account access, protected credentials, provider dashboards, or physical-device actions be assigned to the owner and BARQ Brain rather than left as an unowned blocker. The detailed task list is in `admin/knowledge/PHASE6_OWNER_HANDOFF.md`.

- Cloudflare account/zone visibility and exact provider build-log diagnosis: owner reconnects the protected integration; BARQ Brain verifies least-privilege access and obtains the real build log.
- Dedicated isolated Preview prerequisites: owner configures the protected `barq-admin-preview` GitHub Environment; BARQ Brain verifies the dedicated Preview D1 and queues. Required names are recorded in the handoff; secret values must never be pasted into chat.
- Vercel rate-limit investigation: owner/BARQ Brain inspect only after the provider cooldown if the limit recurs.
- Physical-device acceptance: owner supplies/approves the specific test build later; BARQ Brain supports the test and evidence capture.
- ChatGPT continues independent code/tests and does not wait for those external tasks.

Latest mobile CI run `46483958621` failed at Dart formatting only; analyzer, widget tests, AppAuth and Kotlin steps were skipped. The formatter was corrected in `a1f53f08b6dd1de3d9b7e280382cbd9b11bbf03a`. Backend tests passed on `1918399467be4f51c21c6950f1d5c86a112f8465` (run `46483958640`), and Admin Worker quality passed on the same SHA; the new audit-failure assertion and formatter correction still require fresh exact-head CI. No Preview or device acceptance is claimed.

## Exact-head verification checkpoint — 2026-11-30, health diagnostics

- Verified PR #11 head: `3aeb6504371c1797be7e37b4fbfbbbe72e0e4620`.
- Backend tests: **passed**, run `46484427585`.
- BARQ Admin Quality: **passed**, run `46484427779`; both `admin-quality` and `admin-mobile-quality` completed successfully.
- Admin Worker quality passed syntax, unit tests, isolated schema/audit immutability, BARQ D1 coexistence, workspace/task concurrency, read-only Preview preflight, and isolated Preview-template safety checks.
- Admin mobile quality passed Flutter dependency resolution, Dart formatter, analyzer, widget tests, Android SDK/NDK setup, AppAuth wiring validation, and Kotlin debug-source compilation. **No APK was packaged.**
- The health endpoint's audit-write fail-closed regression assertion and the mobile formatter correction are included in this exact-head pass.
- These results verify source and CI only. They do not establish Cloudflare Preview, live BARQ provider health, deployment status, or physical-device behavior.

## Phase 7 exit gates still open

1. Owner reconnects the protected Cloudflare integration; BARQ Brain verifies the correct account/zone and obtains the actual provider build log. No token is shared in chat.
2. Owner configures the isolated `barq-admin-preview` environment and confirms its dedicated D1 and queues; BARQ Brain verifies isolation. ChatGPT runs only the read-only preflight after confirmation.
3. Run isolated Preview acceptance against synthetic data, including overview, configuration, health, Users/Groups, activity/audit, and approval flows. Do not touch production.
4. Demonstrate an end-to-end synthetic incident diagnosis and bounded repair with audit and recovery evidence; until then, incident repair remains unverified.
5. Owner approves a specific test build later; BARQ Brain captures physical-device sign-in, navigation, session-expiry, network-recovery, and performance evidence.
6. Keep all production mutations and consequential platform controls behind exact action previews, explicit owner approval, audit, and rollback/recovery evidence.

**Transition rule:** Phase 7 is not accepted yet. Phase 8 planning may be prepared without claiming a phase transition, but implementation/acceptance should begin only after the above Phase 7 gates are satisfied or explicitly re-scoped by the owner. Phase 5 and Phase 6 acceptance remain independently open.


## Read-only incident feed — implementation added, CI pending

- Added owner-authenticated `GET /v1/platform/incidents`.
- The feed derives only from the Admin audit trail's `task.server_execution.dead_lettered` and `task.server_execution.recovered` events; it groups by task and reports the latest observed event as `needs_review` or `recovered`.
- The query is workspace-scoped, bounded to the latest 100 audit records, ordered deterministically, and exposes only task ID, event type, derived status, and timestamp. It does not expose task payloads, user content, secrets, or raw error messages.
- Every listing is audited. If the listing or its audit write fails, the endpoint returns a bounded 503 response with a correlation ID.
- Added source-level regression coverage and added the route to the unauthenticated-before-database-access test list.
- This is a read-only diagnostic signal, not a live queue-health probe or proof of end-to-end incident repair.
- Added an owner-gated Arabic RTL mobile section with loading, empty, error, manual refresh, task ID/event/time display, and request-version protection. Platform data is cleared on session invalidation.
- Added a signed-out widget assertion for the incident feed. The UI/widget changes were committed after the previous successful exact-head CI; a fresh exact-head CI result is still pending.


## Owner decision — parallel Phase 8 start (2026-11-30)

The owner has now explicitly directed that external-access, protected-credential, provider-dashboard, isolated-Preview, and physical-device blockers be assigned to BARQ Brain/owner through the Phase 6 handoff, while independent work proceeds to the next roadmap phase.

- Phase 7 remains **in progress / acceptance open**. Its outstanding exit gates remain tracked above and in the handoff; they are not waived, silently closed, or reported as passed.
- Phase 8 is authorized to **start in parallel** with the remaining Phase 7 acceptance work. This is an explicit owner-approved sequencing decision, not a claim that Phase 7 has passed acceptance.
- BARQ Brain owns the delegated external/provider/device tasks when the required protected access or owner action is available. ChatGPT continues independent engineering and verification on the current branch.
- Phase 8 work must not trigger marketing publication, external messages, paid campaigns/resources, public release, production deployment, or user-data processing without a specific owner approval.
- Keep PR #11 Draft/open. No merge, APK packaging, production deployment, production migration, DNS change, or production data mutation is authorized by this sequencing decision.
