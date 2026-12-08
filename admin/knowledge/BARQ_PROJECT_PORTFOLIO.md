# BARQ Project Portfolio Ledger

Last owner-context reconciliation: 2026-12-09

This is the canonical project-boundary and status-recording guide for BARQ Brain. It supplements, and where dated owner decisions conflict it supersedes, older project notes. It is not proof that a feature is implemented.

## Product registry

| Key | Product | Identity and responsibility |
|---|---|---|
| `BARQ` | برق — BARQ | Consumer messaging application. |
| `BARQ_ADMIN` | BARQ Admin | Management application for the owner. |
| — | SPARK — سبارك | Stories feature inside BARQ only; never a separate app identity. |
| — | BARQ Brain | The single assistant and guardian inside BARQ Admin; never split into separate agents/apps. |

BARQ and BARQ Admin are distinct products and must retain separate feature ownership, logical authorization/data boundaries, roadmap status, and evidence. The owner requires one shared GitHub repository and one Railway service for both. Sharing infrastructure does not authorize mixing their data or permissions.

## Roadmaps — never combine

### BARQ
- Owner-approved plan: 12 phases.
- Last owner-confirmed phase in the current project context: **Phase 9 — real-phone testing**.
- Do not treat older notes claiming Phase 12 as the current BARQ phase as authoritative.

### BARQ Admin
- Separate roadmap: Stage 0 through Stage 12.
- `admin-foundation` is a workspace label, not a numbered stage.
- Last recorded Stage 12 acceptance state: **started, not accepted**. Re-check current source/CI/Preview and owner acceptance before updating.

### BARQ Brain capability requirements
- Seven-item capability list is separate from both product roadmaps.
- **Item 5 = management of the two projects**: distinct product identity, separate roadmaps/status ledgers, correct task/evidence attribution, preservation of decisions/features, and conflict/staleness handling.
- Item 5 is not Phase 5 of BARQ, Stage 5 of BARQ Admin, or a phase transition.

## Infrastructure and repository boundaries
- Repository: `alhmdanybdhmhmwd-cmd/siraj-api-2026`.
- Railway project/service remains the existing shared BARQ Preview / BARQ API arrangement.
- Linked Railway branch remains `feat/barq-railway-ops-2026-12-06`; do not retarget it.
- Keep application routes, authorization, database tables, and data access logically scoped to the correct product.
- Do not change Railway variables, secrets, service configuration, database contents, or production without explicit approval.

## Required status ledger fields

Every material task, defect, source, test, CI run, deployment, and approval must be attributed to exactly one project key (`BARQ` or `BARQ_ADMIN`), unless the work genuinely spans both, in which case record both explicitly and explain the relationship.

Record:
1. Project key and work-item/phase identifier.
2. Owner requirement/decision and date, including accepted/rejected/postponed/superseded state.
3. Source path and immutable commit SHA.
4. Test name/scope and CI run ID/conclusion.
5. Deployment ID/environment and observed health, if applicable.
6. Physical-device test evidence and owner acceptance as separate gates.
7. Observation date, freshness status, blockers, and next safe step.

## Evidence rules
- A requirement is not implementation proof.
- A source file is not test proof.
- A passing test proves only its tested scope and revision.
- A successful deployment or health check does not prove correct app behavior.
- CI, Preview deployment, real-device testing, and owner acceptance are distinct gates.
- Never transfer phase numbers, status, defects, test results, deployments, or approvals between projects.
- Old notes remain historical. Prefer a newer explicit owner decision; if no clear supersession exists, report the conflict as unresolved rather than guessing.
- Never store secrets, tokens, signing material, or unnecessary personal data in this ledger.

## Capability item 5 implementation checkpoint — 2026-12-09 (latest verified)

- Draft PR #58 latest code head: `78b5ccefb99a323297abbc1ec073c8d7fb06243b`; base branch `feat/barq-railway-ops-2026-12-06` at `de8f10823908eb2ea67fdbdef058ad204a8f11a6`. PR remains open, draft, and unmerged.
- Backend tests for this exact head: run `48181023602` — SUCCESS.
- BARQ Admin Quality for this exact head: run `48181023577`. Jobs `admin-quality`, `phase10-isolation-regressions`, `phase10-recovery-regressions`, and `phase10-security-regressions` — SUCCESS.
- `admin-mobile-quality` in run `48181023577` is still IN_PROGRESS. Dart dependency resolution, analysis, mobile tests, Android setup, and Flutter-pinned NDK installation have passed; Android owner-login platform wiring validation is still running. Kotlin compilation has not yet completed. Do not report mobile CI as passed until the job concludes successfully.
- The legacy Cloudflare Workers Builds check on this head is FAILURE (check `147883974527`). Cloudflare is not the selected Preview deployment path; treat this as an unresolved legacy integration check, not evidence of a Railway deployment or a successful production build. Do not return the service to Cloudflare or deploy through it.
- Project separation is represented in the assistant context and knowledge retrieval: BARQ and BARQ_ADMIN remain distinct scopes; only `BARQ_OWNER_CONTEXT.md` and `BARQ_PROJECT_PORTFOLIO.md` are shared. Tests cover the shared path classifier, SQL retrieval filters, and cross-project source exclusion.
- The mobile workspace exposes project/phase selection through the versioned, audited workspace route. Tasks persist project ownership and phase; execution uses the task's pinned project/phase. Online/offline task creation preserves ownership; drafts for another selected project remain queued rather than being sent to the wrong project. Task idempotency includes project and phase.
- Task listing and Admin mobile models expose project ownership. Approval records persist ownership; linked approvals inherit an explicitly assigned task's project. Migration `0024_task_project_ownership.sql` leaves historical records `UNASSIGNED` unless an auditable assignment is established.
- BARQ's last owner-confirmed roadmap position remains Phase 9 — real-phone testing. BARQ Admin's Stage 12 acceptance remains started, not accepted. These are separate roadmaps; capability Item 5 is neither product's Phase/Stage 5.
- The regression test confirms the shared portfolio file is eligible for immutable-revision repository ingestion and chunk creation. This proves source eligibility only, **not live ingestion or retrieval**.
- **Live knowledge ingestion/retrieval remains unverified:** no successful ingestion/reconciliation report or live database evidence for this exact revision is available. Verify retrieval of the shared portfolio source under both BARQ and BARQ_ADMIN while private sources remain isolated; verify stale notes cannot override newer owner decisions.
- Evidence boundaries: passing CI proves only the tested code and scope. The current Railway Preview deployment remains on an older commit and has not been retargeted to this PR. No Railway deployment, APK build, physical-phone test, live knowledge reconciliation, or owner acceptance has been performed.
- Remaining gates before Item 5 can be called complete: finish Android CI; reconcile and test live knowledge indexing/retrieval on the exact revision in an isolated Preview; validate stale/conflicting decision handling; resolve or explicitly waive the legacy Cloudflare check as non-applicable; then obtain owner review/acceptance. Do not merge, deploy, change service configuration/secrets/data, or build an APK without separate owner authorization.
