# BARQ Admin Phase 6 — Owner/Brain Handoff

Last updated: 2026-11-28  
Working PR: #11 — `barq-admin-foundation-2026-11-23`  
Last recorded code head when this handoff was prepared: `6fec4f629c0ff2857d4c9d997c72895b11b97579`

## Purpose

This file is an actionable handoff for the single BARQ Brain assistant inside BARQ Admin. It preserves unfinished work so an external access or device requirement does not stop independent development. BARQ Brain is also the guardian role; they are one assistant identity.

## Phase 6 work already present in the branch

- Owner-authenticated, read-only BARQ users API and Arabic RTL Users page, backed by existing BARQ accounts (no duplicate user database).
- Bounded search, pagination, masked phone numbers in lists, on-demand detail, and append-only audit events.
- Owner-authenticated, read-only groups API and Arabic RTL Groups page, with search, pagination, owner label and member count. It does not read private messages or media.
- UI tests for Users and Groups reachability and privacy expectations.
- A Worker regression test verifies both platform listing endpoints reject unauthenticated requests before querying BARQ data.
- Existing task queue leases, retries, dead-letter handling, checkpoint fencing and audit foundations remain in place.

These are source-level/CI features. They do not establish live Preview or real-device acceptance.

## Outstanding work — continue autonomously where possible

### A. Cloudflare build diagnosis

Latest observed Workers Builds check for head `6fec4f629c0ff2857d4c9d997c72895b11b97579`:

- Build ID: `5960951c-e83a-48f7-b98c-cfd09b76cd4f`
- Dashboard: https://dash.cloudflare.com/4c11a96ab2ad6915be273eb3c93102a7/workers/services/view/siraj-api/production/builds/5960951c-e83a-48f7-b98c-cfd09b76cd4f
- Observed check conclusion: failure; the GitHub check contains the dashboard link but not the build error output.

Saved Cloudflare integrations currently visible to SentinelX:
- `barq-admin-runtime`
- `barq-cloudflare-main`
- `barq-cloudflare-preview`

All three currently report: `Cloudflare: no zones visible to this token`.

Actions for BARQ Brain:
1. Obtain the actual build log from the Cloudflare dashboard for the exact Build ID above.
2. Identify the first causal error and the failing build stage; distinguish source compilation, configuration, dependency, account/permission and provider failures.
3. Compare the failing log with the exact Git commit and workflow configuration; do not infer a cause from the check status alone.
4. Record the diagnosis and a minimal isolated repair proposal.
5. If the saved integration still cannot see the required account/zone, guide the owner through reconnecting the integration in the protected integration UI. Never request that credentials or API tokens be pasted into chat.
6. Do not deploy, merge, change production settings, alter DNS, create paid resources, or apply migrations as part of diagnosis.

### B. Isolated Preview acceptance

When valid Preview credentials and isolated resources are available:
1. Verify the Preview Worker, D1 database and queues are separate from production.
2. Use synthetic test accounts/groups only.
3. Verify unauthenticated requests to users/groups return 401 and make no BARQ data query.
4. Verify authenticated user list/detail, masked list phones, search, pagination, audit records and owner scoping.
5. Verify group list/search/pagination/member counts and graceful `groups_unavailable` behavior.
6. Verify no private message or media content is read or returned.
7. Verify no Preview test writes to production resources.

If Preview access remains unavailable, keep developing offline tests and retain the exact pending checks for the later acceptance stage.

### C. Stage 5 knowledge acceptance carried into Stage 6

Complete and provide evidence for:
- Source indexing lifecycle across changed, renamed and deleted files, with revision-aware stale reports and no automatic destructive deletion.
- Exact path/revision citations and retrieval completeness/freshness reporting.
- Requirement vs implementation vs test evidence distinction and conflict detection.
- Prompt-injection resistance for indexed project content and images.
- BARQ / BARQ Admin project-scope isolation through every retrieval path, including full GitHub paths.
- Safe query handling and SQL LIKE/search edge cases.

### D. Automatic incident handling and repair

This remains a product requirement, not an operational feature until demonstrated end-to-end.

