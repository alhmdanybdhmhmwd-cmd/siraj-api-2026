const GITHUB_API = "https://api.github.com";
const REPOSITORY = "alhmdanybdhmhmwd-cmd/siraj-api-2026";
const PROJECT_BASE_BRANCHES = Object.freeze({
  "BARQ": "feat/barq-railway-ops-2026-12-06",
  "BARQ Admin": "feat/barq-admin-performance-smoothness-2026-12-10"
});

export function guardianRepairBaseBranch(projectKey) {
  return PROJECT_BASE_BRANCHES[projectKey] || null;
}
const REPAIR_PREFIX = "barq-brain/repair/";
function repairProjectSegment(projectKey) {
  return projectKey === "BARQ" ? "barq" : projectKey === "BARQ Admin" ? "admin" : null;
}
function repairBranchName(projectKey, slug) {
  const segment = repairProjectSegment(projectKey);
  return segment ? REPAIR_PREFIX + segment + "/" + slug : null;
}
const MAX_FILES = 5;
const MAX_FILE_BYTES = 64 * 1024;
const PROJECT_ROOTS = {
  "BARQ": new Set(["android", "api", "src", "test"]),
  "BARQ Admin": new Set(["admin"])
};
const ALLOWED_SOURCE_EXTENSION = /\.(?:js|mjs|ts|tsx|jsx|dart|py|md|mdx)$/i;
const PROTECTED_REPAIR_PATH = /(^|\/)(?:migrations|node_modules|vendor|build|dist|coverage|\.git|\.github|secrets?|credentials?)(\/|$)|(^|\/)(?:\.env(?:\..*)?|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|gradle-wrapper\.properties|google-services\.json|firebase-admin[^/]*|service-account[^/]*)$/i;

export function isAllowedGuardianRepairPath(path, projectKey) {
  const allowedRoots = PROJECT_ROOTS[projectKey];
  if (!allowedRoots || typeof path !== "string" || !path || path.length > 200 ||
      /[\x00-\x1f\x7f]/.test(path) || path.includes("\\") ||
      path.startsWith("/")) return false;
  const segments = path.split("/");
  if (segments.some(segment => !segment || segment === "." || segment === ".." || segment.startsWith("."))) return false;
  if (!allowedRoots.has(segments[0]) || PROTECTED_REPAIR_PATH.test(path) ||
      !ALLOWED_SOURCE_EXTENSION.test(path)) return false;
  const filename = segments[segments.length - 1];
  if (/google-services|firebase-admin|service-account|credentials|secrets?/i.test(filename)) return false;
  return true;
}

function fail(reasonCode) {
  return { ok: false, reasonCode };
}

function base64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function encodeDerLength(length) {
  if (length < 128) return Uint8Array.of(length);
  const bytes = [];
  for (let value = length; value > 0; value = Math.floor(value / 256)) bytes.unshift(value & 255);
  return Uint8Array.of(0x80 | bytes.length, ...bytes);
}

function wrapPkcs1AsPkcs8(pkcs1) {
  const algorithm = Uint8Array.from([
    0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00
  ]);
  const version = Uint8Array.of(0x02, 0x01, 0x00);
  const octet = Uint8Array.from([0x04, ...encodeDerLength(pkcs1.length), ...pkcs1]);
  const body = Uint8Array.from([...version, ...algorithm, ...octet]);
  return Uint8Array.from([0x30, ...encodeDerLength(body.length), ...body]);
}

function pemBytes(pem) {
  if (typeof pem !== "string" || !pem.includes("PRIVATE KEY-----")) {
    throw new Error("invalid_private_key");
  }
  const pkcs1 = pem.includes("BEGIN RSA PRIVATE KEY");
  const encoded = pem.replace(/-----BEGIN [^-]+-----|-----END [^-]+-----|\s/g, "");
  const binary = atob(encoded);
  const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
  return pkcs1 ? wrapPkcs1AsPkcs8(bytes) : bytes;
}

function validAppConfig(env) {
  return typeof env?.GITHUB_APP_ID === "string" && /^\d{1,20}$/.test(env.GITHUB_APP_ID) &&
    typeof env?.GITHUB_APP_INSTALLATION_ID === "string" &&
    /^\d{1,20}$/.test(env.GITHUB_APP_INSTALLATION_ID) &&
    typeof env?.GITHUB_APP_PRIVATE_KEY === "string" &&
    env.GITHUB_APP_PRIVATE_KEY.includes("PRIVATE KEY-----");
}

