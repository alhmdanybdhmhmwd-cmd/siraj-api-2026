import { validateGuardianRepairRequest } from "./guardian_github_app.js";

const MAX_PROPOSAL_BYTES = 64 * 1024;\nconst BASE_BRANCH = "fix/barq-brain-contextual-memory-2026-12-05";\nconst REPOSITORY = "alhmdanybdhmhmwd-cmd/siraj-api-2026";\nconst SECRET_CONTENT_PATTERNS = [\n  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/i,\n  /\\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\\b/,\n  /\\bAIza[0-9A-Za-z_-]{30,}\\b/,\n  /\\bAKIA[0-9A-Z]{16}\\b/,\n  /\\bBearer\\s+[A-Za-z0-9._~+\\/-]{20,}/i\n];

function fail(reasonCode) {
  return { ok: false, reasonCode };
}

function extractText(result) {
  if (typeof result === "string") return result.trim();
  if (typeof result?.response === "string") return result.response.trim();
  return "";
}

export function validateGuardianRepairProposal(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      typeof value.slug !== "string" ||
      !Array.isArray(value.files) || value.files.length < 1 || value.files.length > 5) {
    return fail("guardian_repair_invalid_proposal");
  }
  const validated = validateGuardianRepairRequest({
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
    value: { slug: validated.value.slug, files: validated.value.files }
  };
}

export async function generateGuardianRepairProposal({
  provider, model, diagnosis, timeoutMs = 30000
}) {
  if (!provider || typeof provider.run !== "function" ||
      typeof model !== "string" || !model ||
      !diagnosis || typeof diagnosis.summary !== "string" ||
      typeof diagnosis.causeCode !== "string" ||
      typeof diagnosis.projectKey !== "string") {
    return fail("guardian_repair_proposal_invalid_context");
  }
  const targetPaths = [...new Set((diagnosis.summary.match(/(?:admin\\/|android\\/|src\\/|test\\/)[A-Za-z0-9_./-]+/g) || [])\n    .map(path => path.replace(/[.,;:)] +$/g, ""))].slice(0, 5);\n  const pathCheck = validateGuardianRepairProposal({\n    slug: "guardian-source-check",\n    files: targetPaths.map(path => ({ path, content: "source" }))\n  });\n  if (!targetPaths.length || !pathCheck.ok) return fail("guardian_repair_target_file_missing_or_disallowed");\n  const sourceFiles = [];\n  let sourceBytes = 0;\n  try {\n    for (const path of targetPaths) {\n      const sourceUrl = "https://raw.githubusercontent.com/" + REPOSITORY + "/" + BASE_BRANCH + "/" +\n        path.split("/").map(encodeURIComponent).join("/");\n      const sourceResponse = await fetchImpl(sourceUrl, { method: "GET", redirect: "error", signal: AbortSignal.timeout(8000) });\n      if (!sourceResponse?.ok) return fail("guardian_repair_source_file_unavailable");\n      const content = await sourceResponse.text();\n      sourceBytes += new TextEncoder().encode(content).byteLength;\n      if (sourceBytes > MAX_PROPOSAL_BYTES) return fail("guardian_repair_source_context_too_large");\n      sourceFiles.push({ path, content });\n    }\n  } catch {\n    return fail("guardian_repair_source_file_unavailable");\n  }\n  const controller = new AbortController();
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
            "Only use paths accepted by the server allowlist. Include 1-5 complete replacement files. Never invent test results or claim verification.",
            "If a safe bounded patch cannot be produced, return {\"slug\":\"blocked\",\"files\":[]}."
          ].join(" ")
        },
        {
          role: "user",
          content: JSON.stringify({
            projectKey: diagnosis.projectKey,
            causeCode: diagnosis.causeCode,
            diagnosis: diagnosis.summary.slice(0, 2400)
          })
        }
      ]
    });
    const raw = extractText(result);
    if (!raw || raw.length > MAX_PROPOSAL_BYTES + 12000) return fail("guardian_repair_proposal_invalid_response");
    let parsed;
    try { parsed = JSON.parse(raw); }
    catch { return fail("guardian_repair_proposal_invalid_json"); }
    const validated = validateGuardianRepairProposal(parsed);
    if (!validated.ok) return validated;
    return { ok: true, proposal: validated.value, model };
  } catch (error) {
    return fail(error?.name === "AbortError" ? "guardian_repair_proposal_timeout" : "guardian_repair_proposal_generation_failed");
  } finally {
    clearTimeout(timeout);
  }
}
