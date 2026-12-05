# BARQ Guardian repair execution

## Owner-approved execution

\`POST /v1/brain/guardian/repairs/execute\` accepts a diagnosis ID, an explicit \`approved: true\` flag, and the SHA-256 \`proposalHash\` returned by the proposal endpoint. The route is behind the existing owner-token and workspace checks. Execution regenerates the proposal and compares its canonical hash with the reviewed hash; if any file or content differs, execution stops with a reapproval conflict and no branch is created.

The server:
1. Loads the diagnosis from the authenticated workspace and requires status \`diagnosed\`.
2. Uses the configured BARQ Admin routed AI provider with Gemini explicitly selected.
3. Requires the diagnosis summary to identify one or more allowlisted source paths.
4. Fetches those files from the fixed trusted base branch \`fix/barq-brain-contextual-memory-2026-12-05\`; client-supplied source code is never accepted.
5. Validates the proposed patch against the GitHub App path allowlist, file count/size limits, source-path set, and secret-pattern checks.
6. Creates an isolated \`barq-brain/repair/<slug>\` branch, commits the patch with a stale-head check, and opens a draft PR to the trusted base branch.

This route never merges or deploys. If a stage fails, it returns a reason code and audit record. A branch already created before a later failure is retained for inspection; branch deletion is not automatic.

## CI verification and rollback

\`POST /v1/brain/guardian/repairs/verify\` accepts only a safe slug. The server resolves the branch SHA from GitHub itself and verifies the required workflows and jobs on that exact commit and repair branch.

- Pending or incomplete CI remains pending; it does not trigger rollback.
- A confirmed workflow/job failure causes the server to close only the matching open draft PR.
- The repair branch is retained for audit and diagnosis.
- A successful CI result is returned as trusted evidence; it does not merge or deploy the PR.

## Required owner setup

- Apply migration \`admin/migrations/0022_guardian_github_device_authorization.sql\` to the intended Preview database before using the GitHub device-link flow.
- Complete the owner GitHub device-link flow for the fixed repository.
- Configure the Gemini provider in BARQ Admin.
- Do not copy GitHub tokens or private keys into request bodies or logs.

No Railway configuration, database migration, merge, deployment, or APK build is performed by this code change.