export function validateGuardianRepairRequest(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      typeof input.slug !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+){0,5}$/.test(input.slug) ||
      !Object.hasOwn(PROJECT_ROOTS, input.projectKey) ||
      typeof input.expectedHeadSha !== "string" || !/^[a-f0-9]{40}$/i.test(input.expectedHeadSha) ||
      !Array.isArray(input.files) || input.files.length < 1 || input.files.length > MAX_FILES) {
    return fail("guardian_repair_invalid_request");
  }
  const seen = new Set();
  const files = [];
  for (const file of input.files) {
    if (!file || typeof file !== "object" || typeof file.path !== "string" ||
        !isAllowedGuardianRepairPath(file.path, input.projectKey) || seen.has(file.path) ||
        typeof file.content !== "string" || new TextEncoder().encode(file.content).byteLength > MAX_FILE_BYTES) {
      return fail("guardian_repair_path_or_content_not_allowed");
    }
    seen.add(file.path);
    files.push({ path: file.path, content: file.content });
  }
  return { ok: true, value: {
    projectKey: input.projectKey,
    slug: input.slug,
    expectedHeadSha: input.expectedHeadSha.toLowerCase(),
    files
  } };
}

export async function createGuardianGitHubAppJwt(env, now = Date.now(), cryptoImpl = crypto) {
  if (!validAppConfig(env)) throw new Error("github_app_not_configured");
  const issuedAt = Math.floor(now / 1000) - 60;
  const header = base64Url(new TextEncoder().encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const payload = base64Url(new TextEncoder().encode(JSON.stringify({
    iat: issuedAt, exp: issuedAt + 540, iss: env.GITHUB_APP_ID
  })));
  const unsigned = header + "." + payload;
  const key = await cryptoImpl.subtle.importKey("pkcs8", pemBytes(env.GITHUB_APP_PRIVATE_KEY), {
    name: "RSASSA-PKCS1-v1_5", hash: "SHA-256"
  }, false, ["sign"]);
  const signature = await cryptoImpl.subtle.sign("RSASSA-PKCS1-v1_5", key,
    new TextEncoder().encode(unsigned));
  return unsigned + "." + base64Url(new Uint8Array(signature));
}

async function getInstallationToken(env, fetchImpl, now) {
  // Device-authorized owner token is stored encrypted by BARQ Admin and is
  // already constrained by the GitHub App installation permissions.
  if (typeof env?.GITHUB_APP_USER_ACCESS_TOKEN === "string" &&
      env.GITHUB_APP_USER_ACCESS_TOKEN.length >= 20 &&
      env.GITHUB_APP_USER_ACCESS_TOKEN.length <= 512) {
    return { ok: true, token: env.GITHUB_APP_USER_ACCESS_TOKEN };
  }
  if (!validAppConfig(env)) return fail("github_app_not_configured");
  let jwt;
  try {
    jwt = await createGuardianGitHubAppJwt(env, now);
  } catch {
    return fail("github_app_key_invalid");
  }
  let response;
  try {
    response = await fetchImpl(
      GITHUB_API + "/app/installations/" + env.GITHUB_APP_INSTALLATION_ID + "/access_tokens",
      {
        method: "POST",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: "Bearer " + jwt,
          "X-GitHub-Api-Version": "2022-11-28",
          "Content-Type": "application/json",
          "User-Agent": "BARQ-Guardian"
        },
        body: JSON.stringify({
          repositories: ["siraj-api-2026"],
          permissions: { contents: "write", pull_requests: "write", actions: "write", workflows: "write" }
        }),
        redirect: "error",
        signal: AbortSignal.timeout(8000)
      }
    );
  } catch {
    return fail("github_app_token_unavailable");
  }
  if (!response || response.status !== 201) return fail("github_app_token_rejected");
  let value;
  try { value = await response.json(); } catch { return fail("github_app_invalid_response"); }
  const expiry = Date.parse(value?.expires_at || "");
  if (typeof value?.token !== "string" || value.token.length < 20 ||
      !Number.isFinite(expiry) || expiry <= now + 60_000) {
    return fail("github_app_invalid_response");
  }
  return { ok: true, token: value.token };
}

