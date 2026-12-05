const GITHUB_API = "https://api.github.com";
const DEVICE_CODE_URL = "https://github.com/login/device/code";
const ACCESS_TOKEN_URL = "https://github.com/login/oauth/access_token";
const REPOSITORY = "alhmdanybdhmhmwd-cmd/siraj-api-2026";

function fail(reasonCode) {
  return { ok: false, reasonCode };
}

function validClientId(value) {
  return typeof value === "string" && /^[A-Za-z0-9._-]{20,100}$/.test(value);
}

/**
 * Start GitHub App device authorization. The device_code is server-side
 * material and must never be returned to the mobile client or written to logs.
 * Only user_code and the fixed GitHub verification URL are client-visible.
 */
export async function startGuardianGitHubDeviceFlow(clientId, fetchImpl = fetch) {
  if (!validClientId(clientId)) return fail("guardian_github_client_not_configured");
  let response;
  try {
    response = await fetchImpl(DEVICE_CODE_URL, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": "BARQ-Guardian"
      },
      body: new URLSearchParams({ client_id: clientId }),
      redirect: "error",
      signal: AbortSignal.timeout(8000)
    });
  } catch {
    return fail("guardian_github_authorization_unavailable");
  }
  if (!response?.ok) return fail("guardian_github_authorization_rejected");
  let value;
  try { value = await response.json(); } catch { return fail("guardian_github_invalid_response"); }
  if (typeof value?.device_code !== "string" || value.device_code.length < 20 ||
      typeof value?.user_code !== "string" || !/^[A-Z0-9-]{4,16}$/.test(value.user_code) ||
      value.verification_uri !== "https://github.com/login/device" ||
      !Number.isSafeInteger(value.expires_in) || value.expires_in < 60 ||
      !Number.isSafeInteger(value.interval) || value.interval < 1) {
    return fail("guardian_github_invalid_response");
  }
  return {
    ok: true,
    deviceCode: value.device_code,
    userCode: value.user_code,
    verificationUri: value.verification_uri,
    expiresIn: Math.min(value.expires_in, 900),
    interval: Math.max(value.interval, 5)
  };
}

/**
 * Poll only from the authenticated owner session. Callers must honor interval
 * and slow_down; pending/slow-down are normal states, not authorization errors.
 */
export async function pollGuardianGitHubDeviceFlow(clientId, deviceCode, fetchImpl = fetch) {
  if (!validClientId(clientId) || typeof deviceCode !== "string" ||
      deviceCode.length < 20 || deviceCode.length > 512) {
    return fail("guardian_github_invalid_device_flow");
  }
  let response;
  try {
    response = await fetchImpl(ACCESS_TOKEN_URL, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": "BARQ-Guardian"
      },
      body: new URLSearchParams({
        client_id: clientId,
        device_code: deviceCode,
        grant_type: "urn:ietf:params:oauth:grant-type:device_code"
      }),
      redirect: "error",
      signal: AbortSignal.timeout(8000)
    });
  } catch {
    return fail("guardian_github_authorization_unavailable");
  }
  if (!response?.ok) return fail("guardian_github_authorization_rejected");
  let value;
  try { value = await response.json(); } catch { return fail("guardian_github_invalid_response"); }
  const error = value?.error;
  if (error === "authorization_pending") return { ok: true, status: "pending" };
  if (error === "slow_down") return { ok: true, status: "slow_down" };
  if (error === "expired_token" || error === "access_denied") {
    return fail(error === "expired_token" ? "guardian_github_code_expired" : "guardian_github_access_denied");
  }
  if (error) return fail("guardian_github_authorization_rejected");
  if (typeof value?.access_token !== "string" || value.access_token.length < 20 ||
      value.access_token.length > 512 || value.token_type?.toLowerCase() !== "bearer") {
    return fail("guardian_github_invalid_response");
  }
  const expiresIn = value.expires_in == null ? null : value.expires_in;
  const refreshExpiresIn = value.refresh_token_expires_in == null ? null : value.refresh_token_expires_in;
  if ((expiresIn !== null && (!Number.isSafeInteger(expiresIn) || expiresIn < 60)) ||
      (refreshExpiresIn !== null && (!Number.isSafeInteger(refreshExpiresIn) || refreshExpiresIn < 60)) ||
      (expiresIn !== null && typeof value.refresh_token !== "string")) {
    return fail("guardian_github_refresh_token_missing");
  }
  if (value.refresh_token != null &&
      (typeof value.refresh_token !== "string" || value.refresh_token.length < 20 ||
       value.refresh_token.length > 512 || refreshExpiresIn === null)) {
    return fail("guardian_github_invalid_response");
  }
  return {
    ok: true,
    status: "authorized",
    accessToken: value.access_token,
    accessExpiresIn: expiresIn,
    refreshToken: value.refresh_token || null,
    refreshExpiresIn
  };
}