Build an isolated, synthetic incident demonstration:
1. Health/error signal enters monitoring.
2. A durable incident record captures service, time, evidence and correlation ID.
3. BARQ Brain diagnoses using logs and project knowledge.
4. A policy-bounded repair runs only in an isolated branch/Preview or performs a safe retry/recovery action.
5. Focused tests and regression checks run.
6. Recovery health checks confirm the affected behavior is restored.
7. A durable audit record and owner notification are produced.
8. Failed verification triggers safe rollback/stop and preserves evidence.

Protect user accounts, messages, media, sessions, database consistency, backups and audit history. Production deployments, migrations/data edits, destructive actions, secrets/permissions, paid resources and external communications require the owner's explicit approval. Never report a repair as successful without verification.

## Current verification checkpoint

For commit `6fec4f629c0ff2857d4c9d997c72895b11b97579`:
- Backend/auth tests: passed (run `46094811395`).
- Admin Quality: passed (run `46094807430`, job `140823679632`).
- Bundle diagnostic: passed (run `46094807399`, job `140823614518`).
- Admin Mobile Quality: still running at handoff time; Flutter setup and Dart analysis had started. Do not claim AppAuth or Kotlin success until the exact-head job completes.
- Cloudflare Workers Build: failed; see exact Build ID above. Root cause remains unknown until the real log is reviewed.

## Release and safety state

- PR #11 remains Draft/open and unmerged.
- No APK build/package is authorized by this handoff.
- No production deployment, migration, production data mutation, merge, DNS change or paid-resource creation is authorized.
- Keep this handoff current as checks finish. Always record the exact commit SHA and actual test evidence.


## Follow-up engineering notes — 2026-11-28

- The first mobile CI failure on `b82123e01bbd1326658915fff2b8d7227a713dd6` was diagnosed from job logs: Dart formatter required a multiline wrap in the new Groups description condition. This was corrected in `829521770082ae9ec9094d4252a0f045ab784580`. On that exact SHA, Flutter dependency resolution, formatter, and Dart analysis passed; the mobile job was subsequently cancelled during Flutter tests when a newer commit arrived, so full mobile CI remains unproven.
- Hardened `GET /v1/platform/users`: database/query/audit failures now return a stable `503 { error: "users_unavailable" }` instead of bubbling an unhandled Worker exception. A regression assertion was added in `admin/worker.test.mjs`.
- Added a Groups UI assertion that signed-out state does not display fabricated placeholder group records. This intentionally retriggers the mobile workflow; verify its result on the exact current PR head before counting it as passed.
- Last observed complete Admin Quality run before the users-unavailable hardening: success on `829521770082ae9ec9094d4252a0f045ab784580`. Backend tests also passed on that SHA. The subsequent `b8c8acf` and `7eef71c` changes require fresh exact-head checks.
- The mobile workflow cancellation is not a code failure; it is not a pass either. Do not infer Flutter tests, AppAuth wiring, or Kotlin compilation succeeded.


## Follow-up checkpoint — 2026-11-28, Phase 7 slice and owner handoff

### Phase 7 implementation slice
- Added owner-authenticated read-only `GET /v1/platform/overview` with aggregate user/group totals, an explicit group-table availability flag, collection timestamp, and audit event.
- Added Arabic RTL **إدارة المنصة** screen, owner-gated empty state, loading/error display, and manual refresh. No local caching or write actions.
- Added backend privacy/auth tests and a mobile owner-gate widget test.
- Exact implementation commit before the latest UI-only correction: `f21c258e2fe390ae2e28f18e0c3810f4d6b1335e`.
- Admin Quality passed on that commit: 91 tests, 0 failures. Backend tests and bundle diagnostic passed.
- The mobile workflow failed only the new overview widget test because the signed-out owner prompt was rendered twice (once inside the shared error state and once as a separate Text). Removed the redundant Text in commit `56ac5c98ce5fd5d619d8f36ea800faffb4acb32f`. This is a focused UI correction; rerun mobile CI on the new exact HEAD before claiming the fix passes.

