import test from "node:test";
import assert from "node:assert/strict";
import {
  createGuardianGitHubAppJwt,
  validateGuardianRepairRequest,
  createGuardianRepairBranch,
  commitGuardianRepair,
  openGuardianRepairPullRequest,
  closeGuardianRepairPullRequest,
  guardianRepairBaseBranch
} from "./guardian_github_app.js";

const NOW = Date.parse("2026-12-05T20:00:00.000Z");
const SHA = "a".repeat(40);

async function appEnv() {
  const pair = await crypto.subtle.generateKey({
    name: "RSASSA-PKCS1-v1_5", modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256"
  }, true, ["sign", "verify"]);
  const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  let binary = "";
  for (const byte of der) binary += String.fromCharCode(byte);
  return {
    GITHUB_APP_ID: "123456",
    GITHUB_APP_INSTALLATION_ID: "987654",
    GITHUB_APP_PRIVATE_KEY: "-----BEGIN PRIVATE KEY-----\n" +
      btoa(binary).match(/.{1,64}/g).join("\n") +
      "\n-----END PRIVATE KEY-----"
  };
}

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), { status });
}

test("Guardian selects a distinct trusted base branch for each product", () => {
  assert.equal(guardianRepairBaseBranch("BARQ"), "feat/barq-railway-ops-2026-12-06");
  assert.equal(guardianRepairBaseBranch("BARQ Admin"), "feat/barq-admin-performance-smoothness-2026-12-10");
  assert.equal(guardianRepairBaseBranch("unknown"), null);
});

test("Guardian enforces separate bounded BARQ and BARQ Admin repair roots", () => {
  const goodAdmin = validateGuardianRepairRequest({
    projectKey: "BARQ Admin",
    slug: "fix-admin-chat",
    expectedHeadSha: SHA,
    files: [{ path: "admin/mobile/lib/main.dart", content: "export const safe = true;" }]
  });
  assert.equal(goodAdmin.ok, true);
  assert.equal(goodAdmin.value.projectKey, "BARQ Admin");
  const goodBarq = validateGuardianRepairRequest({
    projectKey: "BARQ",
    slug: "fix-chat-sync",
    expectedHeadSha: SHA,
    files: [{ path: "android/lib/main.dart", content: "class Chat {}" }]
  });
  assert.equal(goodBarq.ok, true);
  for (const path of [
    "admin/worker.js", "admin/mobile/lib/main.dart", "admin/guardian_ci.js"
  ]) {
    assert.equal(validateGuardianRepairRequest({
      projectKey: "BARQ", slug: "safe-repair", expectedHeadSha: SHA,
      files: [{ path, content: "cross-project" }]
    }).ok, false, "BARQ must not write BARQ Admin path: " + path);
  }
  for (const path of [
    "android/lib/main.dart", "api/[...path].js", "src/src/index.js", "test/health.test.mjs"
  ]) {
    assert.equal(validateGuardianRepairRequest({
      projectKey: "BARQ Admin", slug: "safe-repair", expectedHeadSha: SHA,
      files: [{ path, content: "cross-project" }]
    }).ok, false, "BARQ Admin must not write BARQ path: " + path);
  }
  for (const bad of [
    { projectKey: "BARQ Admin", slug: "../main", expectedHeadSha: SHA, files: [{ path: "admin/guardian_x.js", content: "" }] },
    { projectKey: "BARQ Admin", slug: "valid", expectedHeadSha: "bad", files: [{ path: "admin/guardian_x.js", content: "" }] },
    { projectKey: "BARQ Admin", slug: "valid", expectedHeadSha: SHA, files: [{ path: "admin/migrations/0022_guardian.js", content: "" }] },
    { projectKey: "BARQ", slug: "valid", expectedHeadSha: SHA, files: [{ path: ".github/workflows/deploy.yml", content: "" }] },
    { projectKey: "BARQ", slug: "valid", expectedHeadSha: SHA, files: [{ path: "src/src/../index.js", content: "" }] },
    ...["admin/.env", "admin/secrets/token.js", "admin/mobile/build/app.js",
      "android/app/google-services.json", "package-lock.json", "src/../../etc/passwd"]
      .map(path => ({ projectKey: "BARQ Admin", slug: "valid", expectedHeadSha: SHA, files: [{ path, content: "" }] })),
    { projectKey: "BARQ Admin", slug: "valid", expectedHeadSha: SHA, files: [
      { path: "admin/guardian_x.js", content: "" },
      { path: "admin/guardian_x.js", content: "" }
    ] }
  ]) assert.equal(validateGuardianRepairRequest(bad).ok, false);
});

