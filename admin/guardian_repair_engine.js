import { guardianRepairBaseBranch, isAllowedGuardianRepairPath, validateGuardianRepairRequest } from "./guardian_github_app.js";

const MAX_PROPOSAL_BYTES = 64 * 1024;
const REPOSITORY = "alhmdanybdhmhmwd-cmd/siraj-api-2026";
const SECRET_CONTENT_PATTERNS = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/i,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/,
  /\bAIza[0-9A-Za-z_-]{30,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bBearer\s+[A-Za-z0-9._~+\/-]{20,}/i
];

function fail(reasonCode) {
  return { ok: false, reasonCode };
}

function extractText(result) {
  if (typeof result === "string") return result.trim();
  if (typeof result?.response === "string") return result.response.trim();
  return "";
}

export function validateGuardianRepairProposal(value, projectKey) {
  if (!["BARQ", "BARQ Admin"].includes(projectKey) ||
      !value || typeof value !== "object" || Array.isArray(value) ||
      (value.projectKey !== undefined && value.projectKey !== projectKey) ||
      !/^[a-f0-9]{40}$/i.test(value.sourceCommit || "") ||
      typeof value.slug !== "string" ||
      !Array.isArray(value.files) || value.files.length < 1 || value.files.length > 5) {
    return fail("guardian_repair_invalid_proposal");
  }
  if (value.files.some(file => typeof file?.content === "string" &&
      SECRET_CONTENT_PATTERNS.some(pattern => pattern.test(file.content)))) {
    return fail("guardian_repair_sensitive_content_blocked");
  }
  const validated = validateGuardianRepairRequest({
    projectKey,
    slug: value.slug,
    expectedHeadSha: "0".repeat(40),
    files: value.files
  });
  if (!validated.ok) return validated;
  const totalBytes = validated.value.files.reduce(
    (total, file) => total + new TextEncoder().encode(file.content).byteLength, 0
  );
  if (totalBytes > MAX_PROPOSAL_BYTES) return fail("guardian_repair_proposal_too_large");
  return {
    ok: true,
    value: { projectKey, sourceCommit: value.sourceCommit.toLowerCase(), slug: validated.value.slug, files: validated.value.files }
  };
}

function extractTargetPaths(summary) {
  const candidates = summary.match(/(?:admin\/|android\/|src\/|test\/|api\/)[A-Za-z0-9_./-]+/g) || [];
  return [...new Set(candidates.map(path => path.replace(/[.,;:)]+$/g, "")))].slice(0, 5);
}

async function loadTrustedSourceFiles(paths, fetchImpl, revision) {
  if (typeof revision !== "string" || !/^[a-f0-9]{40}$/i.test(revision)) {
    return fail("guardian_repair_source_revision_invalid");
  }
  const loaded = await Promise.all(paths.map(async path => {
    const url = "https://raw.githubusercontent.com/" + REPOSITORY + "/" + revision + "/" +
      path.split("/").map(encodeURIComponent).join("/");
    let response;
    try {
      response = await fetchImpl(url, {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(8000)
      });
    } catch {
      return fail("guardian_repair_source_file_unavailable");
    }
    if (!response?.ok) return fail("guardian_repair_source_file_unavailable");
    try {
      return { ok: true, file: { path, content: await response.text() } };
    } catch {
      return fail("guardian_repair_source_file_unavailable");
    }
  }));
  const failed = loaded.find(item => !item.ok);
  if (failed) return failed;
  const files = loaded.map(item => item.file);
  const totalBytes = files.reduce(
    (total, file) => total + new TextEncoder().encode(file.content).byteLength, 0
  );
  if (totalBytes > MAX_PROPOSAL_BYTES) return fail("guardian_repair_source_context_too_large");
  return { ok: true, files };
}

async function resolveTrustedBaseCommit(fetchImpl, projectKey) {
  const baseBranch = guardianRepairBaseBranch(projectKey);
  if (!baseBranch) return fail("guardian_repair_project_invalid");
  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "BARQ-Guardian"
  };
  let response;
  try {
    response = await fetchImpl(
      "https://api.github.com/repos/" + REPOSITORY + "/branches/" + encodeURIComponent(baseBranch),
      { method: "GET", headers, redirect: "error", signal: AbortSignal.timeout(8000) }
    );
  } catch {
    return fail("guardian_repair_base_revision_unavailable");
  }
  if (!response?.ok) return fail("guardian_repair_base_revision_unavailable");
  let branch;
  try { branch = await response.json(); }
  catch { return fail("guardian_repair_base_revision_invalid"); }
  const commitSha = branch?.commit?.sha;
  const treeSha = branch?.commit?.commit?.tree?.sha;
  if (!/^[a-f0-9]{40}$/i.test(commitSha || "") || !/^[a-f0-9]{40}$/i.test(treeSha || "")) {
    return fail("guardian_repair_base_revision_invalid");
  }
  return { ok: true, commitSha: commitSha.toLowerCase(), treeSha: treeSha.toLowerCase(), headers };
}

