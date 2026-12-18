// BARQ Brain execution planning: phases/steps, risk, per-step approvals bound
// to the exact step text, evidence-gated completion and Arabic reports built
// only from recorded states.
import { createHash } from "node:crypto";

const RISK_ORDER = ["low", "medium", "high", "critical"];
const RULES = [
  { kind: "deploy", risk: "critical", re: /(deploy|publish|release|rollout|production|انشر|نشر|ارفع على الإنتاج|إنتاج)/i },
  { kind: "destructive", risk: "critical", re: /(delete|drop|remove|wipe|truncate|reset|احذف|حذف|امسح|مسح|إزالة)/i },
  { kind: "secrets", risk: "high", re: /(secret|token|password|credential|api key|سر|أسرار|توكن|كلمة مرور|مفتاح)/i },
  { kind: "database", risk: "high", re: /(database|migration|schema|sql|قاعدة بيانات|قاعدة البيانات|ترحيل)/i },
  { kind: "test", risk: "low", re: /(test|اختبر|اختبار|اختبارات)/i },
  { kind: "edit", risk: "medium", re: /(edit|modify|change|fix|implement|refactor|add|عدّل|عدل|غيّر|غير|أصلح|اصلح|نفّذ|نفذ|أضف|اضف)/i },
  { kind: "read", risk: "low", re: /(read|inspect|review|analy[sz]e|list|اقرأ|افحص|فحص|راجع|حلل|اعرض)/i }
];
export const TEST_TOOL = /^(npm (run )?test|npm t|node --test|pytest|python3? -m (pytest|unittest)|vitest|jest|mocha|GitHub Actions tests|GitHub write test verification)\b/i;

const hashText = text => createHash("sha256").update(text).digest("hex");
export const hashStepText = text => hashText(String(text));

export function assessRisk(text) {
  const value = String(text || "");
  let best = { kind: "other", risk: "medium" };
  for (const rule of RULES) {
    if (rule.re.test(value) && RISK_ORDER.indexOf(rule.risk) > RISK_ORDER.indexOf(best.risk === "medium" && best.kind === "other" ? "low" : best.risk)) {
      best = { kind: rule.kind, risk: rule.risk };
    } else if (best.kind === "other" && rule.re.test(value)) {
      best = { kind: rule.kind, risk: rule.risk };
    }
  }
  return { ...best, requiresApproval: RISK_ORDER.indexOf(best.risk) >= 2 };
}

function makeStep(id, title, phase) {
  // The mandatory inspection prelude is always read-only. The user's requested
  // work remains separately classified in the execute phase.
  const risk = phase === "inspect" ? { kind: "read", risk: "low", requiresApproval: false } : assessRisk(title);
  return { id, phase, title, kind: risk.kind, risk: risk.risk, requiresApproval: risk.requiresApproval,
    status: "pending", evidence: [], approval: null };
}

export function planRequest(request, { id = "plan-" + hashText(String(request)).slice(0, 8) } = {}) {
  const text = String(request || "").trim();
  if (!text) throw new TypeError("request is required");
  // The explicitly scoped Guardian write-permission probe is one atomic, owner-approved step.
  if (/إنشاء فرع تجريبي|create test branch|BARQ_GUARDIAN_WRITE_TEST\.md|Draft Pull Request/i.test(text)) {
    const inspect = makeStep("s1", "فحص الفرع الأساسي وصلاحيات GitHub قبل اختبار الكتابة", "inspect");
    const write = makeStep("s2", "تنفيذ اختبار كتابة الحارس المحدد: إنشاء فرع تجريبي وملف الاختبار وDraft PR دون دمج أو نشر", "execute");
    write.kind = "github_write_test"; write.risk = "high"; write.requiresApproval = true;
    const verify = makeStep("s3", "التحقق من الفرع والملف ومحتواه ومسودة طلب السحب", "verify");
    verify.kind = "test"; verify.risk = "low"; verify.requiresApproval = false;
    return { id, request: text, createdAt: undefined, phases: [
      { name: "inspect", steps: [inspect] },
      { name: "execute", steps: [write] },
      { name: "verify", steps: [verify] }
    ] };
  }
  const clauses = text.split(/[\n.؛;،]|(?:\sثم\s)|(?:\sand then\s)|(?:\sthen\s)|(?:\sو\s?بعدها\s)/i)
    .map(part => part.trim()).filter(Boolean).slice(0, 20);
  const work = clauses.length ? clauses : [text];
  const phases = [
    { name: "inspect", steps: [makeStep("s1", "فحص الوضع الحالي: " + work[0], "inspect")] },
    { name: "execute", steps: work.map((clause, index) => makeStep("s" + (index + 2), clause, "execute")) },
    { name: "verify", steps: [] }
  ];
  const nextId = "s" + (work.length + 2);
  const verify = makeStep(nextId, "تشغيل الاختبارات للتحقق من النتيجة", "verify");
  verify.kind = "test"; verify.risk = "low"; verify.requiresApproval = false;
  phases[2].steps.push(verify);
  return { id, request: text, createdAt: undefined, phases };
}

