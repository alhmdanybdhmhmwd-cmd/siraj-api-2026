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

## Capability item 5 implementation checkpoint — 2026-12-09 (reconciled after merge and Preview deploy)

- PR #58 is **merged**, not draft: https://github.com/alhmdanybdhmhmwd-cmd/siraj-api-2026/pull/58. Merge commit: `2df1479194471ae5f7b9ecaf9931f6be3451c1ec`; merged head: `6b0168bec0f455a05ada8891c441f7820566639c`; target branch: `feat/barq-railway-ops-2026-12-06`.
- Backend tests and BARQ Admin Quality completed successfully for the merged PR. The PR checks covered backend tests, admin quality, phase 10 isolation/recovery/security regressions, and Admin mobile quality. The legacy Cloudflare Workers Builds check failed; Cloudflare is not the selected Preview path and this failure is not a Railway deployment failure.
- Railway Preview deployment `599cd967-cd2a-4f0a-8463-65baf4b3b52c` is **SUCCESS** on merge commit `2df1479...`. The existing `BARQ API` service is Online with one running replica, zero crashed replicas, zero active warnings/criticals, and no recent failed deployments at the latest environment check. This is Preview only; no production deployment or APK was made.
- The current Railway route is `https://barq-api-preview.up.railway.app/admin/v1/knowledge`: the shared BARQ router strips the `/admin` prefix and dispatches to the Admin worker, whose knowledge collection route is `/v1/knowledge`.
- **Live knowledge indexing/retrieval is still unverified.** Railway recorded zero requests to `/admin/v1/knowledge` in the checked seven-day window. No successful ingestion batch, reconciliation report, or live cross-project retrieval evidence exists for the merged revision.
- The existing indexer is `admin/ingest_github_repo.mjs` and runs as a local/controlled Node command. It requires the exact repository, immutable ref, explicit allowlist, a GitHub token, Admin API URL, and owner token as protected environment variables. The corresponding `BARQ_ADMIN_GITHUB_REPOSITORY`, `BARQ_ADMIN_GITHUB_ALLOWED_REPOSITORIES`, `BARQ_ADMIN_GITHUB_REF`, `BARQ_ADMIN_GITHUB_TOKEN`, `BARQ_ADMIN_API_URL`, and `BARQ_ADMIN_OWNER_TOKEN` variables were absent from Railway Preview at the latest configuration inspection; no secrets were printed, added, or changed.
- Do **not** reuse the existing Guardian GitHub Device Flow as an indexing credential without redesign: its verifier explicitly requires repository `push` permission, while indexing must use read-only repository access. A least-privilege GitHub App installation or read-only credential flow is still required.
- The shared Admin schema/migrations and owner token state have not been proven live for this capability. Do not run migrations, write knowledge rows, alter shared database contents, or change production configuration as part of this checkpoint.
- Project separation remains implemented in source and covered by automated regressions: only `BARQ_OWNER_CONTEXT.md` and `BARQ_PROJECT_PORTFOLIO.md` are shared; BARQ-only and Admin-only source paths remain isolated. Automated tests do not substitute for live retrieval acceptance.
- Roadmap boundaries remain unchanged: BARQ Phase 9 — real-phone testing; BARQ Admin Stage 12 — started, not accepted. Capability Item 5 is neither roadmap's Phase/Stage 5.
- Remaining gates: establish least-privilege read-only GitHub access without exposing secrets in chat; verify Preview Admin authentication and migration readiness without touching production; run bounded indexing and full reconciliation on an immutable revision; test shared portfolio retrieval under both project selections and prove private-source exclusion and stale/conflicting-decision handling; then obtain owner acceptance.
- Evidence boundaries: source + CI + successful Preview deployment are verified. Live knowledge coverage, live retrieval isolation, physical-device acceptance, and owner acceptance are not verified.
