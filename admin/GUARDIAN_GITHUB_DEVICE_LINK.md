# BARQ Guardian: one-time GitHub linking

The Admin app uses GitHub App Device Flow. The owner never pastes a GitHub token or private key into BARQ Admin or chat.

## One-time GitHub App setup

Create a GitHub App under the repository owner's GitHub account:

1. Open GitHub Settings → Developer settings → GitHub Apps → New GitHub App.
2. Name it `BARQ Guardian`.
3. Set the homepage URL to the BARQ Admin service URL.
4. Enable **Device Flow**.
5. Set repository permissions:
   - Contents: Read and write
   - Pull requests: Read and write
   - Actions: Read-only
6. Do not grant organization-wide or all-repository installation access.
7. Create the App, then install it on only `alhmdanybdhmhmwd-cmd/siraj-api-2026`.
8. Copy the App's **Client ID**. It is public configuration, not a private key.

## Configure the server once

Set the non-secret `GITHUB_APP_CLIENT_ID` variable on the BARQ Admin Railway service to the App Client ID. Do not put a private key, personal access token, or OAuth access token in Railway variables for this Device Flow.

The server encrypts the short-lived device code and the resulting owner access token using `BARQ_ADMIN_JWT_SECRET` before storing either in the Admin database. The token is never returned to the app, written to logs, or included in audit records.

## Link from BARQ Admin

After the GitHub App Client ID is configured and the server migration is applied:

1. Open BARQ Admin and sign in as the owner.
2. Open Platform / workspace settings and find **ربط GitHub للحارس BARQ Guardian**.
3. Tap **ربط GitHub مرة واحدة**.
4. Tap **فتح GitHub**, sign in, and enter the displayed one-time code.
5. Return to BARQ Admin and tap **تمت الموافقة**. The app polls the server until GitHub confirms authorization.
6. The card should show the linked GitHub account.

The server verifies that the authorized account can write to the one fixed BARQ repository before saving the encrypted token. The owner can disconnect at any time from the same card.

## Safety limits

- OAuth device codes are kept server-side and encrypted; only the short user code is displayed.
- Device polling is rate-limited and expires with GitHub's device-code lifetime.
- The linked token is encrypted at rest and scoped in use to the single BARQ repository.
- Repair branches are created from the trusted BARQ Brain base branch and commits are restricted to the Guardian allowlist.
- Every repair opens a draft PR. CI must pass; merge, production deployment, database migration, secret changes, and destructive actions remain outside automatic authority.
- Do not enable the legacy GitHub App private-key route as a second credential path.
- The migration is additive and must be applied to the intended Preview/Admin database before the card can connect. Production migration remains a separate owner-approved action.
