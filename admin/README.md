# BARQ Admin foundation

This directory is a separate Admin service boundary. It is not part of the BARQ consumer API and has no production binding.

## Current foundation

- Owner-scoped workspace bootstrap.
- Task creation/listing with validated 8–128 character idempotency keys; reusing a key with a different title, description, or priority is rejected instead of silently returning the earlier task.
- Durable task states, server Queue consumer, lease-based task claiming, bounded retries, server-side BARQ Brain draft generation, and optimistic checkpoint versions. The Preview Queue is configured for one message per delivery. The dead-letter consumer now fences active leases, waits for a live worker to finish, and automatically requeues an abandoned task after lease expiry when the Admin task Queue and AI binding are available; if either runtime binding is temporarily absent, it keeps the task recoverable and retries instead of incorrectly marking it failed. Tasks are marked failed only after the configured retry policy reaches its terminal path or the workspace is no longer available. The shared BARQ Worker now forwards only explicitly named Admin task/dead-letter queues to the Admin consumer.
- Append-only audit events enforced by SQLite triggers.
- Explicit approval records in the schema.
- Google OpenID Connect identity exchange using Authorization Code + PKCE in the native client; the Worker verifies Google RS256 signatures, issuer, audience, verified email, exact owner subject, expiry, and one-time nonce use.
- Short-lived Admin access JWTs bound to a server-side device session; opaque refresh tokens are stored only as SHA-256 hashes and rotated on every use; a hash history distinguishes a genuine replay from an arbitrary invalid token, so random bad tokens cannot revoke an owner session.
- Owner device inventory, per-device revocation, global session revocation, refresh replay detection, and append-only security audit events.
- Persistent cross-conversation recall is implemented in source on the current draft: prior owner-scoped chat messages are searched by relevance within the selected BARQ or BARQ Admin project, with conversation/message IDs and timestamps supplied as historical evidence. Existing messages are preserved by an additive migration that also raises the stored chat-message ceiling from 12,000 to 36,000 characters. This remains unmerged and requires the separately approved additive migration before live use; legacy messages are deliberately marked `UNASSIGNED` rather than guessed into either product. A curated decision ledger with explicit accepted/rejected/postponed/superseded records and full-source indexing coverage remains follow-on work.
- A structured owner decision ledger is now implemented in source on the current draft. It stores only unambiguous explicit owner signals (accepted, rejected, postponed, superseded), links each record to its source conversation/message, and scopes retrieval to the selected BARQ or BARQ Admin workspace project. It does not infer approval from assistant text, and it does not authorize merge, deployment, production schema changes, secret changes, or destructive operations. Migration 0026 is additive and still requires the separately approved Preview/production migration gate.
- Versioned project knowledge ingestion API and guarded GitHub repository indexing for Markdown, source code, Android manifests/Gradle files, SQL migrations, CI workflows, and project scripts. Indexing now requires an explicit exact owner-approved repository allowlist; each run records a resolved commit SHA and supports resumable batches. Phase 2 is explicitly owner-authorized; the assistant is instructed to distinguish accepted/rejected/postponed decisions, cite exact source paths/revisions, report missing coverage, and treat indexed content as untrusted reference data.
- BARQ Brain's required destination is a dual-product development workspace: it must be able to inspect, plan, edit, test, and build both the BARQ consumer app and BARQ Admin itself, including safe self-development of Admin. Repository editing/build execution is a staged capability and is not represented as live until the isolated-branch tools, CI integration, and approval controls are implemented and tested.
- Owner roadmap decision: defer consumer registration and news features to the final roadmap phase; they are excluded from current Phase 1 closeout and Phase 2 knowledge work. Admin owner authentication remains separate.
- Unit tests and isolated SQLite schema checks.

## Development roadmap

- Phase 2 knowledge and project understanding: still in progress; the selected target is the existing BARQ Worker and D1 database through `/admin/*`. Live indexing and retrieval remain blocked until the owner separately approves the additive production migrations and the Admin owner-authentication configuration is safely provisioned and verified. The isolated Preview harness is optional, not a prerequisite for the selected shared-runtime path. See `knowledge/PHASE2_SCOPE.md`.
- Phase 3 safe development tools: architecture and safety contract started. Heavy repository work and builds are designed to run server-side/CI, not on the owner's phone. No GitHub write runner or autonomous repository-edit capability is claimed live yet. See `knowledge/PHASE3_SCOPE.md`.

