import test from "node:test";
import assert from "node:assert/strict";
import { readGuardianGitHubFile, validateGuardianGitHubReadPath, parseGuardianGitHubReadRequest } from "./guardian_github_read.js";

const SHA = "a".repeat(40);
const TOKEN = "ghu_" + "x".repeat(40);
function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), { status });
}
function base64(value) {
  return btoa(Array.from(new TextEncoder().encode(value), byte => String.fromCharCode(byte)).join(""));
}

test("GitHub live reader accepts source files in the approved repository roots", () => {
  assert.equal(validateGuardianGitHubReadPath("admin/worker.test.mjs").ok, true);
  assert.equal(validateGuardianGitHubReadPath("android/lib/main.dart").ok, true);
  assert.equal(validateGuardianGitHubReadPath("../secrets.js").ok, false);
  assert.equal(validateGuardianGitHubReadPath("admin/.env").ok, false);
  assert.equal(validateGuardianGitHubReadPath("admin/migrations/0001.sql").ok, false);
  assert.equal(validateGuardianGitHubReadPath(".github/workflows/build.yml").ok, false);
  assert.equal(validateGuardianGitHubReadPath("admin/../../README.md").ok, false);
  assert.equal(validateGuardianGitHubReadPath("admin/image.png").ok, false);
});

test("GitHub live reader resolves branch head and fetches file pinned to immutable SHA", async () => {
  const calls = [];
  const content = "export const barqBrain = 'live GitHub read';\n";
  const result = await readGuardianGitHubFile(TOKEN, "admin/worker.test.mjs", async (url, options) => {
    calls.push({ url: String(url), options });
    if (String(url).includes("/branches/")) {
      return jsonResponse({ commit: { sha: SHA } });
    }
    return jsonResponse({
      type: "file", encoding: "base64", size: new TextEncoder().encode(content).length,
      content: base64(content), sha: "b".repeat(40)
    });
  });
  assert.equal(result.ok, true);
  assert.equal(result.content, content);
  assert.equal(result.revision, SHA);
  assert.equal(calls.length, 2);
  assert.ok(calls[1].url.endsWith("/contents/admin/worker.test.mjs?ref=" + SHA));
  assert.equal(calls[0].options.headers.Authorization, "Bearer " + TOKEN);
  assert.equal(result.url.includes("/blob/" + SHA + "/"), true);
});

test("GitHub live reader blocks oversized, non-text, and secret-bearing content", async () => {
  const branch = async () => jsonResponse({ commit: { sha: SHA } });
  const tooLarge = await readGuardianGitHubFile(TOKEN, "admin/worker.js", async (url) =>
    String(url).includes("/branches/") ? branch() :
      jsonResponse({ type: "file", encoding: "base64", size: 40000, content: base64("x") }));
  assert.equal(tooLarge.reasonCode, "github_read_file_too_large");

  const binary = await readGuardianGitHubFile(TOKEN, "admin/worker.js", async (url) =>
    String(url).includes("/branches/") ? branch() :
      jsonResponse({ type: "file", encoding: "base64", size: 1, content: "////" }));
  assert.equal(binary.reasonCode, "github_read_file_not_utf8");

  const secret = await readGuardianGitHubFile(TOKEN, "admin/worker.js", async (url) =>
    String(url).includes("/branches/") ? branch() :
      jsonResponse({ type: "file", encoding: "base64", size: 50,
        content: base64("const token = 'ghp_" + "x".repeat(40) + "';") }));
  assert.equal(secret.reasonCode, "github_read_sensitive_content_blocked");
});

test("GitHub live reader fails closed when GitHub access or branch resolution fails", async () => {
  assert.deepEqual(await readGuardianGitHubFile("", "admin/worker.js"), {
    ok: false, reasonCode: "github_read_not_connected"
  });
  const denied = await readGuardianGitHubFile(TOKEN, "admin/worker.js",
    async () => jsonResponse({}, 403));
  assert.equal(denied.reasonCode, "github_read_access_denied");
  const noBranch = await readGuardianGitHubFile(TOKEN, "admin/worker.js",
    async () => jsonResponse({}));
  assert.equal(noBranch.reasonCode, "github_read_revision_unavailable");
});

test("GitHub read intent parser requires an explicit read action and repository file path", () => {
  assert.deepEqual(parseGuardianGitHubReadRequest(
    "افتح الملف admin/worker.test.mjs من مستودع GitHub"
  ), { path: "admin/worker.test.mjs" });
  assert.deepEqual(parseGuardianGitHubReadRequest(
    "Read file admin/worker.test.mjs from GitHub"
  ), { path: "admin/worker.test.mjs" });
  assert.equal(parseGuardianGitHubReadRequest("هل GitHub متصل؟"), null);
  assert.equal(parseGuardianGitHubReadRequest("عدّل الملف admin/worker.js"), null);
});