export async function refreshGuardianGitHubAccessToken(clientId, refreshToken, fetchImpl = fetch) {
  if (!validClientId(clientId) || typeof refreshToken !== "string" ||
      refreshToken.length < 20 || refreshToken.length > 512) {
    return fail("guardian_github_invalid_refresh_token");
  }
  let response;
  try {
    response = await fetchImpl(ACCESS_TOKEN_URL, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": "BARQ-Guardian"
      },
      body: new URLSearchParams({
        client_id: clientId,
        grant_type: "refresh_token",
        refresh_token: refreshToken
      }),
      redirect: "error",
      signal: AbortSignal.timeout(8000)
    });
  } catch {
    return fail("guardian_github_authorization_unavailable");
  }
  if (!response?.ok) return fail("guardian_github_refresh_rejected");
  let value;
  try { value = await response.json(); } catch { return fail("guardian_github_invalid_response"); }
  if (value?.error) return fail("guardian_github_refresh_rejected");
  if (typeof value?.access_token !== "string" || value.access_token.length < 20 ||
      value.access_token.length > 512 || value.token_type?.toLowerCase() !== "bearer" ||
      typeof value.refresh_token !== "string" || value.refresh_token.length < 20 ||
      value.refresh_token.length > 512 || !Number.isSafeInteger(value.expires_in) ||
      value.expires_in < 60 || !Number.isSafeInteger(value.refresh_token_expires_in) ||
      value.refresh_token_expires_in < 60) {
    return fail("guardian_github_invalid_response");
  }
  return {
    ok: true,
    accessToken: value.access_token,
    accessExpiresIn: value.expires_in,
    refreshToken: value.refresh_token,
    refreshExpiresIn: value.refresh_token_expires_in
  };
}

/**
 * Verify the linked identity and exact repository before persisting a token.
 * Never accept repository names or URLs supplied by the mobile client.
 */
export async function verifyGuardianGitHubRepositoryAccess(accessToken, fetchImpl = fetch) {
  if (typeof accessToken !== "string" || accessToken.length < 20 || accessToken.length > 512) {
    return fail("guardian_github_invalid_token");
  }
  const headers = {
    Accept: "application/vnd.github+json",
    Authorization: "Bearer " + accessToken,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "BARQ-Guardian"
  };
  try {
    const [userResponse, repoResponse] = await Promise.all([
      fetchImpl(GITHUB_API + "/user", { headers, redirect: "error", signal: AbortSignal.timeout(8000) }),
      fetchImpl(GITHUB_API + "/repos/" + REPOSITORY, { headers, redirect: "error", signal: AbortSignal.timeout(8000) })
    ]);
    if (userResponse.status === 401 || repoResponse.status === 401) return fail("guardian_github_token_rejected");
    if (!userResponse.ok || !repoResponse.ok) return fail("guardian_github_repository_access_denied");
    const [user, repository] = await Promise.all([userResponse.json(), repoResponse.json()]);
    if (!Number.isSafeInteger(user?.id) || typeof user?.login !== "string" ||
        repository?.full_name?.toLowerCase() !== REPOSITORY.toLowerCase() ||
        repository?.permissions?.push !== true) {
      return fail("guardian_github_repository_write_permission_required");
    }
    return { ok: true, userId: user.id, login: user.login, repository: REPOSITORY };
  } catch {
    return fail("guardian_github_authorization_unavailable");
  }
}