## Phase 7 preparation — BARQ platform management

Phase 7 preparation has started alongside the outstanding Phase 5/6 acceptance work. A read-only, owner-authenticated platform overview now provides aggregate user/group totals and an Arabic RTL Admin destination. It does not expose personal records or private content, does not cache totals locally, and does not mutate BARQ data. Scope, work packages, safety rules, and acceptance gates are documented in `knowledge/PHASE7_PLATFORM_MANAGEMENT_SCOPE.md`. This is source-level work only; live Preview and device acceptance remain pending.

## Shared BARQ runtime integration (implemented in source; not deployed)

The owner selected the existing BARQ backend as the runtime for BARQ Admin: the same Cloudflare Worker and existing BARQ D1 database. The integration is now wired in source: `src/src/index.js` delegates `/admin/*` requests to `admin/shared_runtime.js`, which maps the existing `DB` and `AI` bindings to the Admin handler. The adapter deliberately does not fall back to a separate `ADMIN_DB`. This is not a live deployment or proof that Admin migrations and owner credentials are configured.

The safe integration shape is:

A separate GitHub Actions diagnostic (`.github/workflows/barq-worker-bundle-diagnostics.yml`) runs Wrangler's `deploy --dry-run` against the root Worker configuration. It checks bundling without Cloudflare credentials and never publishes a Worker. This is a local/CI build diagnostic, not proof of a live Cloudflare deployment.

- Mount the Admin handler inside the existing BARQ Worker under a dedicated `/admin/v1/*` route prefix. Do not expose the Admin API on the consumer app's existing routes.
- Pass the existing Worker D1 binding to the Admin handler as its database adapter (`DB` to `ADMIN_DB`) and reuse the existing Workers AI binding through an explicit Admin adapter. Do not add a second database binding to a different production Worker.
- Keep all Admin-owned tables, indexes, and triggers namespaced with `admin_`. Admin migrations must be additive and must never alter, rename, or delete BARQ consumer tables.
- Preserve the separate Google OIDC owner allowlist, device/session revocation, audit trail, and exact Admin-origin CORS checks. Sharing infrastructure does not share user permissions.
- If durable background execution is enabled, provision a dedicated Admin Queue producer/consumer for Admin tasks; it does not require a second Worker or D1 database.

The Admin quality workflow applies the checked-in BARQ production migration set and Admin migrations together in an in-memory SQLite compatibility test. Shared-runtime unit tests verify DB/AI binding mapping, route-prefix isolation, health routing, and Admin preflight handling. These checks prove source-level compatibility only; they do not inspect or modify live `siraj-db`, validate real Google OIDC, or prove live indexing/retrieval. Applying Admin migrations to production and deploying the updated BARQ Worker remain separate approval-gated actions. The isolated Preview template below is an optional non-production harness, not the selected runtime target.

## Isolated Preview harness bindings (not the shared target)

The following bindings apply only when running the standalone Admin Preview Worker as an optional sandbox. The selected shared-runtime target instead imports the Admin handler into the existing BARQ Worker and maps its existing `DB` and `AI` bindings to `ADMIN_DB` and `ADMIN_AI`; it does not require a second Worker or D1 database. The shared Worker still requires separate Admin owner-authentication secrets/variables and an exact Admin origin. A dedicated Admin Queue remains optional until durable background task execution is enabled.

The standalone Preview Worker requires:

