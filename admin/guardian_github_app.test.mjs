import test from "node:test";
import assert from "node:assert/strict";
import {
  createGuardianGitHubAppJwt,
  validateGuardianRepairRequest,
  createGuardianRepairBranch,
  commitGuardianRepair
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

test("Guardian validates only bounded, allowlisted repair files and safe slugs", () => {
  const good = validateGuardianRepairRequest({
    slug: "fix-chat-sync",
    expectedHeadSha: SHA,
    files: [{ path: "admin/guardian_recovery.js", content: "export const safe = true;" }]
  });
  assert.equal(good.ok, true);
  assert.equal(good.value.expectedHeadSha, SHA);
  for (const bad of [
    { slug: "../main", expectedHeadSha: SHA, files: [{ path: "admin/guardian_x.js", content: "" }] },
    { slug: "valid", expectedHeadSha: "bad", files: [{ path: "admin/guardian_x.js", content: "" }] },
    { slug: "valid", expectedHeadSha: SHA, files: [{ path: "src/index.js", content: "" }] },
    { slug: "valid", expectedHeadSha: SHA, files: [{ path: "admin/worker.js", content: "" }] },
    { slug: "valid", expectedHeadSha: SHA, files: [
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

test("Guardian creates repair branches only from the trusted base ref", async () => {
  const env = await appEnv();
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    if (String(url).includes("/access_tokens")) return jsonResponse({
      token: "ghs_" + "x".repeat(40), expires_at: new Date(NOW + 3600000).toISOString()
    }, 201);
    if (String(url).includes("/git/ref/heads/")) return jsonResponse({
      ref: "refs/heads/fix/barq-brain-contextual-memory-2026-12-05",
      object: { type: "commit", sha: SHA }
    });
    return jsonResponse({ ref: "refs/heads/barq-brain/repair/fix-chat-sync", object: { sha: SHA } }, 201);
  };
  const result = await createGuardianRepairBranch(env, "fix-chat-sync", fetchImpl, NOW);
  assert.deepEqual(result, {
    ok: true, branch: "barq-brain/repair/fix-chat-sync", baseSha: SHA
  });
  assert.equal(calls.length, 3);
  const tokenRequest = JSON.parse(calls[0].options.body);
  assert.deepEqual(tokenRequest.repositories, ["siraj-api-2026"]);
  assert.deepEqual(tokenRequest.permissions, {
    contents: "write", pull_requests: "write", actions: "read"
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
      ref: "refs/heads/barq-brain/repair/fix-chat-sync",
      object: { type: "commit", sha: "b".repeat(40) }
    });
  };
  const result = await commitGuardianRepair(env, {
    slug: "fix-chat-sync", expectedHeadSha: SHA,
    files: [{ path: "admin/guardian_recovery.js", content: "safe" }]
  }, fetchImpl, NOW);
  assert.deepEqual(result, { ok: false, reasonCode: "guardian_repair_head_changed" });
  assert.equal(writeCalls, 1);
});

test("Guardian rejects out-of-scope paths before requesting an installation token", async () => {
  let calls = 0;
  const result = await commitGuardianRepair({}, {
    slug: "fix-chat-sync", expectedHeadSha: SHA,
    files: [{ path: "admin/worker.js", content: "unsafe broad edit" }]
  }, async () => { calls++; throw new Error("must not fetch"); }, NOW);
  assert.deepEqual(result, {
    ok: false, reasonCode: "guardian_repair_path_or_content_not_allowed"
  });
  assert.equal(calls, 0);
});
