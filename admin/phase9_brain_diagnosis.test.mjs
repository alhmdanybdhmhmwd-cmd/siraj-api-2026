import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker, {
  validateBrainDiagnosisInput,
  validateBrainDiagnosisRequest,
  validateBrainRepairPlanInput,
  validateBrainRepairBranchInput,
  validateBrainRepairEventInput
} from "./worker.js";

const uuid = "123e4567-e89b-42d3-a456-426614174000";
const validDiagnosis = {
  projectKey: "BARQ Admin", causeCode: "worker_timeout",
  summary: "Queue lease expired before the task completed.", confidence: "medium",
  evidence: [{ type: "observation", id: uuid }, { type: "ci_run", id: "46513690800" }]
};

test("AI diagnosis request accepts only bounded project questions and typed evidence IDs", () => {
  assert.equal(validateBrainDiagnosisRequest({
    projectKey: "BARQ", question: "Why did the API health probe fail?",
    evidence: [{ type: "observation", id: uuid }]
  }).ok, true);
  for (const value of [
    { projectKey: "SPARK", question: "Diagnose", evidence: [{ type: "observation", id: uuid }] },
    { projectKey: "BARQ", question: "Call +967 777 123 456", evidence: [{ type: "observation", id: uuid }] },
    { projectKey: "BARQ", question: "Diagnose", evidence: [] },
    { projectKey: "BARQ", question: "Diagnose", evidence: [{ type: "ci_run", id: "999999999999999999" }] },
    { projectKey: "BARQ", question: "Diagnose", evidence: [{ type: "private_messages", id: uuid }] },
    { projectKey: "BARQ", question: "x".repeat(2001), evidence: [{ type: "observation", id: uuid }] }
  ]) assert.equal(validateBrainDiagnosisRequest(value).ok, false);
});

test("BARQ Brain diagnosis contract requires bounded, typed evidence references", () => {
  const result = validateBrainDiagnosisInput(validDiagnosis);
  assert.equal(result.ok, true);
  assert.equal(result.value.evidence.length, 2);
  assert.equal(result.value.summary, validDiagnosis.summary);
});

test("BARQ Brain diagnosis rejects arbitrary project, text, confidence and unsafe evidence", () => {
  for (const value of [
    { ...validDiagnosis, projectKey: "SPARK" },
    { ...validDiagnosis, causeCode: "phone:+967123456789" },
    { ...validDiagnosis, summary: "x".repeat(2401) },
    { ...validDiagnosis, confidence: "certain" },
    { ...validDiagnosis, summary: "User called from +967 777 123 456" },
    { ...validDiagnosis, summary: "Credential: access_token=abc123" },
    { ...validDiagnosis, evidence: [] },
    { ...validDiagnosis, evidence: Array(11).fill({ type: "observation", id: uuid }) },
    { ...validDiagnosis, evidence: [{ type: "observation", id: "not-a-uuid" }] },
    { ...validDiagnosis, evidence: [{ type: "private_messages", id: uuid }] },
    { ...validDiagnosis, evidence: [{ type: "ci_run", id: "999999999999999999" }] },
    { ...validDiagnosis, evidence: [validDiagnosis.evidence[0], validDiagnosis.evidence[0]] },
    null
  ]) assert.equal(validateBrainDiagnosisInput(value).ok, false);
});

test("repair plan and isolated branch contracts reject production-shaped or malformed references", () => {
  assert.equal(validateBrainRepairPlanInput({
    diagnosisId: uuid, summary: "Patch the retry guard and add a regression test.", riskLevel: "low"
  }).ok, true);
  assert.equal(validateBrainRepairPlanInput({
    diagnosisId: uuid, summary: "x".repeat(2401), riskLevel: "low"
  }).ok, false);
  assert.equal(validateBrainRepairPlanInput({
    diagnosisId: uuid, summary: "Owner email owner@example.com", riskLevel: "low"
  }).ok, false);
  assert.equal(validateBrainRepairBranchInput({
    branchName: "barq-brain/repair/queue-lease-guard", baseSha: "a".repeat(40),
    headSha: "b".repeat(40)
  }).ok, true);
  assert.equal(validateBrainRepairBranchInput({
    branchName: "barq-brain/repair/queue-lease-guard", baseSha: "a".repeat(40)
  }).ok, false);
  for (const branchName of ["main", "production", "barq-brain/repair/x", "barq-brain/repair/../../prod"]) {
    assert.equal(validateBrainRepairBranchInput({ branchName, baseSha: "a".repeat(40) }).ok, false);
  }
});

