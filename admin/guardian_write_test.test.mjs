import test from "node:test";
import assert from "node:assert/strict";
import { runGuardianWriteTest, verifyGuardianWriteTest } from "./guardian_write_test.js";

const baseSha = "a".repeat(40);
const commitSha = "b".repeat(40);
const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("Guardian write probe creates only the fixed test branch, marker file, and Draft PR", async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || "GET", body: init.body ? JSON.parse(init.body) : null });
    if (String(url).endsWith("/branches/feat%2Fbarq-guardian-brain-execution-2026-12-10")) return response({ commit: { sha: baseSha } });
    if (String(url).endsWith("/git/refs")) return response({ ref: "refs/heads/test/guardian-write-check-2026-12-10" }, 201);
    if (String(url).includes("/contents/BARQ_GUARDIAN_WRITE_TEST.md?ref=")) return response({ commit: { sha: commitSha } }, 201);
    if (String(url).endsWith("/pulls")) return response({ number: 123, html_url: "https://github.com/alhmdanybdhmhmwd-cmd/siraj-api-2026/pull/123", state: "open", draft: true, merged_at: null }, 201);
    throw new Error("unexpected GitHub request: " + url);
  };
  const result = await runGuardianWriteTest({ token: "ghu_test_token_1234567890", fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(result.branchName, "test/guardian-write-check-2026-12-10");
  assert.equal(result.pullRequestNumber, 123);
  assert.equal(result.merged, false);
  assert.equal(result.deployed, false);
  assert.equal(calls.length, 4);
  assert.equal(calls[1].body.sha, baseSha);
  assert.equal(calls[2].body.branch, "test/guardian-write-check-2026-12-10");
  assert.equal(calls[2].body.content, Buffer.from("BARQ Guardian write test\n").toString("base64"));
  assert.equal(calls[3].body.base, "feat/barq-guardian-brain-execution-2026-12-10");
  assert.equal(calls[3].body.draft, true);
  assert.ok(calls.every(call => !call.url.includes("/git/refs/heads/feat%2Fbarq-guardian-brain-execution-2026-12-10")));
});

test("Guardian write probe stops safely when the fixed test branch already exists", async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || "GET" });
    if (String(url).includes("/branches/")) return response({ commit: { sha: baseSha } });
    if (String(url).endsWith("/git/refs")) return response({ message: "Reference already exists" }, 422);
    throw new Error("write continued after branch conflict");
  };
  const result = await runGuardianWriteTest({ token: "ghu_test_token_1234567890", fetchImpl });
  assert.equal(result.ok, false);
  assert.equal(result.reasonCode, "github_test_branch_already_exists");
  assert.equal(calls.length, 2);
});

test("Guardian write verification checks branch, exact file content, and unmerged Draft PR", async () => {
  const fetchImpl = async url => {
    const value = String(url);
    if (value.includes("/branches/")) return response({ commit: { sha: baseSha } });
    if (value.includes("/contents/BARQ_GUARDIAN_WRITE_TEST.md")) return response({ content: Buffer.from("BARQ Guardian write test\n").toString("base64") });
    if (value.includes("/pulls?")) return response([{ number: 123, html_url: "https://github.com/alhmdanybdhmhmwd-cmd/siraj-api-2026/pull/123", state: "open", draft: true, merged_at: null }]);
    throw new Error("unexpected verification request: " + value);
  };
  const result = await verifyGuardianWriteTest({ token: "ghu_test_token_1234567890", fetchImpl });
  assert.equal(result.ok, true);
  assert.ok(result.summary.includes("BARQ Guardian write test"));
});

test("Guardian write probe refuses to run without a connected write credential", async () => {
  let called = false;
  const result = await runGuardianWriteTest({ token: null, fetchImpl: async () => { called = true; } });
  assert.equal(result.ok, false);
  assert.equal(result.reasonCode, "github_write_token_unavailable");
  assert.equal(called, false);
});

test("Guardian write preflight verifies the exact base and confirms the test branch is unused without writing", async () => {
  const calls = [];
  const fetchImpl = async url => {
    calls.push(String(url));
    if (String(url).includes("/branches/feat%2Fbarq-guardian-brain-execution-2026-12-10")) return response({ commit: { sha: baseSha } });
    if (String(url).includes("/branches/test%2Fguardian-write-check-2026-12-10")) return response({ message: "Not Found" }, 404);
    throw new Error("unexpected preflight request: " + url);
  };
  const { inspectGuardianWriteTest } = await import("./guardian_write_test.js");
  const result = await inspectGuardianWriteTest({ token: "ghu_test_token_1234567890", fetchImpl });
  assert.equal(result.ok, true);
  assert.match(result.summary, /testBranchAvailable/);
  assert.equal(calls.length, 2);
});
