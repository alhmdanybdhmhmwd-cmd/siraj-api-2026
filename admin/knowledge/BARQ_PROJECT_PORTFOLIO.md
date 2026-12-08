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

## Review checkpoint — 2026-12-09
- PR #58 is the Draft implementation review for capability item 5.
- The first CI attempt found one incorrect assertion in the new test; the test is being corrected. No passing CI acceptance is claimed yet.
- PR #58 is not merged or deployed. No APK is authorized in this work batch.

## Capability item 5 implementation checkpoint — 2026-12-09 (current)

- Draft PR #58 head: `034f3bba9fec20f089801f6872bf933719027443`; based on `feat/barq-railway-ops-2026-12-06`. Not merged and not deployed.
- The portfolio control is injected into BARQ Brain's system context, while the shared owner portfolio document is explicitly classified as shared knowledge for both project scopes. Project-specific Admin and BARQ sources remain isolated in retrieval.
- Knowledge citations now include `projectScope` so the assistant can identify BARQ, BARQ_ADMIN, or shared evidence.
- Task records now persist `project_key` and `project_phase`; task execution retrieves knowledge using the task's pinned project/phase rather than whichever project is selected later. Task listing exposes project ownership and supports a project filter.
- Approval records persist project ownership. Approvals linked to an unassigned legacy task inherit its project when that task is explicitly assigned.
- Migration `0024_task_project_ownership.sql` preserves historical tasks and approvals as `UNASSIGNED` rather than guessing. The owner can assign eligible legacy tasks from the Admin task list; the assignment is audited.
- BARQ Admin mobile task and approval models display project ownership. Offline outbox drafts retain their project; old drafts without a known project remain unassigned until selected.
- Verification on head `034f3bba9fec20f089801f6872bf933719027443`:
  - Backend tests run `48168882399`: SUCCESS.
  - BARQ Admin Quality run `48168882405`: SUCCESS, including Admin unit/schema tests, isolation/security/recovery regressions, Flutter analyze/tests, Android manifest validation, and Kotlin source compilation.
  - The Android workflow compiled Kotlin sources without packaging an APK.
  - Vercel Preview check: SUCCESS; this is preview validation only, not a Railway deployment or production release.
- The earlier failed CI assertions were corrected and superseded by the successful runs above. Do not present those historical failures as current blockers.
- Remaining gate: owner review/approval to merge PR #58. No merge, Railway deployment, production change, phone test, or APK build was performed.

