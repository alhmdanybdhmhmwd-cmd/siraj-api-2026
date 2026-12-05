# BARQ Guardian: one-time GitHub linking

The intended owner flow is GitHub App Device Flow. The owner must never paste a GitHub token, OAuth token, or private key into BARQ Admin or chat.

## Required App configuration (once the Admin Preview runtime exists)

Create a GitHub App under the repository owner's GitHub account:

1. Name it `BARQ Guardian`.
2. Enable **Device Flow**.
3. Grant only:
   - Contents: Read and write
   - Pull requests: Read and write
   - Actions: Read-only
4. Install it on only `alhmdanybdhmhmwd-cmd/siraj-api-2026`.
5. Copy the App's **Client ID**. It is public configuration, not a secret.

Do not grant organization-wide or all-repository access.

## Railway Preview runtime — selected path; not yet activated

BARQ Admin does not need a second Railway service or a separate database for this integration. The existing Railway project `BARQ Preview` has one `BARQ API` service running `node /app/node_server.mjs`. The Node server uses the libSQL adapter and the same isolated Preview database as the BARQ API. The root Worker already mounts the Admin API under `/admin/*`; the mobile app enters the service origin and appends `/admin` itself. Scheduled platform and Guardian checks are called by the Node server's 15-minute maintenance loop.

The Guardian Device Flow uses the shared Admin runtime's `ADMIN_DB` alias and `BARQ_ADMIN_JWT_SECRET`. Migration `0022_guardian_github_device_authorization.sql` creates the encrypted GitHub credential and device-session tables. The dedicated `BARQ_ADMIN_GITHUB_DEVICE_MIGRATE=true` switch applies **only migration 0022** through `applyAdminGuardianGithubMigration`; it first verifies that `admin_workspaces` exists, then verifies both Guardian tables after execution. This path is restricted to `RAILWAY_ENVIRONMENT_NAME=preview` and deliberately bypasses the historical Admin migration chain, including unrelated legacy-provider cleanup in migration 0021. Do not confuse it with `BARQ_ADMIN_AUTO_MIGRATE=true`, which invokes the separate ordered Admin migration chain. Keep both switches off until the owner explicitly approves the Preview deployment and the existing Preview schema is checked.

**Current verified state:** the Railway Preview service is live on the base branch `fix/barq-brain-contextual-memory-2026-12-05`, commit `eea0b14`. PR53 is still a draft and has not been deployed. The service variable list does not yet include `GITHUB_APP_CLIENT_ID`; variable values are redacted by Railway, so the effective values of existing owner/JWT/migration settings have not been verified. No migration has been applied by this work.

A code-path gap was found and fixed in PR53: `node_server.mjs` now forwards the public `GITHUB_APP_CLIENT_ID` into the Admin runtime. This Client ID is not a secret. Keep `BARQ_ADMIN_JWT_SECRET` in Railway's sealed/server-only secret store; the server encrypts device codes and linked owner tokens before storage. Neither token is returned to the app or written to audit logs.

Do not enable automatic migrations or deploy PR53 until the owner approves the Preview deployment and the existing Preview migration state has been checked. Never point this flow at Production.

## Link from BARQ Admin (after Preview setup)

1. Sign in as the owner.
2. Open Platform / workspace settings and find **ربط GitHub للحارس BARQ Guardian**.
3. Tap **ربط GitHub مرة واحدة**.
4. Tap **فتح GitHub**, sign in, and enter the displayed one-time code.
5. Return to BARQ Admin and tap **تمت الموافقة**.
6. Confirm that the card displays the linked GitHub account.

The server verifies write access to the one fixed repository before saving the encrypted token. The owner can disconnect from the same card.

## Safety limits

- Device codes are encrypted server-side; only the short user code is displayed.
- Polling is rate-limited and expires with GitHub's device-code lifetime.
- The linked token is encrypted at rest and restricted to the single BARQ repository.
- Repair branches use the trusted BARQ Brain base branch and the Guardian file allowlist.
- Every repair opens a draft PR. CI must pass; merge, production deployment, migrations, secret changes, and destructive actions remain outside automatic authority.
- Do not enable the legacy private-key credential route as a second authorization path.
