import test from "node:test";
import assert from "node:assert/strict";
import {
  startGuardianGitHubDeviceFlow,
  pollGuardianGitHubDeviceFlow,
  refreshGuardianGitHubAccessToken,
  verifyGuardianGitHubRepositoryAccess
} from "./guardian_github_device_flow.js";

function jsonResponse(value, status = 200) {
  return { ok: status >= 200 && status < 300, status, async json() { return value; } };
}

test("GitHub device flow exposes only the user code and fixed verification URL", async () => {
  let request;
  const result = await startGuardianGitHubDeviceFlow("A".repeat(32), async (url, options) => {
    request = { url, options };
    return jsonResponse({
      device_code: "private-device-code-value-123456",
      user_code: "ABCD-EFGH",
      verification_uri: "https://github.com/login/device",
      expires_in: 900,
      interval: 5
    });
  });
  assert.equal(result.ok, true);
  assert.equal(result.userCode, "ABCD-EFGH");
  assert.equal(result.verificationUri, "https://github.com/login/device");
  assert.equal(result.deviceCode, "private-device-code-value-123456");
  assert.equal(request.options.redirect, "error");
  assert.equal(request.options.method, "POST");
  assert.equal((await startGuardianGitHubDeviceFlow("bad", async () => {
    throw new Error("must not call");
  })).reasonCode, "guardian_github_client_not_configured");
});

test("GitHub device flow rejects untrusted verification URLs and malformed codes", async () => {
  const result = await startGuardianGitHubDeviceFlow("A".repeat(32), async () =>
    jsonResponse({
      device_code: "private-device-code-value-123456",
      user_code: "ABCD-EFGH",
      verification_uri: "https://evil.example/login/device",
      expires_in: 900,
      interval: 5
    }));
  assert.equal(result.ok, false);
  assert.equal(result.reasonCode, "guardian_github_invalid_response");
});

test("GitHub device polling handles pending and slow_down without exposing token", async () => {
  const pending = await pollGuardianGitHubDeviceFlow("A".repeat(32), "device-code-123456789012345", async () =>
    jsonResponse({ error: "authorization_pending" }));
  assert.deepEqual(pending, { ok: true, status: "pending" });
  const slow = await pollGuardianGitHubDeviceFlow("A".repeat(32), "device-code-123456789012345", async () =>
    jsonResponse({ error: "slow_down" }));
  assert.deepEqual(slow, { ok: true, status: "slow_down" });
});

test("GitHub device polling returns a bearer token only after authorization", async () => {
  const result = await pollGuardianGitHubDeviceFlow("A".repeat(32), "device-code-123456789012345", async (url, options) => {
    assert.equal(url, "https://github.com/login/oauth/access_token");
    assert.match(String(options.body), /grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code/);
    return jsonResponse({ access_token: "ghu_" + "x".repeat(36), token_type: "bearer" });
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, "authorized");
  assert.match(result.accessToken, /^ghu_/);
  assert.equal(result.refreshToken, null);
  assert.equal(result.accessExpiresIn, null);
  assert.equal((await pollGuardianGitHubDeviceFlow("A".repeat(32), "device-code-123456789012345", async () =>
    jsonResponse({ error: "expired_token" }))).reasonCode, "guardian_github_code_expired");
});

test("GitHub access is verified against the fixed repository and push permission", async () => {
  const result = await verifyGuardianGitHubRepositoryAccess("ghu_" + "x".repeat(36), async url => {
    if (url.endsWith("/user")) return jsonResponse({ id: 123, login: "owner" });
    assert.equal(url, "https://api.github.com/repos/alhmdanybdhmhmwd-cmd/siraj-api-2026");
    return jsonResponse({
      full_name: "alhmdanybdhmhmwd-cmd/siraj-api-2026",
      permissions: { push: true }
    });
  });
  assert.deepEqual(result, {
    ok: true, userId: 123, login: "owner",
    repository: "alhmdanybdhmhmwd-cmd/siraj-api-2026"
  });
  const denied = await verifyGuardianGitHubRepositoryAccess("ghu_" + "x".repeat(36), async url =>
    url.endsWith("/user") ? jsonResponse({ id: 123, login: "owner" }) :
      jsonResponse({ full_name: "alhmdanybdhmhmwd-cmd/siraj-api-2026", permissions: { push: false } }));
  assert.equal(denied.reasonCode, "guardian_github_repository_write_permission_required");
});

test("GitHub device flow retains rotating refresh tokens and refreshes them safely", async () => {
  const device = await pollGuardianGitHubDeviceFlow("A".repeat(32), "device-code-123456789012345", async () =>
    jsonResponse({
      access_token: "ghu_" + "a".repeat(36),
      token_type: "bearer",
      expires_in: 28800,
      refresh_token: "ghr_" + "b".repeat(36),
      refresh_token_expires_in: 15897600
    }));
  assert.equal(device.ok, true);
  assert.equal(device.accessExpiresIn, 28800);
  assert.equal(device.refreshExpiresIn, 15897600);
  assert.match(device.refreshToken, /^ghr_/);

  const refreshed = await refreshGuardianGitHubAccessToken("A".repeat(32), device.refreshToken,
    async (url, options) => {
      assert.equal(url, "https://github.com/login/oauth/access_token");
      assert.match(String(options.body), /grant_type=refresh_token/);
      assert.equal(options.headers["Content-Type"], "application/x-www-form-urlencoded");
      return jsonResponse({
        access_token: "ghu_" + "c".repeat(36),
        token_type: "bearer",
        expires_in: 28800,
        refresh_token: "ghr_" + "d".repeat(36),
        refresh_token_expires_in: 15897600
      });
    });
  assert.equal(refreshed.ok, true);
  assert.match(refreshed.accessToken, /^ghu_/);
  assert.match(refreshed.refreshToken, /^ghr_/);
});