export const allSteps = plan => plan.phases.flatMap(phase => phase.steps);
export function findStep(plan, stepId) {
  const step = allSteps(plan).find(item => item.id === stepId);
  if (!step) throw new Error("unknown_step");
  return step;
}

export function requestApproval(plan, stepId) {
  const step = findStep(plan, stepId);
  if (!step.requiresApproval) throw new Error("approval_not_required");
  step.approval = { stepId, stepText: step.title, stepHash: hashText(step.title), risk: step.risk, status: "pending", decidedBy: null };
  return step.approval;
}

export function decideApproval(plan, stepId, { approve, actor, stepText }) {
  const step = findStep(plan, stepId);
  const approval = step.approval;
  if (!approval || approval.status !== "pending") throw new Error("no_pending_approval");
  if (!actor) throw new Error("actor_required");
  // The decision must name the exact text the approver saw.
  if (stepText !== approval.stepText || hashText(stepText) !== approval.stepHash) throw new Error("approval_text_mismatch");
  approval.status = approve ? "approved" : "rejected";
  approval.decidedBy = actor;
  if (!approve) step.status = "blocked";
  return approval;
}

export function recordEvidence(plan, stepId, evidence) {
  const step = findStep(plan, stepId);
  const tool = typeof evidence?.tool === "string" ? evidence.tool.trim() : "";
  if (!tool) throw new Error("tool_evidence_required");
  if (typeof evidence.ok !== "boolean") throw new Error("evidence_outcome_required");
  const entry = { tool, ok: evidence.ok, summary: String(evidence.summary || "").slice(0, 500),
    exitCode: Number.isInteger(evidence.exitCode) ? evidence.exitCode : null };
  step.evidence.push(entry);
  if (step.status === "pending") step.status = "in_progress";
  return entry;
}

export function completeStep(plan, stepId) {
  const step = findStep(plan, stepId);
  if (step.requiresApproval) {
    const a = step.approval;
    if (!a || a.status !== "approved" || a.stepHash !== hashText(step.title)) {
      return { ok: false, reason: "approval_missing_or_stale" };
    }
  }
  const good = step.evidence.filter(item => item.ok && (item.exitCode === null || item.exitCode === 0));
  if (!good.length) return { ok: false, reason: "no_tool_evidence" };
  if (step.kind === "test" && !good.some(item => TEST_TOOL.test(item.tool))) {
    return { ok: false, reason: "no_test_tool_evidence" };
  }
  step.status = "completed";
  return { ok: true };
}

export function failStep(plan, stepId, reason = "") {
  const step = findStep(plan, stepId);
  step.status = "failed";
  step.failure = String(reason).slice(0, 300);
}

const LABEL = { pending: "لم يبدأ", in_progress: "قيد التنفيذ", completed: "مكتمل بدليل", failed: "فشل", blocked: "موقوف" };
const RISK_AR = { low: "منخفضة", medium: "متوسطة", high: "عالية", critical: "حرجة" };

export function renderArabicReport(plan) {
  const steps = allSteps(plan);
  const count = status => steps.filter(step => step.status === status).length;
  const lines = [`تقرير التنفيذ: ${plan.request}`,
    `المكتمل بدليل: ${count("completed")} من ${steps.length}؛ فشل: ${count("failed")}؛ موقوف: ${count("blocked")}؛ لم يكتمل: ${steps.length - count("completed") - count("failed") - count("blocked")}`];
  for (const step of steps) {
    let line = `- [${step.id}] ${step.title} — ${LABEL[step.status] || step.status} (المخاطر: ${RISK_AR[step.risk]})`;
    if (step.requiresApproval) line += ` — الموافقة: ${step.approval?.status === "approved" ? "تمت" : step.approval?.status === "rejected" ? "مرفوضة" : "لم تتم"}`;
    const proof = step.evidence.filter(item => item.ok).map(item => item.tool);
    if (step.status === "completed" && proof.length) line += ` — الدليل: ${proof.join("، ")}`;
    if (step.status !== "completed" && step.status !== "failed") line += " — لا يُعد منجزًا";
    if (step.failure) line += ` — السبب: ${step.failure}`;
    lines.push(line);
  }
  return lines.join("\n");
}
