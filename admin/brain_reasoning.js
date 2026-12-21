const CONTINUATION_RE = /\b(?:continue|resume|pick up|carry on)\b|واصل|كمل|تابع|استكمل|نكمل/i;
const STATUS_RE = /\b(?:status|progress|where are we|what remains)\b|الحالة|التقدم|وين وصل|ما المتبقي|ايش باقي/i;
const DIAGNOSIS_RE = /\b(?:diagnos|investigat|analy[sz]e|troubleshoot)\w*\b|شخّص|شخص|حلل|افحص|سبب المشكلة|العائق/i;
const ENGINEERING_RE = /\b(?:implement|code|edit|write|fix|repair|build|refactor|test)\w*\b|برمج|اكتب|عدّل|عدل|اصلح|أصلح|نفذ|اختبر|طور|طوّر|اصلاح|إصلاح|اكمال|إكمال|أكمل البرمجة/i;
const PLAN_RE = /\b(?:plan|steps|design|propose)\w*\b|خطة|خطوات|صمم|اقترح/i;
const APPROVAL_RE = /\b(?:merge|deploy|publish|release|production|delete|destroy|rotate secrets|change permissions|spend)\w*\b|ادمج|انشر|الإنتاج|الانتاج|احذف|حذف|امسح|غيّر الصلاحيات|غير الصلاحيات|غيّر الأسرار|غير الاسرار/i;
const BARQ_ADMIN_RE = /barq\s*(?:admin|brain)|تطبيق الإدارة|تطبيق الادارة|التطبيق الإداري|التطبيق الاداري|تطبيق المدير/i;
const BARQ_RE = /(?:^|[^a-z])barq(?!\s*(?:admin|brain))|تطبيق برق|برق|سبارك|spark/i;

export function classifyBrainRequest(task = {}, workspace = {}) {
  const text = [task?.title, task?.description, task?.prompt]
    .filter(value => typeof value === "string").join(" ").trim();
  const adminMention = BARQ_ADMIN_RE.test(text);
  const barqMention = BARQ_RE.test(text);
  const explicitBoth = (adminMention && barqMention) ||
    /both projects|both apps|the two projects|المشروعين|التطبيقين|كلا المشروعين|كلا التطبيقين/i.test(text);
  const workspaceProject = String(workspace?.current_project || "BARQ_ADMIN").toUpperCase();
  const projectScope = explicitBoth ? "BOTH" :
    adminMention ? "BARQ_ADMIN" :
    barqMention ? "BARQ" :
    /BARQ/.test(workspaceProject) && !/ADMIN/.test(workspaceProject) ? "BARQ" : "BARQ_ADMIN";
  const continuation = CONTINUATION_RE.test(text);
  const diagnosis = DIAGNOSIS_RE.test(text);
  const engineering = ENGINEERING_RE.test(text);
  const status = STATUS_RE.test(text);
  const planning = PLAN_RE.test(text);
  const approvalIntentText = text
    .replace(/(?:لا|ممنوع|بدون)\s*(?:تعديل|تعدل|تعدّل|تغيير|تغير|تغيّر|تمس|تلمس|المساس)\s*(?:أي\s+)?(?:(?:ملفات?|بيانات?)\s+)?(?:الإنتاج|الانتاج|إنتاجية|انتاجية|production)(?:\s+(?:data|environment|changes|files))?/gi, " ")
    .replace(/\b(?:do not|don't|never|without|no)\s+(?:(?:merge|deploy|publish|release|delete|destroy|spend|modify|change|alter|touch)\w*\s+)*(?:to\s+)?production(?:\s+(?:data|environment|changes|files))?\b/gi, " ")
    .replace(/\b(?:do not|don't|without)\s+(?:merge\w*|deploy\w*|publish\w*|release\w*|delete\w*|destroy\w*|spend\w*)\b/gi, " ")
    .replace(/لا\s*(?:تدمج|ادمج|تنشر|انشر|تحذف|احذف|تمسح|امسح)|بدون\s+(?:دمج|نشر|حذف|مسح)/gi, " ");
  const requiresApproval = APPROVAL_RE.test(approvalIntentText);
  const intent = requiresApproval ? "consequential_action" :
    engineering ? "engineering" :
    diagnosis ? "diagnosis" :
    status ? "status" :
    continuation ? "continuation" :
    planning ? "planning" : "question";
  const complexity = text.length > 700 || (engineering && /and|then|also|وبعدها|ثم|كذلك/i.test(text))
    ? "multi_step" : engineering || diagnosis || planning ? "non_trivial" : "simple";
  return Object.freeze({
    intent,
    continuation,
    resumeFromCheckpoint: continuation || engineering,
    projectScope,
    workspaceProject,
    explicitCrossProject: explicitBoth,
    complexity,
    requiresEvidence: complexity !== "simple" || status || diagnosis,
    requiresApproval,
    executionAllowedByClassification: !requiresApproval
  });
}

export function buildBrainExecutionPlan(classification) {
  const scope = classification?.projectScope || "BARQ_ADMIN";
  const approvalRequired = Boolean(classification?.requiresApproval);
  return [
    { id: "understand", status: "pending", scope, gate: "request_intent_and_outcome" },
    { id: "resume", status: "pending", scope, gate: "latest_verified_checkpoint" },
    { id: "inspect", status: "pending", scope, gate: "source_and_evidence" },
    { id: "plan", status: "pending", scope, gate: "dependencies_risks_and_acceptance" },
    { id: "execute", status: approvalRequired ? "blocked" : "pending", scope,
      gate: approvalRequired ? "explicit_action_specific_owner_approval" : "available_authorized_tools" },
    { id: "verify", status: "pending", scope, gate: "exact_revision_and_relevant_tests" },
    { id: "checkpoint", status: "pending", scope, gate: "durable_resume_and_evidence_record" }
  ];
}

export function buildTaskResumeContext(checkpoint) {
  if (!checkpoint || typeof checkpoint !== "object") return null;
  const safeString = (value, max) => typeof value === "string" ? value.slice(0, max) : "";
  let output = {};
  try {
    const parsed = JSON.parse(String(checkpoint.output_json || "{}"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) output = parsed;
  } catch {
    output = { priorOutputText: safeString(checkpoint.output_json, 4000) };
  }
  const answer = safeString(output.answer || output.priorOutputText, 8000);
  return Object.freeze({
    sequence: Number.isSafeInteger(checkpoint.sequence) && checkpoint.sequence > 0 ? checkpoint.sequence : null,
    completedStep: safeString(checkpoint.completed_step, 240),
    nextAction: safeString(checkpoint.next_action, 500),
    priorAnswer: answer,
    createdAt: safeString(checkpoint.created_at, 40)
  });
}
