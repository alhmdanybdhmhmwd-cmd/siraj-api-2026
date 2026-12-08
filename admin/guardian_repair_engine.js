import { validateGuardianRepairRequest } from "./guardian_github_app.js";

const MAX_PROPOSAL_BYTES = 64 * 1024;
const BASE_BRANCH = "feat/barq-railway-ops-2026-12-06";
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
    value: { projectKey, slug: validated.value.slug, files: validated.value.files }
  };
}

function extractTargetPaths(summary) {
  const candidates = summary.match(/(?:admin\/|android\/|src\/|test\/|api\/)[A-Za-z0-9_./-]+/g) || [];
  return [...new Set(candidates.map(path => path.replace(/[.,;:)]+$/g, "")))].slice(0, 5);
}

async function loadTrustedSourceFiles(paths, fetchImpl) {
  const loaded = await Promise.all(paths.map(async path => {
    const url = "https://raw.githubusercontent.com/" + REPOSITORY + "/" + BASE_BRANCH + "/" +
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

  const targetPaths = extractTargetPaths(diagnosis.summary);
  if (!targetPaths.length) return fail("guardian_repair_target_file_missing_or_disallowed");
  const pathCheck = validateGuardianRepairRequest({
    projectKey: diagnosis.projectKey,
    slug: "guardian-source-check",
    expectedHeadSha: "0".repeat(40),
    files: targetPaths.map(path => ({ path, content: "source" }))
  });
  if (!pathCheck.ok) return fail("guardian_repair_target_file_missing_or_disallowed");

  const source = await loadTrustedSourceFiles(targetPaths, fetchImpl);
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
            trustedBaseBranch: BASE_BRANCH,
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
    const validated = validateGuardianRepairProposal(parsed, diagnosis.projectKey);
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