async function apiRequest(fetchImpl, token, path, method = "GET", body = undefined) {
  let response;
  try {
    response = await fetchImpl(GITHUB_API + path, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: "Bearer " + token,
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
        "User-Agent": "BARQ-Guardian"
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error",
      signal: AbortSignal.timeout(10000)
    });
  } catch {
    return fail("github_app_api_unavailable");
  }
  if (!response || response.status < 200 || response.status >= 300) {
    return fail(response?.status === 401 ? "github_app_token_expired" :
      response?.status === 403 || response?.status === 429 ? "github_app_permission_denied" :
      "github_app_api_rejected");
  }
  try { return { ok: true, value: await response.json() }; }
  catch { return fail("github_app_invalid_response"); }
}

export async function createGuardianRepairBranch(env, slug, projectKey, expectedBaseSha, fetchImpl = fetch, now = Date.now()) {
  if (typeof slug !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+){0,5}$/.test(slug) ||
      !repairProjectSegment(projectKey) || !/^[a-f0-9]{40}$/i.test(expectedBaseSha || "")) {
    return fail("guardian_repair_invalid_branch");
  }
  const baseBranch = guardianRepairBaseBranch(projectKey);
  if (!baseBranch) return fail("guardian_repair_invalid_branch");
  const auth = await getInstallationToken(env, fetchImpl, now);
  if (!auth.ok) return auth;
  const ref = await apiRequest(fetchImpl, auth.token,
    "/repos/" + REPOSITORY + "/git/ref/heads/" + encodeURIComponent(baseBranch));
  if (!ref.ok) return ref;
  const baseSha = ref.value?.object?.sha;
  if (ref.value?.ref !== "refs/heads/" + baseBranch || ref.value?.object?.type !== "commit" ||
      typeof baseSha !== "string" || !/^[a-f0-9]{40}$/i.test(baseSha)) {
    return fail("guardian_repair_untrusted_base");
  }
  if (baseSha.toLowerCase() !== expectedBaseSha.toLowerCase()) {
    return fail("guardian_repair_base_changed_reapprove");
  }
  const branch = repairBranchName(projectKey, slug);
  const created = await apiRequest(fetchImpl, auth.token,
    "/repos/" + REPOSITORY + "/git/refs", "POST", {
      ref: "refs/heads/" + branch, sha: baseSha
    });
  if (!created.ok) return created;
  return { ok: true, branch, baseSha: baseSha.toLowerCase() };
}

export async function commitGuardianRepair(env, input, fetchImpl = fetch, now = Date.now()) {
  const validated = validateGuardianRepairRequest(input);
  if (!validated.ok) return validated;
  const auth = await getInstallationToken(env, fetchImpl, now);
  if (!auth.ok) return auth;
  const { projectKey, slug, expectedHeadSha, files } = validated.value;
  const branch = repairBranchName(projectKey, slug);
  const refPath = "/repos/" + REPOSITORY + "/git/ref/heads/" + encodeURIComponent(branch);
  const head = await apiRequest(fetchImpl, auth.token, refPath);
  if (!head.ok) return head;
  if (head.value?.ref !== "refs/heads/" + branch ||
      head.value?.object?.type !== "commit" ||
      head.value?.object?.sha?.toLowerCase() !== expectedHeadSha) {
    return fail("guardian_repair_head_changed");
  }
  const parent = await apiRequest(fetchImpl, auth.token,
    "/repos/" + REPOSITORY + "/git/commits/" + expectedHeadSha);
  if (!parent.ok) return parent;
  const entries = [];
  for (const file of files) {
    const blob = await apiRequest(fetchImpl, auth.token,
      "/repos/" + REPOSITORY + "/git/blobs", "POST", {
        content: file.content, encoding: "utf-8"
      });
    if (!blob.ok || typeof blob.value?.sha !== "string") return blob.ok
      ? fail("github_app_invalid_response") : blob;
    entries.push({ path: file.path, mode: "100644", type: "blob", sha: blob.value.sha });
  }
  const tree = await apiRequest(fetchImpl, auth.token,
    "/repos/" + REPOSITORY + "/git/trees", "POST", {
      base_tree: parent.value?.tree?.sha, tree: entries
    });
  if (!tree.ok || typeof tree.value?.sha !== "string") return tree.ok
    ? fail("github_app_invalid_response") : tree;
  const commit = await apiRequest(fetchImpl, auth.token,
    "/repos/" + REPOSITORY + "/git/commits", "POST", {
      message: "fix(guardian): apply reviewed repair " + slug,
      tree: tree.value.sha,
      parents: [expectedHeadSha]
    });
  if (!commit.ok || typeof commit.value?.sha !== "string") return commit.ok
    ? fail("github_app_invalid_response") : commit;
  const updated = await apiRequest(fetchImpl, auth.token, refPath, "PATCH", {
    sha: commit.value.sha, force: false
  });
  if (!updated.ok) return updated;
  return { ok: true, branch, commitSha: commit.value.sha.toLowerCase() };
}