test("repair event contract stores only allowlisted test and rollback metadata", () => {
  assert.equal(validateBrainRepairEventInput({
    eventType: "tests.completed", testKey: "admin_quality", conclusion: "success",
    commitSha: "b".repeat(40)
  }).ok, true);
  assert.equal(validateBrainRepairEventInput({
    eventType: "rollback.recorded", reasonCode: "verification_failed", commitSha: "a".repeat(40)
  }).ok, true);
  assert.equal(validateBrainRepairEventInput({
    eventType: "tests.completed", testKey: "arbitrary_workflow", conclusion: "success"
  }).ok, false);
  assert.equal(validateBrainRepairEventInput({ eventType: "rollback.recorded" }).ok, false);
  assert.equal(validateBrainRepairEventInput({ eventType: "tests.started" }).ok, false);
  assert.equal(validateBrainRepairEventInput({ eventType: "verification.passed" }).ok, false);
  assert.equal(validateBrainRepairEventInput({
    eventType: "rollback.recorded", reasonCode: "verification_failed"
  }).ok, false);
  assert.equal(validateBrainRepairEventInput({
    eventType: "verification.passed", commitSha: "c".repeat(40)
  }).ok, true);
});

test("AI diagnosis binds repair targets only to the Guardian source-file allowlist", () => {
  const source = readFileSync(new URL("./worker.js", import.meta.url), "utf8");
  assert.match(source, /targetFiles must be an array of 1-5 exact repository paths/);
  assert.match(source, /validateGuardianRepairRequest/);
  assert.match(source, /Affected source files:/);
  assert.match(source, /targetFileCandidates\.length/);
  assert.match(source, /assistant_invalid_diagnosis_target_files/);
});

test("diagnosis, repair and evidence APIs require owner authentication before database access", async () => {
  let databaseCalls = 0;
  const env = { ADMIN_DB: { prepare() {
    databaseCalls += 1;
    throw new Error("unauthenticated_brain_request_must_not_query_database");
  } } };
  const repairPath = "https://admin.example/v1/brain/repairs/" + uuid + "/branch";
  const diagnosisPath = "https://admin.example/v1/brain/diagnoses/" + uuid;
  const repairEventsPath = "https://admin.example/v1/brain/repairs/" + uuid + "/events";
  for (const request of [
    new Request("https://admin.example/v1/brain/diagnose", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectKey: "BARQ", question: "Diagnose", evidence: [{ type: "observation", id: uuid }] })
    }),
    new Request("https://admin.example/v1/brain/diagnoses"),
    new Request(diagnosisPath),
    new Request(repairEventsPath),
    new Request("https://admin.example/v1/brain/diagnoses", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(validDiagnosis)
    }),
    new Request("https://admin.example/v1/brain/repairs", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ diagnosisId: uuid, summary: "Repair", riskLevel: "low" })
    }),
    new Request(repairPath, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ branchName: "barq-brain/repair/queue-fix", baseSha: "a".repeat(40) })
    })
  ]) {
    const result = await worker.fetch(request, env);
    assert.equal(result.status, 401);
    assert.deepEqual(await result.json(), { error: "unauthorized" });
  }
  assert.equal(databaseCalls, 0);
});

test("diagnosis and repair schema is workspace-scoped and evidence/event history is immutable", () => {
  const schema = readFileSync(new URL("./migrations/0015_brain_diagnosis_repairs.sql", import.meta.url), "utf8");
  assert.match(schema, /FOREIGN KEY \(incident_id, workspace_id\)/);
  assert.match(schema, /FOREIGN KEY \(diagnosis_id, workspace_id\)/);
  assert.match(schema, /FOREIGN KEY \(repair_plan_id, workspace_id\)/);
  assert.match(schema, /admin_brain_diagnosis_evidence_no_update/);
  assert.match(schema, /admin_brain_repair_events_no_delete/);
  const schemaSql = schema.replace(/^--.*$/gm, "");
  assert.doesNotMatch(schemaSql, /message_body|media_url|phone_number|secret|access_token/i);
  const source = readFileSync(new URL("./worker.js", import.meta.url), "utf8");
  assert.match(source, /WHERE id = \? AND workspace_id = \?/);
  assert.match(source, /brain_evidence_not_found/);
  assert.match(source, /brain_repair_tests_required/);
});