test("GitHub App JWT is short-lived and uses the configured App ID", async () => {
  const env = await appEnv();
  const jwt = await createGuardianGitHubAppJwt(env, NOW);
  const [header, payload, signature] = jwt.split(".");
  assert.deepEqual(JSON.parse(atob(header.replace(/-/g, "+").replace(/_/g, "/"))),
    { alg: "RS256", typ: "JWT" });
  const claims = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
  assert.equal(claims.iss, "123456");
  assert.equal(claims.exp - claims.iat, 540);
  assert.ok(signature.length > 100);
});

test("Guardian requires the approved source revision to still be the current base", async () => {
  const env = await appEnv();
  let branchCreated = false;
  const result = await createGuardianRepairBranch(env, "stale-repair", "BARQ Admin", SHA,
    async (url, options = {}) => {
      const target = String(url);
      if (target.includes("/access_tokens")) {
        return jsonResponse({
          token: "ghs_" + "z".repeat(40),
          expires_at: new Date(NOW + 3600000).toISOString()
        }, 201);
      }
      if (target.includes("/git/ref/heads/")) {
        return jsonResponse({
          ref: "refs/heads/feat/barq-admin-performance-smoothness-2026-12-10",
          object: { type: "commit", sha: "b".repeat(40) }
        });
      }
      if (target.endsWith("/git/refs") && options.method === "POST") branchCreated = true;
      throw new Error("unexpected_github_request");
    }, NOW);
  assert.equal(result.reasonCode, "guardian_repair_base_changed_reapprove");
  assert.equal(branchCreated, false);
});

test("Guardian creates repair branches only from the trusted base ref", async () => {
  const env = await appEnv();
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    if (String(url).includes("/access_tokens")) return jsonResponse({
      token: "ghs_" + "x".repeat(40), expires_at: new Date(NOW + 3600000).toISOString()
    }, 201);
    if (String(url).includes("/git/ref/heads/")) return jsonResponse({
      ref: "refs/heads/feat/barq-admin-performance-smoothness-2026-12-10",
      object: { type: "commit", sha: SHA }
    });
    return jsonResponse({ ref: "refs/heads/barq-brain/repair/admin/fix-chat-sync", object: { sha: SHA } }, 201);
  };
  const result = await createGuardianRepairBranch(env, "fix-chat-sync", "BARQ Admin", SHA, fetchImpl, NOW);
  assert.deepEqual(result, {
    ok: true, branch: "barq-brain/repair/admin/fix-chat-sync", baseSha: SHA
  });
  assert.equal(calls.length, 3);
  const tokenRequest = JSON.parse(calls[0].options.body);
  assert.deepEqual(tokenRequest.repositories, ["siraj-api-2026"]);
  assert.deepEqual(tokenRequest.permissions, {
    contents: "write", pull_requests: "write", actions: "write", workflows: "write"
  });
  assert.equal(calls[2].options.method, "POST");
});

test("Guardian refuses stale branch heads before creating any repair commit", async () => {
  const env = await appEnv();
  let writeCalls = 0;
  const fetchImpl = async (url) => {
    if (String(url).includes("/access_tokens")) return jsonResponse({
      token: "ghs_" + "x".repeat(40), expires_at: new Date(NOW + 3600000).toISOString()
    }, 201);
    writeCalls++;
    return jsonResponse({
      ref: "refs/heads/barq-brain/repair/admin/fix-chat-sync",
      object: { type: "commit", sha: "b".repeat(40) }
    });
  };
  const result = await commitGuardianRepair(env, {
    projectKey: "BARQ Admin", slug: "fix-chat-sync", expectedHeadSha: SHA,
    files: [{ path: "admin/guardian_recovery.js", content: "safe" }]
  }, fetchImpl, NOW);
  assert.deepEqual(result, { ok: false, reasonCode: "guardian_repair_head_changed" });
  assert.equal(writeCalls, 1);
});