async function listProjectSourcePaths(projectKey, fetchImpl) {
  const base = await resolveTrustedBaseCommit(fetchImpl, projectKey);
  if (!base.ok) return fail("guardian_repair_repository_tree_unavailable");
  let treeResponse;
  try {
    treeResponse = await fetchImpl(
      "https://api.github.com/repos/" + REPOSITORY + "/git/trees/" + base.treeSha + "?recursive=1",
      { method: "GET", headers: base.headers, redirect: "error", signal: AbortSignal.timeout(10000) }
    );
  } catch {
    return fail("guardian_repair_repository_tree_unavailable");
  }
  if (!treeResponse?.ok) return fail("guardian_repair_repository_tree_unavailable");
  let tree;
  try { tree = await treeResponse.json(); }
  catch { return fail("guardian_repair_repository_tree_invalid"); }
  if (tree?.truncated !== false || !Array.isArray(tree?.tree)) {
    return fail("guardian_repair_repository_tree_incomplete");
  }
  const paths = tree.tree
    .filter(entry => entry?.type === "blob" && typeof entry.path === "string" &&
      isAllowedGuardianRepairPath(entry.path, projectKey))
    .map(entry => entry.path)
    .sort();
  if (!paths.length) return fail("guardian_repair_target_file_missing_or_disallowed");
  return { ok: true, commitSha: base.commitSha, paths };
}

function rankCandidatePaths(paths, summary) {
  const terms = [...new Set((summary.toLowerCase().match(/[a-z0-9_]{3,}/g) || [])
    .filter(term => !["the", "and", "for", "with", "from", "this", "that", "error", "issue", "fix"].includes(term)))];
  return paths.map(path => {
    const normalized = path.toLowerCase();
    const score = terms.reduce((total, term) => total + (normalized.includes(term) ? 3 : 0), 0) +
      (normalized.includes("test") ? 1 : 0);
    return { path, score };
  }).sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
    .slice(0, 180).map(item => item.path);
}

async function chooseProjectSourcePaths({ provider, model, diagnosis, fetchImpl, timeoutMs = 30000 }) {
  const repository = await listProjectSourcePaths(diagnosis.projectKey, fetchImpl);
  if (!repository.ok) return repository;
  const candidates = rankCandidatePaths(repository.paths, diagnosis.summary);
  let result;
  try {
    result = await provider.run(model, {
      provider: "gemini",
      max_tokens: 900,
      signal: AbortSignal.timeout(Math.max(1000, Math.min(timeoutMs, 30000))),
      messages: [
        {
          role: "system",
          content: [
            "Select only the source file paths most likely to require changes for the supplied repair request.",
            "Return only JSON: {\"paths\":[\"exact/path/from/list\"]}. Choose 1-5 paths, never invent a path.",
            "The project is " + diagnosis.projectKey + ". Paths are already filtered to its allowed source roots.",
            "Do not choose migrations, secrets, generated output, lockfiles, or deployment configuration.",
            "If no safe relevant path can be identified, return {\"paths\":[]}."
          ].join(" ")
        },
        {
          role: "user",
          content: JSON.stringify({
            projectKey: diagnosis.projectKey,
            causeCode: diagnosis.causeCode,
            repairRequest: diagnosis.summary.slice(0, 2400),
            candidatePaths: candidates
          })
        }
      ]
    });
  } catch (error) {
    return fail(error?.name === "AbortError"
      ? "guardian_repair_path_selection_timeout"
      : "guardian_repair_path_selection_failed");
  }
  const raw = extractText(result);
  if (!raw || raw.length > 8000) return fail("guardian_repair_path_selection_invalid");
  let parsed;
  try { parsed = JSON.parse(raw); }
  catch { return fail("guardian_repair_path_selection_invalid"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) ||
      !Array.isArray(parsed.paths) || parsed.paths.length < 1 || parsed.paths.length > 5 ||
      parsed.paths.some(path => typeof path !== "string" || !candidates.includes(path) ||
        !isAllowedGuardianRepairPath(path, diagnosis.projectKey)) ||
      new Set(parsed.paths).size !== parsed.paths.length) {
    return fail("guardian_repair_path_selection_out_of_scope");
  }
  return { ok: true, paths: parsed.paths, sourceCommit: repository.commitSha };
}