- `ADMIN_DB`: a dedicated Admin Preview D1 database (never the BARQ production D1).
- `ADMIN_TASK_QUEUE`: a dedicated Cloudflare Queue for durable background tasks.
- `ADMIN_AI`: a server-side Workers AI binding used by BARQ Brain for analysis and draft generation.
- `BARQ_ADMIN_JWT_SECRET`: a server-side HS256 secret of at least 32 characters.
- `BARQ_GOOGLE_OIDC_CLIENT_ID`: the Google OAuth client ID registered for the native BARQ Admin Android app.
- `BARQ_ADMIN_OWNER_SUBJECT`: the exact Google OIDC `sub` of the one permitted owner; do not use an email address as the primary identity key.
- `BARQ_ADMIN_OWNER_EMAIL`: the exact verified Google email allowed to administer this workspace. Optionally pin `BARQ_ADMIN_OWNER_SUBJECT` after first enrollment.
- `BARQ_ADMIN_ALLOWED_ORIGIN`: the exact Admin client origin; no wildcard origin is supported.

A non-production configuration template is provided at `wrangler.toml.example`. From the `admin/` directory:

1. Create the isolated D1 database: `npx wrangler d1 create barq-admin-preview`. Copy the returned database ID into the template's `database_id`.
2. Create both queues: `npx wrangler queues create barq-admin-preview-tasks` and `npx wrangler queues create barq-admin-preview-dlq`.
3. Copy `wrangler.toml.example` to `wrangler.toml` and replace every placeholder, including the exact allowed client origin, Google client ID, verified owner email, and D1 ID. Never use a BARQ consumer-production resource ID.
4. When using the guarded Preview workflow, a fresh 256-bit JWT signing secret is generated ephemerally inside the job and piped directly to Cloudflare with `wrangler secret put`; it is not stored as a GitHub variable, committed, printed, or embedded in the APK. Each Preview redeploy rotates this signing secret and invalidates already-issued access JWTs; the app can obtain a fresh access token through its still-valid refresh session. For manual deployment, enter a fresh secret interactively with `npx wrangler secret put BARQ_ADMIN_JWT_SECRET`.
5. Apply only the Admin migrations to the dedicated database: `npx wrangler d1 migrations apply barq-admin-preview --remote`.
6. Review the final bindings and resource IDs, then deploy the Preview Worker with `npx wrangler deploy`. Verify `/health` and confirm the auth exchange is unavailable until owner configuration is correct.

The template is intentionally not deployable until real dedicated resource identifiers and owner configuration are supplied; no resources or secrets have been created by committing this template.

The mobile app performs Google Authorization Code + PKCE using AppAuth and sends the Google ID token plus its OIDC nonce to `POST /v1/auth/exchange`. Configure `BARQ_GOOGLE_OIDC_CLIENT_ID`, the exact verified `BARQ_ADMIN_OWNER_EMAIL`, and a 32+ character server-only `BARQ_ADMIN_JWT_SECRET`. Optionally pin the Google subject in `BARQ_ADMIN_OWNER_SUBJECT` after first enrollment. The Worker validates the token against Google signing keys and the configured client ID, then issues a 10-minute Admin access token and a 30-day rotating opaque refresh token. Every API request checks the associated session and device are still active. Refresh-token replay revokes that session. Google client IDs are public identifiers; `BARQ_ADMIN_JWT_SECRET` remains server-only and must never be embedded in an APK. Sign-in exchanges are limited to five attempts per minute per source IP and refreshes to ten per minute per session; these are short-window abuse controls, not daily quotas. Do not deploy until Google credentials, the exact owner email, dedicated Preview resources, key rotation, and rate limiting are configured and reviewed.

## API surface

- `GET /health`
- `POST /v1/auth/exchange`, `POST /v1/auth/refresh`, `POST /v1/auth/logout`
- `GET /v1/devices`, `DELETE /v1/devices/:id`, `POST /v1/devices/revoke-all`
- `GET /v1/workspace`
- `GET /v1/tasks`
- `POST /v1/tasks` (supports `X-Idempotency-Key`)
- `POST /v1/tasks/:id/checkpoints` (requires `expectedVersion`)
- `PATCH /v1/tasks/:id/status` (validated state transitions)
- `PATCH /v1/workspace` (optimistic project/phase position sync)
- `GET /v1/approvals`, `POST /v1/approvals`, `PATCH /v1/approvals/:id` (owner-reviewed action previews)
- `GET /v1/knowledge`, `POST /v1/knowledge`, `GET /v1/knowledge/:id` (versioned project source index)
- `GET /v1/brain/conversations`, `POST /v1/brain/chat`, `GET /v1/brain/conversations/:id/messages` (owner-scoped persistent assistant conversations with source references)
- `POST /v1/brain/vision` (owner-provided JPEG/PNG/WebP image analysis; no application-imposed request-count quota)
- `POST /v1/brain/generate-image` (prompt-to-JPEG generation through Workers AI; no application-imposed request-count quota)
- `GET /v1/audit` (latest append-only audit events)

