# BARQ Admin — Phase 7 capability registry

Status: **initial inventory recorded; not an operational certification**  
Working branch: `barq-admin-foundation-2026-11-23`  
Scope: read-only inventory of capabilities already present in the repository. This document does not grant permission to invoke, enable, disable, deploy, or mutate any capability.

## Evidence labels

- **source_present** — implementation exists in the inspected source tree.
- **ci_verified** — the named automated checks passed for the exact recorded commit.
- **live_unverified** — live service, Preview, production integration, or physical-device behavior has not been demonstrated.
- **owner_approval_required** — the action must remain behind a specific owner approval even after implementation and testing.

A source file or passing unit test is not evidence of live availability. Missing evidence must remain unknown, not be represented as healthy.

## Inventory

| Capability | Evidence in source | Current classification | Boundary / remaining evidence |
|---|---|---|---|
| Owner sign-in and session security | `admin/auth.js`, owner-authenticated Worker routes, mobile secure session client | source_present; CI checks apply per recorded run | Live Google OIDC and real-device sign-in remain unverified |
| Workspace, tasks, checkpoints, approvals | `admin/worker.js`, Admin schema and mobile screens | source_present | Live shared D1 and queue execution remain unverified |
| BARQ Brain conversations and knowledge retrieval | `admin/worker.js`, knowledge indexer and source-reference helpers | source_present | Live indexing freshness, model reachability, and real retrieval acceptance remain open under Phase 5/6 |
| Platform overview | `GET /v1/platform/overview` in `admin/worker.js`; Arabic RTL overview in `admin/mobile/lib/main.dart` | source_present; backend tests included in Admin Quality | Preview and physical-device behavior unverified; AI binding flag indicates configuration only |
| Platform user directory | `GET /v1/platform/users` and user detail route | source_present; read-only and allowlisted | Live Preview verification unverified; no account mutation controls |
| Platform group directory | `GET /v1/platform/groups` | source_present; read-only and paginated | Live Preview verification unverified; no membership or group mutation controls |
| Activity/audit feed | `GET /v1/audit`; bounded search and pagination | source_present; exact-head Admin Quality passed on `90c0e7b1d344899b6e36fa5693b07f951dbc32c9` | Android AppAuth/Kotlin validation still running at inventory time; live Preview unverified |
| Server task queue and dead-letter recovery | queue handlers in `admin/worker.js` and recovery tests | source_present; included in Admin Quality test suite | Isolated live end-to-end incident repair remains unverified |
| BARQ runtime database and media | existing root `wrangler.toml` declares D1 binding `DB`, AI binding `AI`, and Tigris bucket variable | configuration source present | This inventory does not inspect or reveal secret values and does not establish current binding health |
| Separate Admin Preview template | `admin/wrangler.toml.example` declares dedicated `ADMIN_DB`, queue bindings, and `ADMIN_AI` placeholders | template present only | It contains placeholders; no Preview resources or credentials are certified as configured |
| Platform configuration inventory | `GET /v1/platform/configuration` in `admin/worker.js`; Arabic RTL rendering in `admin/mobile/lib/main.dart`; source facts in root `wrangler.toml` and Admin Preview example | source_present; Admin Quality passed on `400a41ee9b51ba9a816fe29ce3a743a633b9c4d7` | Runtime Preview values and physical-device behavior remain unverified; API returns presence flags only, never secret values |
| Service health diagnostics | `GET /v1/platform/health` in `admin/worker.js`; Arabic RTL diagnostics in `admin/mobile/lib/main.dart` | source_present; exact-head Backend and Admin Quality passed on `3aeb6504371c1797be7e37b4fbfbbbe72e0e4620` (runs `46484427585`, `46484427779`) | Only Admin D1 is actively probed; AI/queue are configured-only and deployment remains unknown until a trusted provider is connected; live Preview/device unverified |
| Release and production operations | approval validation exists in Admin Worker | approval gate source present | No deployment, merge, production mutation, or secret rotation is authorized by this registry |

## Safe configuration facts observed

