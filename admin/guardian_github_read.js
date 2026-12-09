const GITHUB_API = "https://api.github.com";
const REPOSITORY = "alhmdanybdhmhmwd-cmd/siraj-api-2026";
const BASE_BRANCH = "feat/barq-railway-ops-2026-12-06";
const MAX_FILE_BYTES = 32 * 1024;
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

function decodeBase64Utf8(value) {
  const binary = atob(value.replace(/\s/g, ""));
  const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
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
  const headers = {
    Authorization: "Bearer " + accessToken,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28"
  };
  let branchResponse;
  try {
    branchResponse = await fetchImpl(GITHUB_API + "/repos/" + REPOSITORY + "/branches/" +
      encodeURIComponent(BASE_BRANCH), { headers });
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
    fileResponse = await fetchImpl(GITHUB_API + "/repos/" + REPOSITORY +
      "/contents/" + encodedPath + "?ref=" + revision, { headers });
  } catch {
    return { ok: false, reasonCode: "github_read_network_unavailable" };
  }
  if (!fileResponse?.ok) {
    return { ok: false, reasonCode: fileResponse?.status === 401 || fileResponse?.status === 403
      ? "github_read_access_denied" : fileResponse?.status === 404
        ? "github_read_file_not_found" : "github_read_file_unavailable" };
  }
  let file;
  try { file = await fileResponse.json(); } catch {
    return { ok: false, reasonCode: "github_read_invalid_file_response" };
  }
  if (file?.type !== "file" || file?.encoding !== "base64" || typeof file.content !== "string") {
    return { ok: false, reasonCode: "github_read_unsupported_file" };
  }
  if (Number.isSafeInteger(file.size) && file.size > MAX_FILE_BYTES) {
    return { ok: false, reasonCode: "github_read_file_too_large" };
  }
  let content;
  try { content = decodeBase64Utf8(file.content); } catch {
    return { ok: false, reasonCode: "github_read_file_not_utf8" };
  }
  if (new TextEncoder().encode(content).byteLength > MAX_FILE_BYTES) {
    return { ok: false, reasonCode: "github_read_file_too_large" };
  }
  if (containsLikelySecret(content)) {
    return { ok: false, reasonCode: "github_read_sensitive_content_blocked" };
  }
  return {
    ok: true,
    repository: REPOSITORY,
    branch: BASE_BRANCH,
    revision: revision.toLowerCase(),
    path: checked.path,
    content,
    url: "https://github.com/" + REPOSITORY + "/blob/" + revision + "/" + checked.path
  };
}

export function parseGuardianGitHubReadRequest(message) {
  if (typeof message !== "string" ||
      !/(?:github|repository|repo|مستودع|المستودع|ملف|file)/i.test(message) ||
      !/(?:read|open|show|fetch|اقرأ|افتح|اعرض|قراءة)/i.test(message)) return null;
  const match = message.match(/(?:^|[\s\`"'(])((?:admin|android|api|src|test)\/[A-Za-z0-9_./-]+\.[A-Za-z0-9]+)/);
  if (!match) return null;
  return { path: match[1] };
}