Image handling is deliberately transient: image-analysis and image-generation payloads are not stored in Admin D1. There are no daily, per-minute, or lifetime request-count caps imposed by the application for image analysis or image generation. Requests remain subject to the configured AI provider's availability, account-level service limits, and technical payload-size validation; these are not usage-count quotas. The image-generation endpoint validates the model response as canonical JPEG base64, enforces an 8 MiB output ceiling, and records only audit metadata (model, byte count, and prompt length). The mobile app previews generated output and opens the platform share sheet; it does not deliver images automatically or retain a permanent image gallery. Real generation requires the dedicated Preview `ADMIN_AI` binding and any model terms acceptance required by Cloudflare.

The checkpoint API stores step input/output references, completed step, next action, and monotonically increasing version. Clients must reload after a version conflict rather than overwrite a newer checkpoint. BARQ Brain retrieves relevant indexed sources using bounded multilingual terms, searches title/path/content rather than only the newest 200 records, ranks title and path evidence above body matches, and instructs the model to cite only supplied numbered sources with exact paths/revisions. The GitHub indexer reads an explicit repository ref, supports source types, chunks long files, skips sensitive paths and likely secret content, and posts versioned chunks to the Admin API. It now includes Android XML/Gradle/Kotlin build files and Python/shell CI tooling in its safe file allowlist. The indexer reports eligible, processed, skipped, remaining, and complete counts instead of silently implying full coverage when the 300-file run cap is reached. Its `skippedByReason` report distinguishes unsafe paths, sensitive paths/names, hidden files, unsupported extensions, invalid sizes, oversized files, unreadable blobs, empty/binary content, and detected secret patterns; these defensive checks do not guarantee detection of every possible secret. It supports resumable alphabetical batches through `BARQ_ADMIN_GITHUB_START_AFTER`; use the returned `nextStartAfter` value for the next run until `complete` is true, and set `BARQ_ADMIN_GITHUB_REF` to the exact returned `resumeRef` (immutable commit SHA) on every resumed batch. A branch or moving tag is rejected for resumed runs so one index cannot silently combine different repository revisions. Re-running a failed batch against the same commit is safe because knowledge records are upserted by workspace, repository-qualified source path, and revision. GitHub and Admin API reads/writes retry transient network, HTTP 429, and 5xx failures up to three times; permanent 4xx responses fail without retry. A failed knowledge write reports the immutable revision and starting cursor so the exact batch can be replayed safely. The indexer also screens common GitHub, AWS, Slack, Google, Stripe, JWT, and private-key patterns; this is a defensive filter, not a guarantee that every possible secret format is detected. Source paths are repository-qualified to avoid collisions. Indexing has not yet been run against a configured Admin Preview environment; repository coverage and freshness remain unverified until then.

## Still incomplete

- The Google OIDC exchange, Admin session issuance, refresh rotation, logout, device listing, and revocation routes are implemented and covered by unit/schema checks. They have **not** yet been exercised against the shared BARQ Worker with configured Admin owner secrets and an authorized Admin origin, or on a physical Android device. The Admin migrations have not been applied to live `siraj-db`.
- The mobile client includes Google OIDC login, secure token storage, refresh handling, logout, and a device-management dialog. Android callback behavior still needs a real signed build/device acceptance test.
- Dedicated Admin Queue producer/consumer bindings and queue resources are not yet configured or verified on the shared Worker. The code now supports explicit queue-name routing, lease renewal every four minutes, ownership-fenced completion, delayed dead-letter handling, and automatic requeue after an expired worker lease when the required Queue and AI bindings exist. Until those bindings are provisioned and a live Preview crash/recovery drill passes, server-side recovery is implemented in source but not operationally verified. Queue-depth/age alerting and a dead-letter monitoring dashboard remain outstanding.
- BARQ Brain supports persistent owner-scoped chat history and source-referenced replies in addition to durable task drafts/checkpoints. It does not autonomously modify repositories or deploy services. Chat requires the dedicated Preview `ADMIN_AI` binding and the new `0007_brain_conversations.sql` migration. Push notifications, signing-key rotation procedures, concurrency-focused refresh tests, and the growth workspace remain follow-on work.

