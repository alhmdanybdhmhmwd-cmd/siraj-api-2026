# BARQ Guardian GitHub App

The recommended authorization path is the one-time GitHub App Device Flow documented in [GUARDIAN_GITHUB_DEVICE_LINK.md](./GUARDIAN_GITHUB_DEVICE_LINK.md). It does not require the owner to paste a token or private key into BARQ Admin or chat.

## App permissions

Create the GitHub App under the repository owner's account, enable Device Flow, and grant only:

- Contents: Read and write
- Pull requests: Read and write
- Actions: Read-only

Install it on **only** `alhmdanybdhmhmwd-cmd/siraj-api-2026`. Do not grant organization-wide or all-repository access.

## Legacy private-key route

The codebase retains a legacy GitHub App installation-token path for compatibility. Do not configure `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID`, `GITHUB_APP_PRIVATE_KEY`, or enable `BARQ_GUARDIAN_GITHUB_APP_ENABLED` for the Device Flow setup. Do not create a second credential path. Private keys must never be pasted into chat, issues, pull requests, mobile clients, or source control.

## Runtime gate

PR53's current Device Flow implementation uses the Admin Worker's `ADMIN_DB` binding and `BARQ_ADMIN_JWT_SECRET`; migration 0022 must be applied only to a dedicated BARQ Admin Preview database. The verified Railway Preview project currently has a BARQ API service only, not a BARQ Admin service/database, while the existing Admin Preview deployment workflow is Cloudflare Worker/D1 based.

Do not put the Client ID on the BARQ API service or apply the migration to the API database, shared D1, or production. Complete the hosting/runtime decision and provision the dedicated Admin Preview resources first. See [GUARDIAN_GITHUB_DEVICE_LINK.md](./GUARDIAN_GITHUB_DEVICE_LINK.md).

## Repair boundaries

- New repair branches use `barq-brain/repair/<slug>` and start from the trusted BARQ Brain base branch.
- Repair writes are limited by the server-side Guardian allowlist, at most five files and 64 KiB per file.
- A commit requires the expected branch-head SHA; a stale head is rejected.
- The pull request is always opened as a draft against the trusted base branch.
- This integration does not merge pull requests, deploy services, change secrets, run migrations, or write to production.
- Human review and the required CI checks remain mandatory.

## Current state

The code and automated tests are in PR53. No GitHub App has been created or installed, no credentials have been configured, no Admin Preview migration has been applied, and the integration is not live.
