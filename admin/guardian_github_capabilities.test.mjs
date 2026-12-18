import test from "node:test";
import assert from "node:assert/strict";
import { inspectGuardianGitHubCapabilities } from "./guardian_github_capabilities.js";

const TOKEN = "ghu_" + "x".repeat(40);
const REPO = "alhmdanybdhmhmwd-cmd/siraj-api-2026";

function jsonResponse(value, status = 200, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get(name) { return headers[name.toLowerCase()] ?? null; } },
    async json() { return value; }
  };
}

function fixtureFetch({ push = true, pullsStatus = 200, workflowsStatus = 200, scopes = "repo, workflow" } = {}) {
  return async (url, options) => {
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, "Bearer " + TOKEN);
    if (String(url).endsWith("/user")) {
      return jsonResponse({ id: 123, login: "owner" }, 200,
        scopes == null ? {} : { "x-oauth-scopes": scopes });
    }
    if (String(url).endsWith("/repos/" + REPO)) {
      return jsonResponse({ full_name: REPO, permissions: { push } });
    }
    if (String(url).includes("/pulls?")) return jsonResponse([], pullsStatus);
    if (String(url).includes("/actions/workflows?")) return jsonResponse({ total_count: 0, workflows: [] }, workflowsStatus);
    throw new Error("unexpected_endpoint");
  };
}

test("read-only GitHub diagnostics distinguish proven permissions from unproven writes", async () => {
  const result = await inspectGuardianGitHubCapabilities(TOKEN, fixtureFetch());
  assert.equal(result.ok, true);
  assert.equal(result.login, "owner");
  assert.equal(result.capabilities.contentsWrite.status, "unknown");
  assert.deepEqual(result.capabilities.repositoryPushAccess, {
    status: "granted", reason: "github_repository_role_push"
  });
  assert.equal(result.capabilities.pullRequestsRead.status, "granted");
  assert.equal(result.capabilities.actionsRead.status, "granted");
  assert.equal(result.capabilities.pullRequestsWrite.status, "unknown");
  assert.equal(result.capabilities.actionsWrite.status, "unknown");
  assert.equal(result.capabilities.workflowsWrite.status, "unknown");
  assert.deepEqual(result.scopes, ["repo", "workflow"]);
});

test("diagnostics report missing read and repository write access without guessing", async () => {
  const result = await inspectGuardianGitHubCapabilities(TOKEN,
    fixtureFetch({ push: false, pullsStatus: 403, workflowsStatus: 404 }));
  assert.equal(result.capabilities.contentsWrite.status, "unknown");
  assert.equal(result.capabilities.repositoryPushAccess.status, "missing");
  assert.equal(result.capabilities.pullRequestsRead.status, "missing");
  assert.equal(result.capabilities.actionsRead.status, "missing");
  assert.equal(result.capabilities.workflowsWrite.status, "unknown");
});

test("diagnostics preserve unknown when OAuth scopes are not exposed", async () => {
  const result = await inspectGuardianGitHubCapabilities(TOKEN,
    fixtureFetch({ scopes: null }));
  assert.equal(result.scopes, null);
  assert.equal(result.capabilities.actionsWrite.status, "unknown");
});

test("diagnostics redact credentials and convert network failures to unknown", async () => {
  const result = await inspectGuardianGitHubCapabilities(TOKEN, async () => {
    throw new Error("secret token " + TOKEN);
  });
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(TOKEN), false);
  assert.equal(serialized.includes("secret token"), false);
  assert.equal(result.capabilities.contentsWrite.status, "unknown");
  assert.equal(result.capabilities.repositoryPushAccess.status, "unknown");
  assert.equal(result.capabilities.actionsRead.status, "unknown");
});

test("diagnostics never call GitHub for an invalid credential", async () => {
  let calls = 0;
  const result = await inspectGuardianGitHubCapabilities("bad", async () => { calls++; });
  assert.equal(calls, 0);
  assert.equal(result.ok, false);
  assert.equal(result.capabilities.contentsWrite.status, "unknown");
});
