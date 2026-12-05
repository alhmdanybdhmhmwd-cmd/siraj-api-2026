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

## Runtime and database gate — not yet configured

The Device Flow implementation in this PR currently runs inside the Admin Worker and uses its `ADMIN_DB` binding plus `BARQ_ADMIN_JWT_SECRET`. Its migration is `admin/migrations/0022_guardian_github_device_authorization.sql`.

**Do not configure this Client ID on the existing Railway BARQ API service.** The verified Railway Preview environment currently contains only the BARQ API service and its API data volume; it has no BARQ Admin service or Admin database. The Admin Worker deployment workflow in this repository still targets a dedicated Cloudflare Worker/D1 database. No Admin Preview database has been identified or migrated.

The target hosting/runtime must therefore be settled and a dedicated BARQ Admin Preview service/database provisioned before setting `GITHUB_APP_CLIENT_ID` or applying migration 0022. Do not point this migration at the BARQ API database, shared D1, or production. No credential or database change is implied by this document.

When the correct Admin Preview runtime is available, set `GITHUB_APP_CLIENT_ID` as a non-secret server variable and keep `BARQ_ADMIN_JWT_SECRET` in the server's secret store. The server encrypts the device code and linked owner token before storing them. Neither token is returned to the app or written to audit logs.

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