test("Guardian rejects out-of-scope paths before requesting an installation token", async () => {
  let calls = 0;
  const result = await commitGuardianRepair({}, {
    projectKey: "BARQ Admin", slug: "fix-chat-sync", expectedHeadSha: SHA,
    files: [{ path: "admin/migrations/0007_schema.sql", content: "protected schema change" }]
  }, async () => { calls++; throw new Error("must not fetch"); }, NOW);
  assert.deepEqual(result, {
    ok: false, reasonCode: "guardian_repair_path_or_content_not_allowed"
  });
  assert.equal(calls, 0);
});


test("Guardian completes the mocked branch-to-commit-to-draft-PR flow without exposing credentials", async () => {
  const env = await appEnv();
  env.GITHUB_APP_USER_ACCESS_TOKEN = "ghu_" + "o".repeat(40);
  const calls = [];
  const expectedHead = SHA;
  const commitSha = "c".repeat(40);
  let refReads = 0;
  const fetchImpl = async (url, options = {}) => {
    const target = String(url);
    calls.push({ target, method: options.method || "GET", authorization: options.headers?.Authorization });
    if (target.includes("/access_tokens")) {
      return jsonResponse({
        token: "ghs_" + "z".repeat(40),
        expires_at: new Date(NOW + 3600000).toISOString()
      }, 201);
    }
    if (target.includes("/git/ref/heads/") && (options.method || "GET") === "GET") {
      refReads++;
      return refReads === 1
        ? jsonResponse({
            ref: "refs/heads/feat/barq-admin-performance-smoothness-2026-12-10",
            object: { type: "commit", sha: SHA }
          })
        : jsonResponse({
            ref: "refs/heads/barq-brain/repair/admin/fix-chat-sync",
            object: { type: "commit", sha: expectedHead }
          });
    }
    if (target.endsWith("/git/refs") && options.method === "POST") {
      return jsonResponse({ ref: "refs/heads/barq-brain/repair/admin/fix-chat-sync" }, 201);
    }
    if (target.includes("/git/ref/heads/") && options.method === "PATCH") {
      return jsonResponse({ object: { sha: commitSha } });
    }
    if (target.endsWith("/git/commits/" + expectedHead)) {
      return jsonResponse({ tree: { sha: "d".repeat(40) } });
    }
    if (target.endsWith("/git/blobs")) return jsonResponse({ sha: "e".repeat(40) }, 201);
    if (target.endsWith("/git/trees")) return jsonResponse({ sha: "f".repeat(40) }, 201);
    if (target.endsWith("/git/commits")) return jsonResponse({ sha: commitSha }, 201);
    if (target.includes("/git/ref/heads/") && target.includes("fix-chat-sync") && options.method === "PATCH") {
      return jsonResponse({ object: { sha: commitSha } });
    }
    if (target.endsWith("/pulls")) return jsonResponse({
      number: 53, html_url: "https://github.com/alhmdanybdhmhmwd-cmd/siraj-api-2026/pull/53"
    }, 201);
    throw new Error("unexpected_github_request");
  };

  const branchResult = await createGuardianRepairBranch(env, "fix-chat-sync", "BARQ Admin", SHA, fetchImpl, NOW);
  assert.equal(branchResult.ok, true);
  const commitResult = await commitGuardianRepair(env, {
    projectKey: "BARQ Admin", slug: "fix-chat-sync", expectedHeadSha: expectedHead,
    files: [{ path: "admin/guardian_recovery.js", content: "export const recovered = true;" }]
  }, fetchImpl, NOW);
  assert.deepEqual(commitResult, {
    ok: true, branch: "barq-brain/repair/admin/fix-chat-sync", commitSha
  });
  const prResult = await openGuardianRepairPullRequest(env, "fix-chat-sync", "BARQ Admin", fetchImpl, NOW);
  assert.deepEqual(prResult, {
    ok: true, number: 53,
    url: "https://github.com/alhmdanybdhmhmwd-cmd/siraj-api-2026/pull/53",
    draft: true
  });
  assert.ok(calls.every(call => call.authorization === undefined ||
    call.authorization.startsWith("Bearer ")));
  assert.equal(calls.filter(call => call.target.includes("/access_tokens")).length, 0);
  assert.ok(calls.some(call => call.target.endsWith("/pulls") && call.method === "POST"));
});

