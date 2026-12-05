import test from "node:test";
import assert from "node:assert/strict";
import {
  generateGuardianRepairProposal,
  validateGuardianRepairProposal
} from "./guardian_repair_engine.js";

const validProposal = {
  slug: "fix-guardian-check",
  files: [{ path: "admin/guardian_ci.js", content: "export const repaired = true;\n" }]
};

test("Guardian accepts only bounded allowlisted Gemini repair proposals", () => {
  assert.equal(validateGuardianRepairProposal(validProposal).ok, true);
  assert.equal(validateGuardianRepairProposal({
    ...validProposal,
    files: [{ path: "admin/mobile/lib/main.dart", content: "unsafe" }]
  }).reasonCode, "guardian_repair_path_or_content_not_allowed");
});

test("Guardian rejects malformed, empty, and oversized repair proposals", () => {
  assert.equal(validateGuardianRepairProposal({ slug: "blocked", files: [] }).ok, false);
  assert.equal(validateGuardianRepairProposal({
    slug: "fix-large",
    files: [{ path: "admin/guardian_ci.js", content: "x".repeat(64 * 1024 + 1) }]
  }).ok, false);
});

test("Guardian asks the explicitly selected Gemini provider for JSON and validates its patch", async () => {
  let received;
  const result = await generateGuardianRepairProposal({
    provider: {
      async run(model, options) {
        received = { model, options };
        return { response: JSON.stringify(validProposal) };
      }
    },
    model: "gemini-3.8-flash",
    diagnosis: { projectKey: "barq-admin", causeCode: "guardian_test", summary: "A bounded test failure." }
  });
  assert.equal(result.ok, true);
  assert.equal(result.proposal.slug, validProposal.slug);
  assert.equal(received.model, "gemini-3.8-flash");
  assert.equal(received.options.provider, "gemini");
  assert.equal(received.options.max_tokens, 5000);
});

test("Guardian never treats free-form or invalid provider output as a repair", async () => {
  const result = await generateGuardianRepairProposal({
    provider: { async run() { return { response: "I fixed it successfully." }; } },
    model: "gemini-3.8-flash",
    diagnosis: { projectKey: "barq-admin", causeCode: "guardian_test", summary: "A test failure." }
  });
  assert.equal(result.ok, false);
  assert.equal(result.reasonCode, "guardian_repair_proposal_invalid_json");
});
