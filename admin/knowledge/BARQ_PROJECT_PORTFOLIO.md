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

## Capability item 5 implementation checkpoint — 2026-12-09 (reconciled)

- PR #58 is **merged** into `feat/barq-railway-ops-2026-12-06` at merge commit `2df1479194471ae5f7b9ecaf9931f6be3451c1ec`. Its Railway Preview deployment succeeded; the observed BARQ API service was Online and health checks returned HTTP 200. This proves deployment/service health only.
- Backend tests for the merged checkpoint `2df1479194471ae5f7b9ecaf9931f6be3451c1ec`: GitHub Actions run `48193422806` — SUCCESS.
- PR #59 (`fix/item5-portfolio-live-checkpoint-2026-12-09`, head `30ee434468f6b626b42886bf8824077faff5bfb4`) remains an open Draft documentation update. It is not merged.
- PR #60 (`feat/barq-brain-full-repair-write-2026-12-09`, head `7ee9cef032a096b50cce788296aa1e10652a0dbc`) remains an open Draft for expanded guarded repair across BARQ and BARQ Admin. Backend tests passed on that head (run `48193011563`), but BARQ Admin Quality failed (run `48193025692`). Do not call the full repair path verified until the failed quality job is diagnosed and rerun successfully.
- Project separation is represented in assistant context and knowledge retrieval: BARQ and BARQ_ADMIN remain distinct scopes; only `BARQ_OWNER_CONTEXT.md` and `BARQ_PROJECT_PORTFOLIO.md` are shared. Tests cover the shared path classifier, SQL retrieval filters, and cross-project source exclusion.
- Tasks persist project ownership and phase; execution uses the task's pinned project/phase. Task idempotency includes project and phase. Historical tasks remain `UNASSIGNED` unless an auditable assignment is established.
- The regression test confirms the shared portfolio file is eligible for immutable-revision repository ingestion and chunk creation. This proves source eligibility only, **not live ingestion or retrieval**.
- **Live knowledge ingestion/retrieval remains unverified:** no successful ingestion/reconciliation report or live database evidence for the merged/current revision is available. Verify retrieval of the shared portfolio source under both BARQ and BARQ_ADMIN while private sources remain isolated; verify stale notes cannot override newer owner decisions.
- Evidence boundaries: passing CI proves only the tested code and scope. The current Railway Preview deployment is on the merged PR #58 checkpoint; PR #60 is not deployed. No live knowledge reconciliation, APK build, physical-phone test, or owner acceptance has been performed for the open repair work.
- Remaining gates before Item 5 can be called complete: verify live knowledge indexing/retrieval isolation and freshness in an isolated Preview; diagnose and pass PR #60 BARQ Admin Quality; then obtain owner review/acceptance. Do not merge, deploy, change service configuration/secrets/data, or build an APK without separate owner authorization.