### External blockers — hand off to owner + BARQ Brain; do not block offline development
1. **Vercel CI integration rate limit**
   - Observed status: `Deployment rate limited — retry in 24 hours`.
   - This is an external provider limit, not a source-code test failure. No deployment was attempted.
   - Owner/BARQ Brain action: after the cooldown, inspect the Vercel integration/project rate-limit and build logs; verify the correct project/team is connected and retry only a non-production Preview check. Do not promote or deploy production.
2. **Cloudflare account/zone visibility**
   - Previously recorded SentinelX integrations `barq-admin-runtime`, `barq-cloudflare-main`, and `barq-cloudflare-preview` did not expose the required account zones; one token was rejected for permissions.
   - The Cloudflare Workers Build check has repeatedly failed while GitHub exposes only a dashboard/build ID, not actionable provider logs.
   - Owner/BARQ Brain action: reconnect the correct Cloudflare account integration in the protected integration UI; grant the minimum read/build permissions needed for the intended Preview project; confirm the preview zone/account is visible; then inspect the exact build logs. Never paste API tokens or secrets into chat. Do not change DNS, production workers, production D1, or deploy production during diagnosis.
3. **Preview acceptance unavailable**
   - Isolated Preview verification remains pending until the provider integration and isolated resources can be inspected.
   - Owner/BARQ Brain action: establish separate Preview Worker + D1 + queue resources and synthetic fixtures, then run the acceptance list in section B above. Never point Preview tests at production.
4. **Physical Android device acceptance**
   - No APK was packaged and no real-device acceptance was performed in this slice.
   - Owner/BARQ Brain action at the agreed device-test stage: install only an explicitly approved test build on the target phone, verify sign-in/navigation/offline recovery/performance, and return logs without exposing secrets.

### Next engineering actions
- Recheck PR #11 head and run the targeted mobile workflow on the corrected overview screen.
- Add focused tests for the platform overview's successful aggregate rendering and API error state where the test harness can safely mock the authenticated API.
- Continue offline Phase 7 read-only diagnostics and Phase 5/6 acceptance work without waiting for provider access.
- Keep PR #11 draft/open. No APK, merge, deployment, migration, production data mutation, or destructive action is authorized.


## Latest continuation — 2026-11-28

- Diagnosed the failed mobile test on `f21c258`: the signed-out owner prompt was rendered twice. Removed the redundant second widget in `56ac5c9`. The fix has not yet been declared verified.
- Continued Phase 7 read-only platform work: overview now performs an Admin D1 `SELECT 1` probe and reports database probe state, AI binding configuration presence (not AI service reachability), and runtime mode. The mobile overview presents these indicators only after authenticated data is loaded.
- Added regression assertions that signed-out users do not see totals or unverified health indicators.
- Latest recorded source SHA before this handoff update: `2291b4dd40407a4ef78d4e0b92990ef51add4640`. A fresh BARQ Admin Quality run was queued for this SHA; exact-head CI results for the later health-indicator changes are still pending. The earlier run on `7078e111` passed Admin Quality, auth tests, and bundle diagnostics, but its mobile job was cancelled when the newer commit arrived.
- Vercel's external status remains `Deployment rate limited — retry in 24 hours`. This is recorded for the owner and BARQ Brain; continue code/tests offline.
- Cloudflare integration/account zone visibility and isolated Preview access remain recorded external blockers. BARQ Brain/owner should reconnect the correct least-privilege Cloudflare integration, inspect provider build logs, and establish separate Preview resources when available. No credentials should be pasted into chat.
- No APK was packaged, no merge/deploy occurred, and no production resource was changed.


## Exact-head verification update — 2026-11-28, commit 8bf614588765900d63ac4b96ac92eca032ec33ff

