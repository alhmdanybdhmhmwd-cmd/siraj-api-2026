# BARQ Guardian repair execution

## Owner-approved execution

`POST /v1/brain/guardian/repairs/execute` is owner-token and workspace protected. The caller submits the diagnosis ID, `approved: true`, the exact `proposal` object previously shown to the owner, and its SHA-256 `proposalHash`.

Execution does **not** call Gemini again. It validates the submitted proposal again on the server, enforces the proposal size limit and GitHub App file allowlist, then recomputes the canonical hash from the diagnosis ID and validated proposal. A missing, changed, oversized, disallowed, or hash-mismatched proposal is rejected before a repair branch is created; mismatches are audited.

The server:
1. Loads the diagnosis from the authenticated workspace and requires status `diagnosed`.
2. Validates the exact owner-reviewed proposal payload; client-supplied content is treated as untrusted until validation succeeds.
3. Enforces the fixed repository/base branch, allowed file paths, file count/size limits, and secret-pattern checks.
4. Compares the server-computed hash with the reviewed `proposalHash`.
5. Creates an isolated `barq-brain/repair/<slug>` branch, commits only the validated files with a stale-head check, and opens a draft PR to the trusted base branch.

Gemini is used only when generating the proposal for review, not during execution. This preserves the exact patch the owner approved. The route never merges or deploys. If a later stage fails, a branch already created is retained for inspection; branch deletion is not automatic.

## CI verification and failure handling

`POST /v1/brain/guardian/repairs/verify` accepts only a safe slug. The server resolves the branch SHA from GitHub itself and verifies the required workflows and jobs on that exact commit and repair branch.

- Pending or incomplete CI remains pending and does not close the PR.
- A confirmed workflow/job failure closes only the matching open draft PR after verifying its repository, head branch, base branch, draft status, and unmerged state.
- The repair branch is retained for audit and diagnosis; it is not automatically deleted.
- A successful CI result is returned as trusted evidence; it does not merge or deploy the PR.

## Required owner setup and current limits

- Apply migration `admin/migrations/0022_guardian_github_device_authorization.sql` to the intended Preview database before using the GitHub device-link flow.
- Complete the owner GitHub device-link flow for the fixed repository.
- Configure the Gemini provider in BARQ Admin.
- Do not copy GitHub tokens or private keys into request bodies or logs.
- GitHub App authorization and the complete live repair lifecycle still require real owner setup and an end-to-end Preview test. Passing repository CI alone does not prove that GitHub device authorization, branch creation, PR creation, or CI-failure closure works against GitHub.

No Railway configuration, database migration, merge, deployment, or APK build is performed by this code change.
