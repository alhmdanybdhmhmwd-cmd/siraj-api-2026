import test from "node:test";
import assert from "node:assert/strict";
import { buildAssistantMessages } from "./worker.js";

function systemFor(task, currentProject = "BARQ_ADMIN") {
  return buildAssistantMessages(
    task,
    { current_project: currentProject, current_phase: "admin-foundation" },
    []
  )[0].content;
}

test("item 7 resumes a short continuation without injecting an unrelated roadmap", () => {
  const system = systemFor({
    title: "متابعة العمل",
    description: "واصل من آخر نقطة موثقة"
  });

  assert.match(system, /resume from the latest verified checkpoint/);
  assert.match(system, /No phase report requested/);
  assert.doesNotMatch(system, /BARQ ADMIN ROADMAP STATUS SNAPSHOT/);
  assert.doesNotMatch(system, /BARQ ROADMAP STATUS SNAPSHOT/);
});

test("item 7 keeps a BARQ-only progress request inside the BARQ roadmap", () => {
  const system = systemFor({
    title: "تقدم تطبيق برق",
    description: "ما آخر تقدم في المشروع؟"
  }, "BARQ");

  assert.match(system, /BARQ ROADMAP STATUS SNAPSHOT/);
  assert.doesNotMatch(system, /BARQ ADMIN ROADMAP STATUS SNAPSHOT/);
});

test("item 7 includes both roadmaps only for an explicit cross-project request", () => {
  const system = systemFor({
    title: "تقدم المشروعين",
    description: "اعرض وضع تطبيق برق وتطبيق BARQ Admin معًا"
  }, "BARQ_ADMIN");

  assert.match(system, /BARQ ROADMAP STATUS SNAPSHOT/);
  assert.match(system, /BARQ ADMIN ROADMAP STATUS SNAPSHOT/);
});

test("item 7 separates plans, tests, deployments, device checks, and owner acceptance", () => {
  const system = systemFor({
    title: "خطة إصلاح",
    description: "جهز خطة واختبارات دون نشر"
  });

  for (const evidenceState of [
    "a plan, queued task, code edit, test, Preview deployment, physical-device test, and owner acceptance",
    "report the exact tested SHA",
    "Never merge, deploy, alter production data or secrets",
    "durable task ownership, checkpoints, next action, evidence references, and idempotency"
  ]) {
    assert.ok(system.includes(evidenceState), "missing item-7 safeguard: " + evidenceState);
  }
});