- Backend tests: **passed** — run `46096630671`.
- Admin Quality: **passed** — run `46096630702`, job `140829356566`; Worker syntax, Admin unit tests, isolated schema/audit immutability, BARQ D1 schema coexistence, workspace/task concurrency, read-only Preview preflight, and isolated Preview template checks all completed successfully.
- Admin Mobile Quality: formatter, Flutter analysis, and Flutter widget tests: **passed** on this exact SHA. Android SDK/NDK setup and Gradle setup also passed.
- Android AppAuth merged-manifest validation: **in progress** at the latest poll. Kotlin compilation has not started yet. Do not claim Android platform acceptance until both remaining steps finish successfully.
- The mobile widget test was updated to assert the actual signed-out privacy explanation and ensure aggregate totals/health indicators remain hidden before owner authentication.
- PR #11 remains Draft/open. No APK packaging, merge, deployment, production migration, production data mutation, or destructive action was performed.

## Phase status clarification

- Phase 5 acceptance remains open; knowledge indexing freshness/coverage, citations, conflict handling, injection resistance, and project isolation still require evidence.
- Phase 6 remains in progress; isolated Preview and end-to-end repair acceptance remain outstanding.
- The owner explicitly approved **preparatory/partial Phase 7 implementation in parallel** with Phases 5 and 6. This does not close either earlier phase and does not authorize declaring Phase 7 formally started/accepted ahead of those gates.
- BARQ consumer app remains in Phase 9 real-device testing.


## Latest continuation — overview request race protection (2026-11-28)

- Commit `2961e559e663cbaf81d712f8b08d6fa8718c2fcf` adds a request-generation guard to the platform overview loader. If refreshes overlap, only the newest request may update the displayed overview, error, or loading state.
- If the owner session is absent, the overview snapshot is cleared before showing the owner-login prompt. A stale in-flight request cannot repopulate the signed-out screen.
- This mirrors the existing stale-response protections on Users and Groups. The change is source-level only until exact-HEAD Flutter tests pass.
- The previous run on `1dff2bb42e107a17994cdeeec453dfb42e937840` completed Backend tests and Admin Quality successfully. Flutter formatter, analysis and widget tests passed; the mobile job was superseded during AppAuth manifest validation, and Kotlin compilation was skipped. Android validation remains open.
- Exact-head workflows for `2961e559e663cbaf81d712f8b08d6fa8718c2fcf` were not yet visible at the last poll. Do not claim tests passed for this new code until fresh exact-head evidence is available.
- PR #11 remains Draft/open and unmerged. No APK, merge, deployment, migration, production data access/change, or destructive action was performed.


## Mobile source integrity repair — 2026-11-28

- Exact-head run on `f681002a94798ba38e7e3b15931e6dcd420c6910`: Backend tests passed and Admin Quality passed. Admin Mobile Quality failed at the Dart formatter before analysis/tests/Android checks could run.
- The mobile job log exposed multiple parser errors caused by duplicated/truncated Dart source fragments in `admin/mobile/lib/main.dart`, including stray `), '');` boundaries and repeated method bodies. This was a source-integrity problem, not an Android SDK or AppAuth failure.
- Reconstructed the file from its single app/class declaration, the latest owner-session invalidation helpers, and the most recent complete state-class implementation. Confirmed the saved file has 3,000 lines, 13 imports, one `_AdminHomePageState` declaration, one `_load()` method, one auth-header getter, and one definition each for the request invalidation/clear helpers.
- Repair commit: `31983b2b6fc8bddb0e222df0e527d3d49633f883`. GitHub read-back confirms the reconstructed source is saved. Exact-head CI has not yet appeared; **no Flutter formatter/analyzer/widget-test or Android AppAuth/Kotlin pass is claimed for this repair yet**.
- Next: wait for and inspect exact-head mobile CI. If parsing succeeds, continue through Flutter tests, AppAuth manifest validation, and Kotlin compilation. Do not package an APK.
- PR #11 remains Draft/open and unmerged. No production deployment, migration, data mutation, or destructive action was performed.


## Exact-head verification — 2026-11-28, commit 22dfa2aed3aeddeb8307a3cf198bff91f6723904