The repository's root `wrangler.toml` declares:
- Worker name: `siraj-api`.
- D1 binding name: `DB` (database identifier intentionally omitted from this inventory).
- AI binding name: `AI`.
- Non-secret media bucket variable name: `TIGRIS_BUCKET`.
- A scheduled trigger every 15 minutes.

The Admin Preview example declares separate placeholder bindings for `ADMIN_DB`, `ADMIN_TASK_QUEUE`, and `ADMIN_AI`. It explicitly warns not to point Preview at BARQ production resources. These are configuration declarations, not proof that the Preview environment exists or is connected.

## Rules for future registry changes

1. Add a capability only with a concrete source path or external evidence reference.
2. Record the exact commit SHA and CI run IDs for every CI claim.
3. Separate source implementation, automated test, live Preview, production, and physical-device evidence.
4. Never list secret values, tokens, private keys, owner identifiers, or personal data.
5. Keep all platform controls read-only until a separate policy defines authorization, confirmation preview, audit, recovery, and owner approval.
6. Do not mark Phase 7 complete until all acceptance gates in `PHASE7_PLATFORM_MANAGEMENT_SCOPE.md` have evidence, including isolated Preview and physical-device verification.


## Configuration inventory implementation update

- Added owner-authenticated `GET /v1/platform/configuration`, audited as `platform.configuration.viewed`.
- Returns only presence booleans for Admin DB, AI, task queue, media bucket variable, owner identity, and signing-secret configuration, plus runtime mode. It does not expose the values of any secrets or identifiers.
- The Arabic RTL platform screen loads and displays this inventory and clears it when owner session data is invalidated.
- Backend/Admin Quality and Worker bundle checks are recorded in `PHASE7_PLATFORM_MANAGEMENT_SCOPE.md`; Flutter verification remains pending after a formatter-only failure was corrected.


## Service health diagnostics update

- Added owner-only, audited health diagnostics with a correlation ID.
- Database status comes from a live `SELECT 1` probe; AI and queue are never marked healthy based on binding presence; deployment remains unknown without provider evidence.
- New source/test changes are awaiting exact-head CI; no live service health is certified.


## External blocker ownership

- Cloudflare integration/zone visibility and provider build-log diagnosis are assigned to the owner + BARQ Brain in `PHASE6_OWNER_HANDOFF.md`.
- Dedicated isolated Preview GitHub Environment configuration is assigned to the owner; BARQ Brain verifies D1/queue separation. No credentials belong in chat.
- Vercel cooldown inspection, if it recurs, is assigned to the owner + BARQ Brain.
- Physical-device acceptance is assigned for the later owner-approved test stage.
- ChatGPT continues independent code and CI work; no production or release action is authorized.


## Exact-head verification — 2026-11-30

- PR #11 head `3aeb6504371c1797be7e37b4fbfbbbe72e0e4620`.
- Backend tests passed: run `46484427585`.
- BARQ Admin Quality passed: run `46484427779`, both `admin-quality` and `admin-mobile-quality`.
- Mobile checks passed through Flutter tests, AppAuth wiring validation, and Kotlin debug-source compilation. No APK was packaged.
- Health audit fail-closed behavior and the final Dart formatter correction are included in this exact-head verification.
- Live Preview, trusted deployment-provider status, synthetic end-to-end incident repair, and physical-device acceptance remain **live_unverified** or blocked by owner prerequisites.
- This CI evidence does not close Phase 5/6 or authorize merge, APK packaging, Preview deployment, or production operations.


## Read-only incident feed — source added, verification pending

- `GET /v1/platform/incidents` reads only workspace-scoped dead-letter/recovery audit events, groups latest state per task, limits the scan to 100 records, and writes an audit event for each listing.
- The endpoint does not expose payloads or raw errors and does not perform repair or mutation.
- Added Arabic RTL owner-gated mobile incident history UI with loading/empty/error states and manual refresh. Signed-out widget coverage asserts no incident details or refresh action are exposed.
- UI and widget changes are source_present; exact-head CI is pending. Do not classify as ci_verified yet.
- Live Preview, queue reachability, end-to-end repair/recovery, and physical-device evidence remain unverified.
