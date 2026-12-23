const GITHUB_API = "https://api.github.com";
const RAW_GITHUB = "https://raw.githubusercontent.com";
const REPOSITORY = "alhmdanybdhmhmwd-cmd/siraj-api-2026";
import { guardianRepairBaseBranch } from "./guardian_github_app.js";
const MAX_FILE_BYTES = 32 * 1024;
const MAX_LINES = 30;
const ALLOWED_ROOTS = new Set(["admin", "android", "api", "src", "test"]);
const ALLOWED_EXTENSION = /\.(?:js|mjs|ts|tsx|jsx|dart|py|md|mdx|json|yml|yaml|toml|sql|xml|gradle)$/i;
const BLOCKED_PATH = /(^|\/)(?:\.git|\.github|migrations?|node_modules|vendor|build|dist|coverage|secrets?|credentials?)(\/|$)|(^|\/)(?:\.env(?:\..*)?|google-services\.json|.*\.keystore|.*\.jks)$/i;
const SECRET_CONTENT = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bBearer\s+[A-Za-z0-9._~+\/-]{24,}/i
];

export function validateGuardianGitHubReadPath(path) {
  if (typeof path !== "string" || !path || path.length > 240 || path.startsWith("/") ||
      path.includes("\\") || path.split("/").some(part => !part || part === "." || part === "..")) {
    return { ok: false, reasonCode: "github_read_path_invalid" };
  }
  const [root] = path.split("/");
  if (!ALLOWED_ROOTS.has(root) || !ALLOWED_EXTENSION.test(path) || BLOCKED_PATH.test(path)) {
    return { ok: false, reasonCode: "github_read_path_not_allowed" };
  }
  return { ok: true, path };
}

async function readBoundedText(response, maxBytes, maxLines) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  if (!response?.body?.getReader) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    const boundedBytes = bytes.subarray(0, maxBytes);
    let text;
    try { text = decoder.decode(boundedBytes); } catch {
      return { ok: false, reasonCode: "github_read_file_not_utf8" };
    }
    const boundary = text.split(/\r?\n/);
    if (boundary.length > maxLines) return { ok: true, text: boundary.slice(0, maxLines).join("\n"), truncated: true };
    if (bytes.byteLength > maxBytes) return { ok: false, reasonCode: "github_read_partial_too_large" };
    return { ok: true, text };
  }
  const reader = response.body.getReader();
  let text = "";
  let bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const remaining = maxBytes - bytes;
      const chunk = value.subarray(0, Math.max(0, remaining));
      bytes += chunk.byteLength;
      text += decoder.decode(chunk, { stream: true });
      const lines = text.split(/\r?\n/);
      if (lines.length > maxLines) {
        await reader.cancel();
        return { ok: true, text: lines.slice(0, maxLines).join("\n"), truncated: true };
      }
      if (chunk.byteLength < value.byteLength || bytes >= maxBytes) {
        await reader.cancel();
        return { ok: false, reasonCode: "github_read_partial_too_large" };
      }
    }
    text += decoder.decode();
    return { ok: true, text, truncated: false };
  } catch {
    try { await reader.cancel(); } catch {}
    return { ok: false, reasonCode: "github_read_file_not_utf8" };
  }
}

function containsLikelySecret(content) {
  return SECRET_CONTENT.some(pattern => pattern.test(content));
}

export async function readGuardianGitHubFile(accessToken, path, fetchImpl = fetch) {
  const checked = validateGuardianGitHubReadPath(path);
  if (!checked.ok) return { ok: false, reasonCode: checked.reasonCode };
  if (typeof accessToken !== "string" || accessToken.length < 20) {
    return { ok: false, reasonCode: "github_read_not_connected" };
  }
  const projectKey = checked.path.startsWith("admin/") ? "BARQ Admin" : "BARQ";
  const baseBranch = guardianRepairBaseBranch(projectKey);
  if (!baseBranch) return { ok: false, reasonCode: "github_read_project_branch_unavailable" };
  const headers = {
    Authorization: "Bearer " + accessToken,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28"
  };
  let branchResponse;
  try {
    branchResponse = await fetchImpl(GITHUB_API + "/repos/" + REPOSITORY + "/branches/" +
      encodeURIComponent(baseBranch), { headers });
  } catch {
    return { ok: false, reasonCode: "github_read_network_unavailable" };
  }
  if (!branchResponse?.ok) {
    return { ok: false, reasonCode: branchResponse?.status === 401 || branchResponse?.status === 403
      ? "github_read_access_denied" : "github_read_branch_unavailable" };
  }
  let branch;
  try { branch = await branchResponse.json(); } catch {
    return { ok: false, reasonCode: "github_read_invalid_branch_response" };
  }
  const revision = branch?.commit?.sha;
  if (typeof revision !== "string" || !/^[a-f0-9]{40}$/i.test(revision)) {
    return { ok: false, reasonCode: "github_read_revision_unavailable" };
  }
  let fileResponse;
  try {
    const encodedPath = checked.path.split("/").map(encodeURIComponent).join("/");
    fileResponse = await fetchImpl(RAW_GITHUB + "/" + REPOSITORY + "/" +
      revision + "/" + encodedPath, { headers: { Authorization: headers.Authorization,
        Range: "bytes=0-" + (MAX_FILE_BYTES - 1) } });
  } catch {
    return { ok: false, reasonCode: "github_read_network_unavailable" };
  }
  if (!fileResponse?.ok) {
    return { ok: false, reasonCode: fileResponse?.status === 401 || fileResponse?.status === 403
      ? "github_read_access_denied" : fileResponse?.status === 404
        ? "github_read_file_not_found" : "github_read_file_unavailable" };
  }
  const bounded = await readBoundedText(fileResponse, MAX_FILE_BYTES, MAX_LINES);
  if (!bounded.ok) return bounded;
  const lines = bounded.text.split(/\r?\n/);
  const content = lines.slice(0, MAX_LINES).join("\n");
  if (containsLikelySecret(content)) {
    return { ok: false, reasonCode: "github_read_sensitive_content_blocked" };
  }
  return {
    ok: true,
    repository: REPOSITORY,
    branch: baseBranch,
    revision: revision.toLowerCase(),
    path: checked.path,
    content,
    linesReturned: Math.min(lines.length, MAX_LINES),
    truncated: bounded.truncated || lines.length > MAX_LINES,
    url: "https://github.com/" + REPOSITORY + "/blob/" + revision + "/" + checked.path
  };
}

export function parseGuardianGitHubReadRequest(message) {
  if (typeof message !== "string" ||
      !/(?:github|repository|repo|مستودع|المستودع|ملف|file)/i.test(message) ||
      !/(?:read|open|show|fetch|اقرأ|افتح|اعرض|قراءة)/i.test(message)) return null;
  const match = message.match(/(?:^|[\s\\`"'(])((?:admin|android|api|src|test)\/[A-Za-z0-9_./-]+\.[A-Za-z0-9]+)/);
  if (!match) return null;
  return { path: match[1] };
}