- Backend tests: **passed** — run `46153567709`.
- BARQ Worker Bundle Diagnostics: **passed** — run `46153563501`.
- BARQ Admin Quality: **passed** — run `46153567713`; both `admin-quality` and `admin-mobile-quality` jobs completed successfully. The Admin job passed Worker syntax, unit tests, isolated schema/audit checks, D1 coexistence, task concurrency, and read-only Preview safety checks.
- Admin mobile job on this exact SHA: Flutter dependency resolution, Dart formatter, Flutter analysis, widget tests, Android SDK/NDK setup, Gradle setup, AppAuth merged-manifest validation, and Kotlin debug compilation all **passed**. Kotlin compilation did not package an APK.
- The latest code change on this SHA is a regression assertion for the stable `503 user_unavailable` response when the user-detail lookup/audit path fails. Backend and Admin unit checks passed on the exact SHA.
- PR #11 remains Draft/open and unmerged. No APK packaging, Preview deployment, production deployment, migration, production data mutation, or destructive action was performed.

## Current phase-six acceptance state

- Source/CI coverage for platform Users and Groups, privacy allowlists, owner authentication, read-only access, and failure responses is passing on the exact current SHA.
- Knowledge project-scope and prompt-injection unit tests are present and passing within Admin Quality. Full source freshness/reconciliation, semantic rename matching, and end-to-end retrieval acceptance still need additional evidence.
- Dead-letter recovery unit tests cover unavailable database, missing runtime bindings, and malformed payload behavior. This is not an end-to-end incident repair demonstration.
- Isolated live Preview acceptance remains blocked by Cloudflare account/zone visibility and missing actionable provider build logs. Keep it pending; do not point tests at production.
- The complete Android source/CI validation now passes through Kotlin compilation, but no APK was built and no physical-device test was performed.
- Phase 6 remains **in progress**. Do not close it until the remaining knowledge acceptance and isolated Preview/repair gates are satisfied.


## Exact-head verification update — 2026-11-28, commit c604f8a2b2c5c9c408c23466cfde54dd1f2382d0

- Backend tests: **passed** — run `46157387154`, job `auth-tests`; syntax checks, auth tests, migration SQL checks, existing-schema compatibility, read-receipt and private-conversation safety checks all completed successfully.
- BARQ Admin Quality: **passed** — run `46157387149`; both `admin-quality` and `admin-mobile-quality` completed successfully. Admin unit tests, isolated schema/audit checks, D1 coexistence, task concurrency, read-only Preview safety and isolated Preview template checks passed.
- Admin mobile exact-head checks: Flutter dependency resolution, Dart formatter, Flutter analysis, widget tests, Android SDK/NDK setup, Gradle setup, AppAuth merged-manifest validation, and Kotlin debug compilation all **passed**. Kotlin compilation did not package an APK.
- BARQ Worker Bundle Diagnostics: **passed** — run `46157383269`; Worker bundle build and generated-bundle verification completed without deployment.
- A second Admin Quality run `46157383298` also completed successfully, including the mobile job.
- This verifies source/CI only. It does not establish Cloudflare live Preview acceptance, physical-device acceptance, or end-to-end incident repair. Knowledge reconciliation/freshness and semantic rename matching remain open.
- PR #11 remains Draft/open and unmerged. No APK packaging, Preview deployment, production deployment, migration, production data mutation, or destructive action was performed.


## Follow-up verification checkpoint — 2026-11-28, reconciliation coverage fix

- Commit: `84e721b6a941c077f4c9dbaa19319c5af44cb049`.
- Fixed a reconciliation blind spot: existing repository blobs larger than the ingestion size limit are now retained in the current repository path set and reported separately as `skippedCurrentFiles` with reason `oversized_file`. They are no longer misclassified as missing/deleted sources.
- Such files remain in `notYetIndexed`, so `chunkCompletenessVerified` remains false until they are handled; no indexed knowledge is deleted or overwritten.
- Added a regression test proving oversized existing files are not reported in `missingFromRepository`, are explicitly reported as skipped, and do not result in destructive changes.
- Exact-head CI on this commit: Backend tests passed; BARQ Admin Quality passed; Admin Mobile Quality passed. Mobile CI completed Flutter dependency resolution, formatter, analysis, Flutter tests, Android SDK/NDK setup, AppAuth wiring validation, and debug Kotlin compilation without packaging an APK.
- These are CI/source-level results only. Cloudflare/Vercel Preview acceptance and physical-device acceptance remain pending. PR #11 remains Draft/open/unmerged; no APK or production deployment was performed.


