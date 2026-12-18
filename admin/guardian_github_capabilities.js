const GITHUB_API = "https://api.github.com";
const REPOSITORY = "alhmdanybdhmhmwd-cmd/siraj-api-2026";

function capability(status, reason) {
  return { status, reason };
}

function unknown(reason = "not_proven") {
  return capability("unknown", reason);
}

function responseHeader(response, name) {
  try { return response?.headers?.get?.(name) ?? null; } catch { return null; }
}

/**
 * Read-only inspection of the exact credential BARQ Admin already decrypted.
 * GET requests can prove read access and repository push permission, but cannot
 * prove write permission for PRs, Actions, or workflow files. Those stay unknown
 * until an approved, scoped write operation is exercised by BARQ Admin itself.
 */
export async function inspectGuardianGitHubCapabilities(accessToken, fetchImpl = fetch) {
  if (typeof accessToken !== "string" || accessToken.length < 20 || accessToken.length > 512) {
    return { ok: false, reasonCode: "guardian_github_token_unavailable", capabilities: {
      contentsWrite: unknown("token_write_permission_not_proven"),
      repositoryPushAccess: unknown("credential_unavailable"),
      pullRequestsRead: unknown("credential_unavailable"),
      pullRequestsWrite: unknown("read_only_probe_cannot_prove_write"),
      actionsRead: unknown("credential_unavailable"),
      actionsWrite: unknown("read_only_probe_cannot_prove_write"),
      workflowsWrite: unknown("read_only_probe_cannot_prove_write")
    }, scopes: null };
  }
  const headers = {
    Accept: "application/vnd.github+json",
    Authorization: "Bearer " + accessToken,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "BARQ-Guardian"
  };
  const get = async path => {
    try {
      const response = await fetchImpl(GITHUB_API + path, {
        method: "GET", headers, redirect: "error",
        signal: AbortSignal.timeout(8000)
      });
      return { response, value: response?.ok ? await response.json() : null };
    } catch {
      return { response: null, value: null };
    }
  };
  const [userResult, repoResult, pullsResult, workflowsResult] = await Promise.all([
    get("/user"),
    get("/repos/" + REPOSITORY),
    get("/repos/" + REPOSITORY + "/pulls?state=open&per_page=1"),
    get("/repos/" + REPOSITORY + "/actions/workflows?per_page=1")
  ]);
  const user = userResult.value;
  const repository = repoResult.value;
  const scopesHeader = responseHeader(userResult.response, "X-OAuth-Scopes");
  const scopes = typeof scopesHeader === "string"
    ? scopesHeader.split(",").map(value => value.trim()).filter(Boolean).slice(0, 30)
    : null;
  const statusForRead = result => {
    if (result.response?.ok) return capability("granted", "read_endpoint_succeeded");
    if (result.response && [401, 403, 404].includes(result.response.status)) {
      return capability("missing", "github_denied_read_endpoint");
    }
    return unknown("github_read_probe_unavailable");
  };
  const repoIdentityValid = repository?.full_name?.toLowerCase() === REPOSITORY.toLowerCase();
  const push = repoIdentityValid && repository?.permissions?.push === true;
  const noPush = repoIdentityValid && repository?.permissions?.push === false;
  const capabilities = {
    contentsWrite: unknown("read_only_probe_cannot_prove_token_write"),
    repositoryPushAccess: push ? capability("granted", "github_repository_role_push") :
      noPush ? capability("missing", "github_repository_role_without_push") :
        unknown("repository_permission_not_confirmed"),
    pullRequestsRead: statusForRead(pullsResult),
    pullRequestsWrite: unknown("read_only_probe_cannot_prove_write"),
    actionsRead: statusForRead(workflowsResult),
    actionsWrite: unknown("read_only_probe_cannot_prove_write"),
    workflowsWrite: unknown("read_only_probe_cannot_prove_write")
  };
  const identityValid = Number.isSafeInteger(user?.id) && typeof user?.login === "string";
  const repositoryValid = repoIdentityValid;
  const unauthorized = [userResult.response, repoResult.response]
    .some(item => item?.status === 401);
  return {
    ok: identityValid && repositoryValid && !unauthorized,
    reasonCode: unauthorized ? "guardian_github_token_rejected" :
      !identityValid ? "guardian_github_identity_unavailable" :
      !repositoryValid ? "guardian_github_repository_unavailable" : null,
    login: identityValid ? user.login : null,
    repository: repositoryValid ? REPOSITORY : null,
    capabilities,
    scopes
  };
}