test("Guardian rejects an expired installation token response and sanitizes GitHub errors", async () => {
  const env = await appEnv();
  const expired = await createGuardianRepairBranch(env, "expired-token", "BARQ Admin", SHA, async () =>
    jsonResponse({
      token: "ghs_" + "x".repeat(40),
      expires_at: new Date(NOW - 1000).toISOString()
    }, 201), NOW);
  assert.deepEqual(expired, { ok: false, reasonCode: "github_app_invalid_response" });

  const denied = await createGuardianRepairBranch(env, "permission-denied", "BARQ Admin", SHA, async url => {
    if (String(url).includes("/access_tokens")) return jsonResponse({
      token: "ghs_" + "x".repeat(40),
      expires_at: new Date(NOW + 3600000).toISOString()
    }, 201);
    return jsonResponse({ message: "private server detail must not escape" }, 403);
  }, NOW);
  assert.deepEqual(denied, { ok: false, reasonCode: "github_app_permission_denied" });
  assert.equal(JSON.stringify(denied).includes("private server detail"), false);
});


test("Guardian uses the securely linked owner token without requiring a private App key", async () => {
  const env = { GITHUB_APP_USER_ACCESS_TOKEN: "ghu_" + "x".repeat(36) };
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).includes("/git/ref/heads/")) return jsonResponse({
      ref: "refs/heads/feat/barq-admin-performance-smoothness-2026-12-10",
      object: { type: "commit", sha: SHA }
    });
    return jsonResponse({ ref: "refs/heads/barq-brain/repair/device-flow", object: { sha: SHA } }, 201);
  };
  const result = await createGuardianRepairBranch(env, "device-flow", "BARQ Admin", SHA, fetchImpl, NOW);
  assert.deepEqual(result, {
    ok: true, branch: "barq-brain/repair/admin/device-flow", baseSha: SHA
  });
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => call.options.headers.Authorization === "Bearer " + env.GITHUB_APP_USER_ACCESS_TOKEN));
  assert.equal(calls.some(call => call.url.includes("/access_tokens")), false);
});

test("Guardian closes only its own open draft repair PR and retains the branch", async () => {
  const env = { GITHUB_APP_USER_ACCESS_TOKEN: "ghu_" + "x".repeat(36) };
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).includes("/pulls?state=open")) return jsonResponse([{
      number: 91, state: "open", draft: true,
      head: { ref: "barq-brain/repair/admin/fix-safe-check", repo: { full_name: "alhmdanybdhmhmwd-cmd/siraj-api-2026" } },
      base: { ref: "feat/barq-admin-performance-smoothness-2026-12-10" }
    }]);
    if (String(url).endsWith("/pulls/91") && options.method === "PATCH") {
      return jsonResponse({ number: 91, state: "closed", merged: false });
    }
    throw new Error("unexpected_github_request");
  };
  const result = await closeGuardianRepairPullRequest(env, "barq-brain/repair/admin/fix-safe-check", fetchImpl, NOW);
  assert.deepEqual(result, {
    ok: true, number: 91, branch: "barq-brain/repair/admin/fix-safe-check",
    closed: true, merged: false
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].options.method, "PATCH");
  assert.deepEqual(JSON.parse(calls[1].options.body), { state: "closed" });
});

test("Guardian refuses to close a non-draft or unrelated pull request", async () => {
  const env = { GITHUB_APP_USER_ACCESS_TOKEN: "ghu_" + "x".repeat(36) };
  const result = await closeGuardianRepairPullRequest(env, "barq-brain/repair/admin/fix-safe-check", async () =>
    jsonResponse([{
      number: 92, state: "open", draft: false,
      head: { ref: "barq-brain/repair/admin/fix-safe-check", repo: { full_name: "alhmdanybdhmhmwd-cmd/siraj-api-2026" } },
      base: { ref: "feat/barq-admin-performance-smoothness-2026-12-10" }
    }]), NOW);
  assert.deepEqual(result, { ok: false, reasonCode: "guardian_repair_draft_pr_not_found" });
});
