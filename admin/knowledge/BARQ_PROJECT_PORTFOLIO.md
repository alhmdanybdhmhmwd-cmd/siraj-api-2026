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


## Latest owner-approved continuity checkpoint — 2026-12-21

This dated addendum records the current working position. It does not supersede the separate BARQ and BARQ Admin roadmap rules above.

### Current workstream
- Active product: **BARQ Admin / BARQ Brain**. The current request is to improve Brain's natural response quality, broad problem-solving, independent selection of safe next steps, reliable website links, durable recall of owner agreements, and exact work-position reporting.
- Preserve all existing Admin pages, settings, integrations, capabilities, and dependencies. The owner explicitly cancelled the earlier proposal to remove pages/features for app-size reduction: **do not delete or simplify away any existing feature**.
- Continue from the GitHub source and verified checkpoints; do not ask the owner to restate recorded requirements.
- The owner wants to perform the real-device test personally. CI or source inspection is not physical-device acceptance.

### GitHub checkpoints
- Repository: `alhmdanybdhmhmwd-cmd/siraj-api-2026`.
- Working foundation branch: `feat/barq-admin-performance-smoothness-2026-12-10`.
- PR #70 is merged into that development branch (not a production release): https://github.com/alhmdanybdhmhmwd-cmd/siraj-api-2026/pull/70. Merge commit: `a2d3c731a93147d79082c734c3b77ea2c3086b3a`.
- PR #71, `fix(admin): improve BARQ Brain chat responsiveness and Markdown`, remains **open and draft**: https://github.com/alhmdanybdhmhmwd-cmd/siraj-api-2026/pull/71. Head at last check: `62f5c9f1e51c1d8ddd40ad8ae98ab93e73b66d5b`. It includes Markdown rendering, constrained composer sizing, keyboard-aware layout, and a 32,000-character request validation limit. CI and physical-device overflow verification are not accepted as complete.
- PR #72, `feat(brain): strengthen conversation continuity and context memory`, is a separate **open draft** based on PR #71's branch: https://github.com/alhmdanybdhmhmwd-cmd/siraj-api-2026/pull/72. Its latest recorded PR head is `cfc15aeeca9256c7ddeeb489e02f3184bbb8e521` (2026-12-21). It increases the persisted chat-history fetch from 12 to 40 messages and selects up to 24 user/assistant turns within a bounded 60,000-character total / 4,000-character per-message context. It adds response instructions for agreement continuity, evidence-based status, and safe descriptive Markdown links, plus a history-budget regression test. Automated checks were not yet visible at the last check.
- PR #72 now includes source-level **cross-conversation recall**: it retrieves relevant prior messages only from the selected product scope, excludes the active conversation, carries message/conversation IDs and timestamps as historical evidence, and stores each new turn with its current product/phase. Migration `0025_brain_cross_conversation_memory.sql` preserves existing messages, marks their product scope `UNASSIGNED` rather than guessing, and raises the message storage ceiling from 12,000 to 36,000 characters. This is still an unmerged draft and is not live until the separately approved additive migration is applied. A curated decision ledger with explicit accepted/rejected/postponed/superseded states, full repository indexing/coverage, and live web search are not yet implemented or verified.
- No APK was built, no real-device test was performed, no production deployment occurred, and neither PR #71 nor #72 was merged.

### BARQ Brain capability acceptance requirements from the owner
1. Respond naturally and helpfully, with clear explanations and practical outcomes rather than robotic templates.
2. Use broad model knowledge, diagnose issues, compare viable options, and choose a safe/reversible best next step without repeatedly asking for details already recorded.
3. Provide descriptive clickable website links when a reliable URL is known; never fabricate links or claim live search when no search evidence exists. A real live-search integration remains a separate requirement.
4. Retain long-term owner decisions and project context across conversations, including accepted/rejected/postponed/superseded status and dates.
5. Review relevant prior conversations and canonical project records before answering continuity questions. State the exact product, roadmap phase/stage or separate capability item, work item, branch, commit, PR, tests, blockers, and next action.
6. Maintain distinct BARQ and BARQ Admin roadmaps and source/evidence scopes. Never confuse a BARQ phase, an Admin stage, and one of the seven BARQ Brain capability items.
7. Use source revisions, timestamps, CI/deployment evidence, and owner approvals to resolve stale or conflicting context. If evidence is missing, say so rather than guessing.
8. Preserve every existing feature. Safe autonomy may inspect and change isolated non-production branches and run authorized tests; merge, production deploy, destructive data changes, secrets/permissions, paid actions, and release artifacts remain action-specific owner approval gates.

### Next implementation and verification sequence
1. Complete and inspect PR #72's bounded history logic and automated checks; fix any test or CI failures on its isolated branch.
2. Complete and verify the new cross-conversation recall tests, including product isolation, legacy-history preservation, long-message storage, and conflict handling. Then add a curated decision ledger with explicit accepted/rejected/postponed/superseded states and source provenance; do not rely on an unbounded prompt or treat every old message as a current instruction.
3. Reconcile the project portfolio/owner context from the latest dated owner decisions and GitHub evidence, then verify indexing and retrieval coverage for both project selections.
4. Add a real web-search capability for current facts and verified source links, with clear source presentation and network/provider failure handling.
5. Verify the chat layout and long-message behavior on the owner's physical phone when the owner tests it.

### Approval boundary
The owner has authorized continued development and testing in isolated branches. This does **not** authorize merging PR #71 or #72, changing their base branches, deploying production, modifying production data/secrets, or delivering an APK. Obtain explicit action-specific approval before any such step.


### Follow-up verification checkpoint — 2026-12-21
- PR #72 added migration `0025_brain_cross_conversation_memory.sql`, product-scoped retrieval from prior owner-scoped conversations, message-level project/phase snapshots, and an expanded 36,000-character message storage ceiling. Existing messages migrate unchanged and remain `UNASSIGNED` until their product scope can be established from reliable evidence.
- PR #72 also enables safe HTTP/HTTPS Markdown link opening in BARQ Admin's Brain chat view; it rejects other schemes and URLs containing embedded user-info credentials.
- Backend CI previously exposed three regressions while iterating: stale Gemini timeout expectations, malformed new memory test syntax, and hard-coded migration count 24. The test expectation and migration count were updated; the latest run on `cfc15aeeca9256c7ddeeb489e02f3184bbb8e521` is pending/in progress at the last check. Do not report green until it completes.
- An isolated SQLite execution verified that migration 0025 preserves legacy rows, passes foreign-key checks, and accepts 14,000-character message content. This local schema check does not replace GitHub CI or live database verification.