## Follow-up verification checkpoint — 2026-11-28, BARQ Brain provenance and freshness metadata

- Commit `bffaf14c2b9333c64a85fcd532ef2562752e3a7a`: Backend tests passed; BARQ Admin Quality passed, including Admin Mobile Quality (Flutter dependency resolution, formatter, analysis, widget tests, Android SDK/NDK, AppAuth wiring, and Kotlin debug compilation). No APK was packaged.
- Added a single source-reference builder returning exact indexed path, immutable source revision, title, source type, ingestion timestamp, and `freshness: unknown`. Missing provenance fields are explicitly marked unknown rather than silently omitted.
- Follow-up commit `a0a03654fbf64d3b77ebcd75573de46f4527ca2b`: the untrusted JSON evidence supplied to BARQ Brain now carries the same explicit `freshness: unknown` marker and uses the same unknown fallback for absent source revisions. The prompt continues to state that ingestion time is not proof of current source freshness.
- Added regression assertions that prompt-injection evidence preserves source revision/type/indexed timestamp and explicitly remains freshness-unknown.
- Exact-head CI for `a0a03654...` was queued/pending at handoff update time (Backend run `46177216497`; BARQ Admin Quality run `46177216499`). Do not claim these latest changes passed until both workflows and all jobs finish successfully.
- Earlier exact-head verification on `bffaf14...` passed both workflows, including the full Admin mobile job. This does not substitute for the latest SHA.
- Remaining Phase 5/6 gaps: authoritative freshness reconciliation against the exact repository tree/revision, semantic/immutable rename confirmation, requirement-vs-code-vs-test evidence reconciliation, isolated live Preview, end-to-end incident repair, and physical-device acceptance.
- PR #11 remains Draft/open and unmerged. No APK, Preview deployment, production deployment, migration, or production data mutation was performed.

## Exact-head continuation — 2026-11-30, freshness reconciliation

- Current code head: `edf34b8ff2ab4ed31654409fd138f43a7330d80d`.
- Added an explicit reconciliation result: `freshness` is `unknown` without a verified exact repository snapshot, `incomplete` when any current file/chunk is not fully indexed, and `fresh` only when the exact commit/tree snapshot is complete and all eligible current paths have complete chunk coverage.
- Added `authoritativeFreshnessVerified` so consumers can distinguish authoritative freshness from ordinary chunk completeness.
- Added tests for no snapshot, exact complete commit/tree, mixed-revision chunks, and missing/unknown source revisions. Unknown or stale chunks remain visible in `notYetIndexed`; they cannot make the repository appear fresh.
- Exact-head evidence on `edf34b8ff2ab4ed31654409fd138f43a7330d80d`:
  - Backend tests: **passed** — run `46446471152`.
  - BARQ Worker Bundle Diagnostics: **passed** — run `46446457935`.
  - Admin Quality job: **passed** in runs `46446471053` and `46446457951`.
  - Admin Mobile Quality: **still running** in both runs at the latest check; Android setup/test steps had not completed. Do not claim full mobile CI yet.
- Phase 5 still needs full conflict reconciliation and exact retrieval/citation acceptance across both project scopes.
- Phase 6 still needs isolated live Preview and an end-to-end synthetic incident repair demonstration. Physical-device acceptance remains pending.
- Phase 7 preparation remains limited to the existing read-only platform overview and health indicators; formal phase transition is not declared.
- PR #11 remains Draft/open and unmerged. No APK, deployment, migration, production data mutation, or destructive action was performed.


## Phase 7 blocker handoff — 2026-11-30

The owner asked that any Phase 7 work blocked by external access, permissions, or device actions be assigned explicitly to the owner and BARQ Brain, while ChatGPT continues independent source/test work. This handoff supplements (does not replace) the Phase 5/6 responsibilities above.