No production data or services are changed by this foundation. On PR head `1de03ec7439d3b9781f4bbb25b087300c4d92e20`, Backend tests (`45720245906`) and BARQ Admin Quality (`45720245873`) completed successfully. The BARQ Admin mobile quality run (`45720245873` associated mobile job `139578164849`) passed dependency resolution, formatting, analysis, Flutter tests, Android SDK/NDK setup, AppAuth wiring, and Kotlin debug compilation; it did not package an APK. The separate Vercel check reported a build-rate-limit failure (`upgradeToPro=build-rate-limit`), which is a hosting quota limitation rather than a passing deployment. These CI results do not prove live Google sign-in, production D1 migration, live indexing/retrieval, or real-device acceptance.

### Latest verified CI — commit `0cff8cfa885c45faf5dfd7605571e8450c9a4c4e`

- Backend authentication and migration-compatibility workflow (`45724760184`) completed successfully.
- BARQ Admin Quality (`45724760123`) completed successfully: Worker syntax, Admin unit tests, isolated Admin schema and audit immutability, coexistence with the BARQ D1 schema (offline only), workspace/task idempotency and checkpoint concurrency, and isolated Cloudflare Preview template checks all passed.
- BARQ Admin mobile quality in the same run (`45724760123`) completed successfully: Flutter dependency resolution, formatter, `flutter analyze` (no issues), Flutter tests, Android SDK/NDK setup, AppAuth wiring, and Android debug Kotlin compilation all passed. Gradle reported `BUILD SUCCESSFUL`. The workflow intentionally did not package an APK.
- The independent Wrangler bundle diagnostic (`45724753887`) completed successfully using Wrangler 4.168.0. `deploy --dry-run` produced a 381.84 KiB Worker bundle (71.20 KiB gzip) and resolved the configured `siraj-db`, Workers AI, and `TIGRIS_BUCKET` bindings. This validates source bundling only; it does not deploy or verify live Cloudflare resources.
- Cloudflare Workers Builds still reports failure for build `c0e84cad-6580-46e3-9b08-16269e3ca4e1`. The GitHub check exposes the build identifier but no actionable failure log or annotations, so the underlying remote-build failure remains undiagnosed. Do not treat the successful dry-run as a repair of this separate Cloudflare check.
- Vercel's PR bot later reported a Ready Preview deployment for the tested `0cff8cfa` revision at `https://siraj-api-2026-git-barq-admin-foundation-2026-11-23-siraj-01fc.vercel.app`. Earlier deployment attempts on the PR had hit the free-plan daily deployment limit (`api-deployments-free-per-day`); the Ready result supersedes those earlier attempts for `0cff8cfa`. The documentation-only follow-up revision `ba920f7` has not yet been independently confirmed as a newly deployed Preview.
- No APK was packaged, no physical-device acceptance is claimed, and live Google OIDC, live D1 migration, live indexing/retrieval, and real Cloudflare resource access remain unverified.
- No Worker deployment, production D1 migration, PR merge, or production data change was performed.

## Flutter owner app (initial client shell)

The Flutter sources are formatted with the repository formatter; CI enforces `dart format --output=none --set-exit-if-changed` before analysis and tests. The temporary formatter workflow has been removed after dependency-aware formatting.

The independent Flutter client is under `admin/mobile`. It includes an Arabic RTL owner dashboard, task list, approvals view, secure token storage, cached workspace/task/approval snapshots, and a local outbox for tasks created while offline. The outbox synchronizes with the server on the next successful app refresh/resume.

Important offline boundary: a task created while the phone has no connection remains a local draft until it can reach the Admin API. Once a task has been accepted by the server queue, its analysis/drafting work runs server-side and can continue while the phone is offline. The owner sign-in flow uses Google OIDC Authorization Code + PKCE. The mobile device-management dialog and corresponding API routes are implemented; end-to-end Android callback and live session-revocation behavior remain to be tested against configured Preview resources.

