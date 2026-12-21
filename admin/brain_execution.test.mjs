import test from "node:test";
import assert from "node:assert/strict";
import { planRequest, assessRisk, requestApproval, decideApproval, recordEvidence, completeStep, renderArabicReport, allSteps } from "./brain_execution.js";

test("plans phases and steps with risk", () => {
  const plan = planRequest("اقرأ الملفات. عدّل الدالة. انشر على الإنتاج");
  assert.deepEqual(plan.phases.map(p => p.name), ["inspect", "execute", "verify"]);
  const steps = allSteps(plan);
  assert.ok(steps.length >= 5);
  const deploy = steps.find(s => s.title.includes("انشر"));
  assert.equal(deploy.risk, "critical"); assert.equal(deploy.requiresApproval, true);
  assert.equal(assessRisk("read the file").risk, "low");
});

test("Guardian write-permission request becomes one approval-gated, fixed-scope execution step", () => {
  const plan = planRequest("إنشاء فرع تجريبي test/guardian-write-check-2026-12-10. إنشاء ملف BARQ_GUARDIAN_WRITE_TEST.md. فتح مسودة Draft Pull Request.");
  const steps = allSteps(plan);
  const write = steps.find(step => step.kind === "github_write_test");
  assert.ok(write);
  assert.equal(write.risk, "high");
  assert.equal(write.requiresApproval, true);
  assert.equal(steps.filter(step => step.kind === "github_write_test").length, 1);
  assert.equal(steps[0].kind, "read");
  assert.equal(steps.at(-1).kind, "test");
});

test("Arabic inspection prelude is classified as read-only", () => {
  const plan = planRequest("أصلح مشكلة المحادثات");
  const first = allSteps(plan)[0];
  assert.equal(first.kind, "read");
  assert.equal(first.requiresApproval, false);
});

test("no completion without tool evidence; approval bound to step text", () => {
  const plan = planRequest("delete the old cache");
  const step = allSteps(plan).find(s => s.requiresApproval);
  assert.equal(completeStep(plan, step.id).reason, "approval_missing_or_stale");
  requestApproval(plan, step.id);
  assert.throws(() => decideApproval(plan, step.id, { approve: true, actor: "owner", stepText: "something else" }), /mismatch/);
  decideApproval(plan, step.id, { approve: true, actor: "owner", stepText: step.title });
  assert.equal(completeStep(plan, step.id).reason, "no_tool_evidence");
  assert.throws(() => recordEvidence(plan, step.id, { ok: true }), /tool_evidence_required/);
  recordEvidence(plan, step.id, { tool: "shell:rm", ok: true, exitCode: 0, summary: "done" });
  assert.equal(completeStep(plan, step.id).ok, true);
  step.title = "delete everything";
  step.status = "pending";
  assert.equal(completeStep(plan, step.id).reason, "approval_missing_or_stale");
});

test("test step passes only with test-tool evidence", () => {
  const plan = planRequest("اختبر الوحدة");
  const t = allSteps(plan).find(s => s.kind === "test");
  recordEvidence(plan, t.id, { tool: "cat notes.txt", ok: true, exitCode: 0 });
  assert.equal(completeStep(plan, t.id).reason, "no_test_tool_evidence");
  recordEvidence(plan, t.id, { tool: "npm test", ok: true, exitCode: 0 });
  assert.equal(completeStep(plan, t.id).ok, true);
});

test("failed test evidence does not complete; Arabic report reflects documented states only", () => {
  const plan = planRequest("اختبر الوحدة");
  const t = allSteps(plan).find(s => s.kind === "test");
  recordEvidence(plan, t.id, { tool: "npm test", ok: false, exitCode: 1 });
  assert.equal(completeStep(plan, t.id).ok, false);
  const report = renderArabicReport(plan);
  assert.match(report, /تقرير التنفيذ/);
  assert.match(report, /المكتمل بدليل: 0/);
  assert.match(report, /لا يُعد منجزًا/);
});
