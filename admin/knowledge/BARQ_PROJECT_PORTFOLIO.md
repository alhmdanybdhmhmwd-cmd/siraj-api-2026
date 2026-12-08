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

- Draft PR #58 latest tested code head: `7d4b8e0ad5d87c3c159023e0ef356fed62f34c5d`; base: `feat/barq-railway-ops-2026-12-06`. The PR remains open, draft, and unmerged.
- Backend tests on this head: pull_request run `48173238148` — SUCCESS; push run `48173218171` — SUCCESS.
- BARQ Admin Quality on this head: pull_request run `48173238021` — SUCCESS. All five jobs passed: `admin-quality`, `admin-mobile-quality`, `phase10-isolation-regressions`, `phase10-security-regressions`, and `phase10-recovery-regressions`.
- Admin mobile CI on this head passed Dart formatting, `flutter analyze`, `flutter test`, Android owner-login manifest validation, and Kotlin source compilation. It deliberately did not package an APK and is not a physical-device acceptance test.
- Vercel status on this head is FAILURE because the Preview provider returned a build-rate-limit/upgrade response. No Preview deployment is claimed from this check.
- Project separation is implemented in assistant context and knowledge retrieval: BARQ and BARQ_ADMIN remain distinct scopes; only `BARQ_OWNER_CONTEXT.md` and `BARQ_PROJECT_PORTFOLIO.md` are shared. The worker tests cover the shared path classifier and SQL filters for both projects. The indexing runbook now names both shared references explicitly.
- The mobile workspace card now exposes a project/phase selector. It saves through the versioned, audited `PATCH /v1/workspace` route; the server accepts only BARQ or BARQ_ADMIN. API snake_case/camelCase workspace fields are normalized consistently before task creation and legacy assignment.
- Task records persist `project_key` and `project_phase`; task execution retrieves knowledge using the task's pinned project and phase. Online and offline task creation preserve the phase. Offline drafts for a different currently selected project remain queued instead of being sent to the wrong project. Idempotency matching includes the pinned phase.
- Task listing exposes project ownership/filtering. Approval records persist project ownership; approvals linked to explicitly assigned legacy tasks inherit that project. Migration `0024_task_project_ownership.sql` preserves historical records as `UNASSIGNED`; eligible legacy assignment is audited. Admin mobile task/approval models display project ownership.
- A regression test confirms `BARQ_PROJECT_PORTFOLIO.md` is eligible for immutable-revision repository ingestion and chunk creation. This proves source eligibility only, **not live ingestion**.
- **Knowledge ingestion/retrieval remains unverified live:** no successful ingestion/reconciliation report or live database evidence for this exact revision was available. Do not claim the portfolio file is already indexed or retrieved under both scopes.
- Evidence boundaries: CI success proves the tested code and test workflows only. No Railway deployment, APK build, physical-phone test, live knowledge reconciliation, or owner acceptance was performed.
- Remaining gates before calling item 5 complete: run ingestion/reconciliation at the current immutable repository revision; verify the shared portfolio source is retrievable under both BARQ and BARQ_ADMIN while private Admin/consumer sources remain isolated; verify stale notes cannot override newer owner decisions; resolve the Vercel Preview rate-limit status if Preview evidence is needed; then obtain owner review/approval. Do not merge, deploy, or build an APK without separate owner authorization.
