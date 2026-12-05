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

## Railway Preview runtime

The selected host is the existing Railway `BARQ Preview` project's `BARQ API` Node service. It already mounts BARQ Admin routes under `/admin/*` and shares the isolated Preview libSQL database through the D1-compatible adapter; a second Admin service or database is not required. The Node server runs the shared platform/Guardian scheduled checks every 15 minutes.

PR53 fixes a missing environment pass-through: `node_server.mjs` now forwards `GITHUB_APP_CLIENT_ID` into the Admin Worker. Configure that public Client ID on the Railway Preview BARQ API service after the GitHub App is created. Keep `BARQ_ADMIN_JWT_SECRET` sealed/server-side.

Migration 0022 depends on the Admin workspace schema. The current Node Preview migration runner applies the complete ordered Admin migration chain (22 migrations) when `BARQ_ADMIN_AUTO_MIGRATE=true`, and refuses to run unless `RAILWAY_ENVIRONMENT_NAME=preview`. Because migration 0021 removes a legacy Admin-only credential table, first inspect the existing Preview migration state; do not enable the runner blindly. The effective values of Railway's current variables are redacted and have not been verified.

The live Railway Preview service still runs base commit `eea0b14`; PR53 remains an unmerged draft. No Preview deployment, migration, secret change, or production action has been performed. See [GUARDIAN_GITHUB_DEVICE_LINK.md](./GUARDIAN_GITHUB_DEVICE_LINK.md).

## Repair boundaries

- New repair branches use `barq-brain/repair/<slug>` and start from the trusted BARQ Brain base branch.
- Repair writes are limited by the server-side Guardian allowlist, at most five files and 64 KiB per file.
- A commit requires the expected branch-head SHA; a stale head is rejected.
- The pull request is always opened as a draft against the trusted base branch.
- This integration does not merge pull requests, deploy services, change secrets, run migrations, or write to production.
- Human review and the required CI checks remain mandatory.

## Current state

The code and automated tests are in PR53. No GitHub App has been created or installed, no credentials have been configured, no Admin Preview migration has been applied, and the integration is not live.
