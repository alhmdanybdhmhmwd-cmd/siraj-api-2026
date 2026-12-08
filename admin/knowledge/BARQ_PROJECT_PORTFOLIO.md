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

- Draft PR #58 head before this documentation refresh: `d55af3f65ae472b81e29bce3bb63b04d90e982f4`; base: `feat/barq-railway-ops-2026-12-06`. The PR remains open, draft, and unmerged; it is not deployed.
- Backend tests on the head commit: run `48170004557` (pull_request) — SUCCESS; push run `48169994479` — SUCCESS.
- BARQ Admin Quality on the head commit: run `48170003800` — SUCCESS. All five jobs completed successfully: `phase10-security-regressions`, `phase10-recovery-regressions`, `phase10-isolation-regressions`, `admin-mobile-quality`, and `admin-quality`.
- The Admin mobile CI validated Flutter analysis/tests, Android manifest validation, and Kotlin source compilation. It did not package an APK and is not a physical-device acceptance test.
- Vercel Preview check on the PR head: SUCCESS. This is Preview validation only, not a Railway deployment or production release.
- Product separation is implemented in the assistant context and retrieval filters: BARQ and BARQ_ADMIN remain separate scopes; only `BARQ_OWNER_CONTEXT.md` and `BARQ_PROJECT_PORTFOLIO.md` are shared. The worker unit tests cover the path classifier and SQL filters for both project scopes.
- Task records persist `project_key` and `project_phase`; task execution uses the task's pinned project/phase. Task listing exposes project ownership and filtering. Approval records persist project ownership; approvals linked to explicitly assigned legacy tasks inherit that project.
- Migration `0024_task_project_ownership.sql` preserves historical records as `UNASSIGNED` rather than guessing. Eligible legacy task assignment is audited. Admin mobile task/approval models display project ownership, and offline drafts preserve project scope.
- **Knowledge ingestion is not yet proven live:** the repository indexer supports immutable-revision ingestion and reconciliation, and the portfolio document is eligible for indexing. However, no successful ingestion/reconciliation report or live database retrieval evidence for this exact head was available in this verification. The runbook has been aligned with the two shared paths; do not claim the portfolio file is already indexed or retrieved.
- Evidence boundaries: CI success proves only the tested commit/workflows; Vercel Preview is not Railway; no Railway deploy, APK build, phone test, or owner acceptance was performed.
- Remaining gates before calling item 5 complete: verify the shared portfolio source is ingested at the current immutable revision and retrieved under both BARQ and BARQ_ADMIN scopes; verify stale/old knowledge cannot override newer owner decisions; then obtain owner review/approval. Do not merge, deploy, or build an APK without the owner's separate authorization.
