import { validateGuardianRepairRequest } from "./guardian_github_app.js";

const MAX_PROPOSAL_BYTES = 64 * 1024;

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