export async function openGuardianRepairPullRequest(env, slug, projectKey, fetchImpl = fetch, now = Date.now()) {
  if (typeof slug !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+){0,5}$/.test(slug) ||
      !repairProjectSegment(projectKey)) {
    return fail("guardian_repair_invalid_branch");
  }
  const baseBranch = guardianRepairBaseBranch(projectKey);
  if (!baseBranch) return fail("guardian_repair_invalid_branch");
  const auth = await getInstallationToken(env, fetchImpl, now);
  if (!auth.ok) return auth;
  const branch = repairBranchName(projectKey, slug);
  const result = await apiRequest(fetchImpl, auth.token,
    "/repos/" + REPOSITORY + "/pulls", "POST", {
      title: "BARQ Guardian repair (" + projectKey + "): " + slug,
      head: branch,
      base: baseBranch,
      draft: true,
      body: "Automated BARQ Guardian repair proposal. Human review and approval are required. No merge or deployment was performed."
    });
  if (!result.ok) return result;
  if (!Number.isSafeInteger(result.value?.number) || typeof result.value?.html_url !== "string") {
    return fail("github_app_invalid_response");
  }
  return { ok: true, number: result.value.number, url: result.value.html_url, draft: true };
}

export async function closeGuardianRepairPullRequest(env, branch, fetchImpl = fetch, now = Date.now()) {
  if (typeof branch !== "string" ||
      !/^(?:barq-brain\/repair\/(?:barq|admin)\/[a-z0-9]+(?:-[a-z0-9]+){0,5}|barq-brain\/repair\/[a-z0-9]+(?:-[a-z0-9]+){0,5})$/.test(branch)) {
    return fail("guardian_repair_invalid_branch");
  }
  const projectKey = branch.startsWith(REPAIR_PREFIX + "admin/")
    ? "BARQ Admin" : "BARQ";
  const baseBranch = guardianRepairBaseBranch(projectKey);
  const auth = await getInstallationToken(env, fetchImpl, now);
  if (!auth.ok) return auth;
  const query = "/repos/" + REPOSITORY + "/pulls?state=open&head=" +
    encodeURIComponent(REPOSITORY.split("/")[0] + ":" + branch) +
    "&base=" + encodeURIComponent(baseBranch);
  const listed = await apiRequest(fetchImpl, auth.token, query);
  if (!listed.ok) return listed;
  if (!Array.isArray(listed.value)) return fail("github_app_invalid_response");
  const draft = listed.value.find(item =>
    item?.state === "open" && item?.draft === true &&
    item?.head?.ref === branch &&
    item?.head?.repo?.full_name === REPOSITORY &&
    item?.base?.ref === baseBranch &&
    Number.isSafeInteger(item?.number) && item.number > 0
  );
  if (!draft) return fail("guardian_repair_draft_pr_not_found");
  const closed = await apiRequest(fetchImpl, auth.token,
    "/repos/" + REPOSITORY + "/pulls/" + draft.number, "PATCH", { state: "closed" });
  if (!closed.ok) return closed;
  if (closed.value?.state !== "closed" || closed.value?.merged === true) {
    return fail("guardian_repair_pr_close_unconfirmed");
  }
  return { ok: true, number: draft.number, branch, closed: true, merged: false };
}
