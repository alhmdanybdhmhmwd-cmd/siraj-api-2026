import test from "node:test";
import assert from "node:assert/strict";
import { classifyBrainRequest, buildBrainExecutionPlan } from "./brain_reasoning.js";

test("classifier resumes continuation and keeps the selected project scope", () => {
  const result = classifyBrainRequest(
    { title: "واصل من آخر نقطة موثقة", description: "اكمل العمل" },
    { current_project: "BARQ_ADMIN" }
  );
  assert.equal(result.intent, "continuation");
  assert.equal(result.resumeFromCheckpoint, true);
  assert.equal(result.projectScope, "BARQ_ADMIN");
});

test("classifier identifies explicit cross-project work without mixing implicit scope", () => {
  const both = classifyBrainRequest(
    { title: "اعمل على برق وBARQ Admin معًا" },
    { current_project: "BARQ_ADMIN" }
  );
  assert.equal(both.projectScope, "BOTH");
  assert.equal(both.explicitCrossProject, true);

  const barq = classifyBrainRequest(
    { title: "افحص تطبيق برق" },
    { current_project: "BARQ_ADMIN" }
  );
  assert.equal(barq.projectScope, "BARQ");
});

test("classifier distinguishes engineering, diagnosis, status, and ordinary questions", () => {
  assert.equal(classifyBrainRequest({ title: "اصلح اختبار المحادثات" }).intent, "engineering");
  assert.equal(classifyBrainRequest({ title: "افحص سبب فشل Gemini" }).intent, "diagnosis");
  assert.equal(classifyBrainRequest({ title: "ما المتبقي؟" }).intent, "status");
  assert.equal(classifyBrainRequest({ title: "ما معنى التخزين المؤقت؟" }).intent, "question");
});

test("execution plan blocks consequential actions pending explicit owner approval", () => {
  const classification = classifyBrainRequest(
    { title: "ادمج وانشر الإصدار على الإنتاج" },
    { current_project: "BARQ_ADMIN" }
  );
  assert.equal(classification.intent, "consequential_action");
  assert.equal(classification.requiresApproval, true);
  const plan = buildBrainExecutionPlan(classification);
  assert.deepEqual(plan.map(step => step.id), [
    "understand", "resume", "inspect", "plan", "execute", "verify", "checkpoint"
  ]);
  assert.equal(plan.find(step => step.id === "execute").status, "blocked");
  assert.equal(plan.find(step => step.id === "execute").gate, "explicit_action_specific_owner_approval");
});

test("execution plan keeps verification and durable checkpoint as separate stages", () => {
  const plan = buildBrainExecutionPlan(classifyBrainRequest({ title: "واصل إصلاح BARQ" }));
  assert.equal(plan.find(step => step.id === "verify").gate, "exact_revision_and_relevant_tests");
  assert.equal(plan.find(step => step.id === "checkpoint").gate, "durable_resume_and_evidence_record");
});