### Current Phase 7 engineering checkpoint

- Added owner-authenticated `GET /v1/platform/health` with an actual Admin D1 `SELECT 1` probe, correlation ID, and audited result.
- AI and task-queue binding presence is labeled `configured_unverified`; neither is falsely reported healthy. Deployment remains `unknown` until a trusted provider status is available.
- Added Arabic RTL service diagnostics and a manual health-check action, hidden unless an owner session exists.
- Health diagnostics fail closed with `503 platform_health_audit_unavailable` if the audit event cannot be persisted.
- Added static regression assertions for owner-only routing, no private/secret fields, evidence-level statuses, and audit-failure behavior.
- Commit `a1f53f08b6dd1de3d9b7e280382cbd9b11bbf03a` fixes the Dart formatter differences found in mobile run `46483958621`. The preceding run's backend tests passed (`46483958640`) and Admin Worker job passed (`admin-quality` in `46483958621`), but mobile stopped at formatter before analyzer/widget/AppAuth/Kotlin. The formatter correction and new audit-failure assertion require fresh exact-head CI; do not mark them verified yet.

### Owner + BARQ Brain tasks — external prerequisites

1. **Restore Cloudflare account/zone and build-log visibility**
   - Owner: open the protected Cloudflare integration connection UI and reconnect the account that owns the intended BARQ Admin Preview resources, granting only the minimum read/build/preview permissions.
   - BARQ Brain: after reconnection, verify that the correct account and intended Preview zone are visible; retrieve the actual Cloudflare build log for the failing check/build ID rather than guessing from a generic failed status; report the first causal error and a minimal fix.
   - If the integration still reports no zones, stop and give the owner exact UI steps to repair the connection. Never request or accept API tokens/secrets in chat.
   - No DNS edits, production Worker changes, production D1 access/writes, or production deployment.

2. **Provide dedicated Preview configuration through protected GitHub Environment settings**
   - Owner: ensure the `barq-admin-preview` GitHub Environment is configured using the protected settings UI, not chat. Required entries currently referenced by the preflight are secret `CLOUDFLARE_API_TOKEN` and variables `CLOUDFLARE_ACCOUNT_ID`, `ADMIN_D1_DATABASE_ID`, `BARQ_GOOGLE_OIDC_CLIENT_ID`, `BARQ_ADMIN_OWNER_EMAIL`, and exact `BARQ_ADMIN_ALLOWED_ORIGIN`.
   - Owner/BARQ Brain: verify that the D1 ID resolves specifically to `barq-admin-preview` and that queues `barq-admin-preview-tasks` and `barq-admin-preview-dlq` exist. Do not point Preview to production IDs or reuse production secrets.
   - ChatGPT: after the owner confirms the protected settings are in place, run only the existing read-only Preview preflight first. Do not create paid resources, apply migrations, or deploy a Worker without separate explicit approval.

3. **Vercel integration rate-limit recovery, only if it recurs**
   - Owner/BARQ Brain: after any stated cooldown, inspect the connected Vercel project/team and provider logs. Distinguish a rate limit from a source/test failure.
   - ChatGPT: continue GitHub CI and offline tests while provider status is pending/limited. Do not retry repeatedly, promote, or deploy production.

4. **Real-device acceptance (later, only after code/CI and owner authorization)**
   - Owner: make the target Android device available and approve the specific test build before installation.
   - BARQ Brain: guide/execute the agreed test checklist where supported and capture sanitized evidence for sign-in, navigation, service diagnostics, session expiry, network recovery, and performance.
   - No APK packaging or distribution is authorized by this handoff.

### Independent work that ChatGPT continues

- Finish exact-head Backend/Admin Mobile CI for the health-diagnostics slice and fix only evidenced failures.
- Add source-backed, read-only incident references and deployment/build indicators only where a trusted provider API/check is available; otherwise display `unknown`.
- Keep Phase 7 UI/API read-only until each mutating capability has a written policy, exact preview, approval, audit and rollback tests.
- Preserve existing BARQ Admin and BARQ features; do not merge PR #11, create APKs, or deploy production.
