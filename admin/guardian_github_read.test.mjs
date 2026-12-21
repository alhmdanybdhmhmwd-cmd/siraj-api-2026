import test from "node:test";
import assert from "node:assert/strict";
import { readGuardianGitHubFile, validateGuardianGitHubReadPath, parseGuardianGitHubReadRequest } from "./guardian_github_read.js";

const SHA = "a".repeat(40);
const TOKEN = "ghu_" + "x".repeat(40);
function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), { status });
}

test("GitHub live reader accepts source files in approved roots and rejects unsafe paths", () => {
  assert.equal(validateGuardianGitHubReadPath("admin/worker.test.mjs").ok, true);
  assert.equal(validateGuardianGitHubReadPath("android/lib/main.dart").ok, true);
  assert.equal(validateGuardianGitHubReadPath("../secrets.js").ok, false);
  assert.equal(validateGuardianGitHubReadPath("admin/.env").ok, false);
  assert.equal(validateGuardianGitHubReadPath("admin/migrations/0001.sql").ok, false);
  assert.equal(validateGuardianGitHubReadPath(".github/workflows/build.yml").ok, false);
  assert.equal(validateGuardianGitHubReadPath("admin/../../README.md").ok, false);
  assert.equal(validateGuardianGitHubReadPath("admin/image.png").ok, false);
});

test("GitHub live reader returns only the first thirty lines from the pinned raw URL", async () => {
  const calls = [];
  const source = Array.from({ length: 40 }, (_, i) => "line " + (i + 1)).join("\n");
  const result = await readGuardianGitHubFile(TOKEN, "admin/worker.test.mjs", async (url, options) => {
    calls.push({ url: String(url), options });
    if (String(url).includes("/branches/")) return jsonResponse({ commit: { sha: SHA } });
    return new Response(source, { status: 206 });
  });
  assert.equal(result.ok, true);
  assert.equal(result.content, Array.from({ length: 30 }, (_, i) => "line " + (i + 1)).join("\n"));
  assert.equal(result.linesReturned, 30);
  assert.equal(result.truncated, true);
  assert.equal(result.revision, SHA);
  assert.equal(result.branch, "feat/barq-admin-performance-smoothness-2026-12-10");
  assert.equal(calls.length, 2);
  assert.ok(calls[0].url.includes("/branches/feat%2Fbarq-admin-performance-smoothness-2026-12-10"));
  assert.ok(calls[1].url.includes("/" + SHA + "/admin/worker.test.mjs"));
  assert.equal(calls[1].options.headers.Range, "bytes=0-32767");
  assert.equal(calls[0].options.headers.Authorization, "Bearer " + TOKEN);
  assert.equal(result.url.includes("/blob/" + SHA + "/"), true);
});


test("GitHub live reader selects the BARQ consumer branch for Android source", async () => {
  const calls = [];
  const result = await readGuardianGitHubFile(TOKEN, "android/lib/main.dart", async (url) => {
    calls.push(String(url));
    if (String(url).includes("/branches/")) return jsonResponse({ commit: { sha: SHA } });
    return new Response("class BarqApp {}", { status: 206 });
  });
  assert.equal(result.ok, true);
  assert.equal(result.branch, "feat/barq-railway-ops-2026-12-06");
  assert.ok(calls[0].includes("/branches/feat%2Fbarq-railway-ops-2026-12-06"));
});

test("GitHub live reader preserves line boundaries across streamed chunks and stops after thirty lines", async () => {
  const source = Array.from({ length: 45 }, (_, i) => "stream line " + (i + 1)).join("\r\n");
  const bytes = new TextEncoder().encode(source);
  const chunks = [];
  for (let offset = 0; offset < bytes.length; offset += 17) {
    chunks.push(bytes.slice(offset, Math.min(offset + 17, bytes.length)));
  }
  let chunkIndex = 0;
  let cancelled = false;
  const stream = new ReadableStream({
    pull(controller) {
      if (chunkIndex >= chunks.length) controller.close();
      else controller.enqueue(chunks[chunkIndex++]);
    },
    cancel() { cancelled = true; }
  });
  const result = await readGuardianGitHubFile(TOKEN, "admin/worker.test.mjs", async url =>
    String(url).includes("/branches/")
      ? jsonResponse({ commit: { sha: SHA } })
      : new Response(stream, { status: 206 })
  );
  assert.equal(result.ok, true);
  assert.equal(result.linesReturned, 30);
  assert.equal(result.content, Array.from({ length: 30 }, (_, i) => "stream line " + (i + 1)).join("\n"));
  assert.equal(result.truncated, true);
  assert.equal(cancelled, true);
  assert.ok(chunkIndex < chunks.length, "reader consumed the entire source instead of cancelling after the excerpt");
});

test("GitHub live reader blocks oversized partial responses, invalid UTF-8, and secret-bearing excerpts", async () => {
  const branch = async () => jsonResponse({ commit: { sha: SHA } });
  const tooLarge = await readGuardianGitHubFile(TOKEN, "admin/worker.js", async (url) =>
    String(url).includes("/branches/") ? branch() : new Response("x".repeat(33000)));
  assert.equal(tooLarge.reasonCode, "github_read_partial_too_large");

  const binary = await readGuardianGitHubFile(TOKEN, "admin/worker.js", async (url) =>
    String(url).includes("/branches/") ? branch() :
      new Response(new Uint8Array([0xff, 0xfe])));
  assert.equal(binary.reasonCode, "github_read_file_not_utf8");

  const secret = await readGuardianGitHubFile(TOKEN, "admin/worker.js", async (url) =>
    String(url).includes("/branches/") ? branch() :
      new Response("const token = 'ghp_" + "x".repeat(40) + "';"));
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