export async function generateGuardianRepairProposal({
  provider, model, diagnosis, timeoutMs = 30000, fetchImpl = fetch
}) {
  if (!provider || typeof provider.run !== "function" ||
      typeof model !== "string" || !model ||
      !diagnosis || typeof diagnosis.summary !== "string" ||
      typeof diagnosis.causeCode !== "string" ||
      typeof diagnosis.projectKey !== "string") {
    return fail("guardian_repair_proposal_invalid_context");
  }

  let targetPaths = extractTargetPaths(diagnosis.summary);
  let sourceRevision;
  if (targetPaths.length) {
    const base = await resolveTrustedBaseCommit(fetchImpl, diagnosis.projectKey);
    if (!base.ok) return base;
    sourceRevision = base.commitSha;
    const pathCheck = validateGuardianRepairRequest({
      projectKey: diagnosis.projectKey,
      slug: "guardian-source-check",
      expectedHeadSha: "0".repeat(40),
      files: targetPaths.map(path => ({ path, content: "source" }))
    });
    if (!pathCheck.ok) return fail("guardian_repair_target_file_missing_or_disallowed");
  } else {
    const selected = await chooseProjectSourcePaths({ provider, model, diagnosis, fetchImpl, timeoutMs });
    if (!selected.ok) return selected;
    targetPaths = selected.paths;
    sourceRevision = selected.sourceCommit;
  }

  const source = await loadTrustedSourceFiles(targetPaths, fetchImpl, sourceRevision);
  if (!source.ok) return source;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(1000, Math.min(timeoutMs, 30000)));
  try {
    const result = await provider.run(model, {
      provider: "gemini",
      max_tokens: 5000,
      signal: controller.signal,
      messages: [
        {
          role: "system",
          content: [
            "You generate a proposed code patch for BARQ Guardian.",
            "Return only valid JSON with shape: {\"slug\":\"short-lowercase-slug\",\"files\":[{\"path\":\"allowed/path\",\"content\":\"complete file content\"}]}",
            "No markdown fences, commentary, secrets, credentials, migrations, database changes, deployment changes, or production operations.",
            "Only modify files inside the project-specific source roots provided by the server. BARQ is limited to android/, api/, src/, and test/; BARQ Admin is limited to admin/. Include 1-5 complete replacement files only from currentSourceFiles.",
            "Preserve existing behavior and features. Never invent test results or claim verification.",
            "If a safe bounded patch cannot be produced, return {\"slug\":\"blocked\",\"files\":[]}."
          ].join(" ")
        },
        {
          role: "user",
          content: JSON.stringify({
            projectKey: diagnosis.projectKey,
            causeCode: diagnosis.causeCode,
            diagnosis: diagnosis.summary.slice(0, 2400),
            trustedBaseBranch: guardianRepairBaseBranch(diagnosis.projectKey),
            currentSourceFiles: source.files
          })
        }
      ]
    });
    const raw = extractText(result);
    if (!raw || raw.length > MAX_PROPOSAL_BYTES + 12000) return fail("guardian_repair_proposal_invalid_response");
    let parsed;
    try { parsed = JSON.parse(raw); }
    catch { return fail("guardian_repair_proposal_invalid_json"); }
    const validated = validateGuardianRepairProposal({ ...parsed, sourceCommit: sourceRevision }, diagnosis.projectKey);
    if (!validated.ok) return validated;
    if (new TextEncoder().encode(JSON.stringify(validated.value)).byteLength > 30 * 1024) {
      return fail("guardian_repair_proposal_too_large");
    }
    if (validated.value.files.some(file => !targetPaths.includes(file.path))) {
      return fail("guardian_repair_output_path_not_in_source_context");
    }
    return { ok: true, proposal: validated.value, model };
  } catch (error) {
    return fail(error?.name === "AbortError" ? "guardian_repair_proposal_timeout" : "guardian_repair_proposal_generation_failed");
  } finally {
    clearTimeout(timeout);
  }
}