## Owner requirement: complete BARQ project understanding for BARQ Brain (Phase 2)

The owner requires BARQ Brain to become a broad, project-aware engineering assistant for the separate BARQ Admin app. It must understand the BARQ product and its development history well enough for the owner to continue building BARQ together with the assistant, rather than behaving as a generic chatbot.

This is an explicit Phase 2 acceptance requirement. The owner explicitly authorized Phase 2 on 2026-11-24; repository indexing, project analysis, and BARQ Brain implementation are now in progress. The earlier Phase 1-only restriction is superseded. Do not claim complete project understanding until configured sources have actually been indexed and coverage/freshness checks pass.

When Phase 2 is authorized, the knowledge system must progressively cover and keep current:

- Product identity, purpose, global audience, product vision, user journeys, and the distinction between BARQ (the messaging app), SPARK (its stories/status feature), BARQ Admin (the management app), and BARQ Brain (the Admin assistant).
- The agreed roadmap, phase boundaries, completed and pending work, owner-approved decisions, changed or rejected ideas, and constraints that must not be reintroduced.
- Every major BARQ feature and its behavior, UI flows, interactions, permissions, dependencies, and relationships to other features.
- All authorized project repositories and relevant branches, source files, commits, pull requests, issues, release notes, and configuration. Repository scope must be explicit and owner-approved.
- System architecture, Android/mobile structure, backend services, Workers, databases and migrations, APIs/contracts, authentication, notifications, storage, deployment environments, and third-party integrations.
- Known and historical defects, error evidence, root-cause hypotheses, attempted fixes, test outcomes, regressions, operational incidents, and unresolved risks.
- CI workflows, unit/integration/device tests, build results, deployment/health evidence, and the exact revision each result applies to.

Knowledge must be source-backed and revision-aware: retain source path or record ID, repository/ref/commit or other revision, observed time, and ingestion status. Distinguish verified facts from assumptions and outdated material; surface conflicts instead of silently choosing one. Preserve an owner decision/history ledger so a later conversation does not erase or contradict earlier approved requirements. Refresh changed sources incrementally, detect removals/renames, and show what has not yet been indexed. Retrieve relevant material across sources for each task and cite the source and revision in answers.

Phase 2 acceptance must include a coverage report, freshness/staleness indicators, source citations, tests for retrieval and conflicting decisions, and a demonstration that BARQ Brain can explain the product architecture, roadmap, feature behavior, known problems, and next authorized work without inventing missing facts. Do not claim it knows "everything" until the configured sources have actually been indexed and coverage has been measured. Keep secrets, personal user data, and production credentials out of the knowledge index.

## Owner requirement: always-on BARQ monitoring and safe self-repair (future phase)

The owner explicitly requires BARQ Admin to monitor the BARQ service independently of the owner's phone and internet connection. This is a required future capability, not a feature currently deployed or claimed as operational.

The implementation must run from continuously available server-side monitoring and background workers, collect service health and authorized error/diagnostic signals, detect incidents, correlate them with recent changes, and create a durable incident/task record. For eligible code or configuration faults, BARQ Brain may prepare and apply a repair in an isolated branch or preview environment, run focused and regression tests, and retry within bounded limits. It must retain an audit trail and report the incident, attempted repair, test evidence, and outcome when the owner reconnects.

Autonomous repair must not mean unrestricted production access. Production deployment, destructive data changes, secret or permission changes, paid actions, and public communications remain approval-gated. Where a safe repair cannot be verified, the system must stop, preserve evidence, and request owner review rather than guess. The phone is a notification and control surface; monitoring and accepted server-side work must not depend on the phone remaining online. Work created offline on the phone remains a local draft until synchronized.

This requirement belongs to the later durable-operation and end-to-end lifecycle phases. The owner has authorized Phase 2 project understanding and knowledge indexing. Phase 1 secure-foundation closeout continues in parallel. Autonomous repository repair, editing, merging, production deployment, and durable independent operation remain outside Phase 2 and require later phase authorization.
