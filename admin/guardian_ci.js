const GITHUB_REPOSITORY = "alhmdanybdhmhmwd-cmd/siraj-api-2026";
const GUARDIAN_BRANCH = "feat/barq-brain-guardian-autonomy-2026-12-05";
const GITHUB_API = "https://api.github.com";
const WORKFLOWS = [
  {
    name: "Backend tests",
    path: ".github/workflows/backend-tests.yml",
    keys: ["backend_tests"],
    requiredJobs: ["auth-tests"]
  },
  {
    name: "BARQ Admin Quality",
    path: ".github/workflows/barq-admin-quality.yml",
    keys: ["admin_quality", "admin_mobile_quality"],
    requiredJobs: [
      "admin-quality",
      "admin-mobile-quality",
      "phase10-recovery-regressions",
      "phase10-security-regressions",
      "phase10-isolation-regressions"
    ]
  },
  {
    name: "BARQ Android quality gate",
    path: ".github/workflows/barq-android-quality.yml",
    keys: ["barq_android_quality"],
    requiredJobs: ["android-quality"]
  }
];

function failure(reasonCode) {
  return { ok: false, reasonCode, evidence: [] };
}

async function githubJson(fetchImpl, url, token) {
  let response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "BARQ-Guardian-CI-Verifier",
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      redirect: "error",
      signal: AbortSignal.timeout(8000)
    });
  } catch {
    return { ok: false, reasonCode: "github_ci_unavailable" };
  }
  if (!response || response.status !== 200) {
    return { ok: false, reasonCode: response?.status === 403 || response?.status === 429
      ? "github_ci_rate_limited" : "github_ci_unavailable" };
  }
  try {
    return { ok: true, value: await response.json() };
  } catch {
    return { ok: false, reasonCode: "github_ci_invalid_response" };
  }
}

function latestWorkflowRun(runs, workflow, expectedBranch = GUARDIAN_BRANCH) {
  const candidates = runs.filter(run =>
    run && run.name === workflow.name && run.path === workflow.path &&
    run.head_sha && typeof run.head_sha === "string" &&
    run.event === "pull_request" &&
    run.head_branch === expectedBranch &&
    run.head_repository?.full_name === GITHUB_REPOSITORY
  );
  candidates.sort((a, b) =>
    Number(b.run_number || 0) - Number(a.run_number || 0) ||
    Number(b.run_attempt || 0) - Number(a.run_attempt || 0) ||
    String(b.created_at || "").localeCompare(String(a.created_at || ""))
  );
  return candidates[0] || null;
}

export async function verifyGuardianGitHubCi(commitSha, fetchImpl = fetch, token = null, expectedBranch = GUARDIAN_BRANCH) {
  if (typeof commitSha !== "string" || !/^[a-f0-9]{40}$/i.test(commitSha)) {
    return failure("github_ci_invalid_commit");
  }
  if (typeof expectedBranch !== "string" || !/^(?:feat\/barq-brain-guardian-autonomy-2026-12-05|barq-brain\/repair\/(?:barq|admin)\/[a-z0-9]+(?:-[a-z0-9]+){0,5}|barq-brain\/repair\/[a-z0-9]+(?:-[a-z0-9]+){0,5})$/.test(expectedBranch)){
    return failure("github_ci_invalid_branch");
  }
  if (token !== null && (typeof token !== "string" || !/^[A-Za-z0-9_=-]{20,8192}$/.test(token))) {
    return failure("github_ci_invalid_token_configuration");
  }
  const runsResponse = await githubJson(fetchImpl,
    `${GITHUB_API}/repos/${GITHUB_REPOSITORY}/actions/runs?head_sha=${commitSha.toLowerCase()}&per_page=100`, token);
  if (!runsResponse.ok) return failure(runsResponse.reasonCode);
  const runs = runsResponse.value?.workflow_runs;
  if (!Array.isArray(runs)) return failure("github_ci_invalid_response");

  const evidence = [];
  for (const workflow of WORKFLOWS) {
    const run = latestWorkflowRun(runs, workflow, expectedBranch);
    if (!run || run.head_sha.toLowerCase() !== commitSha.toLowerCase()) {
      return failure("github_ci_workflow_missing_or_commit_mismatch");
    }
    if (run.event !== "pull_request" || run.head_branch !== expectedBranch ||
        run.head_repository?.full_name !== GITHUB_REPOSITORY) {
      return failure("github_ci_untrusted_workflow_context");
    }
    if (run.status !== "completed") return failure("github_ci_workflow_in_progress");
    if (run.conclusion === "failure") return failure("github_ci_workflow_failed");
    if (run.conclusion !== "success" ||
        !Number.isSafeInteger(Number(run.id)) || Number(run.id) <= 0) {
      return failure("github_ci_workflow_not_successful");
    }
    const jobsResponse = await githubJson(fetchImpl,
      `${GITHUB_API}/repos/${GITHUB_REPOSITORY}/actions/runs/${Number(run.id)}/jobs?per_page=100`, token);
    if (!jobsResponse.ok) return failure(jobsResponse.reasonCode);
    const jobs = jobsResponse.value?.jobs;
    if (!Array.isArray(jobs)) return failure("github_ci_invalid_response");
    const successfulJobs = new Set(jobs.filter(job =>
      job && job.status === "completed" && job.conclusion === "success"
    ).map(job => job.name));
    if (jobs.some(job => job && job.status === "completed" && job.conclusion === "failure")) {
      return failure("github_ci_job_failed");
    }
    if (jobs.some(job => !job || job.status !== "completed")) {
      return failure("github_ci_jobs_in_progress");
    }
    if (workflow.requiredJobs.some(name => !successfulJobs.has(name)) ||
        jobs.some(job => !job || job.conclusion !== "success")) {
      return failure("github_ci_required_job_not_successful");
    }
    for (const key of workflow.keys) {
      evidence.push({
        testKey: key,
        conclusion: "success",
        commitSha: commitSha.toLowerCase(),
        workflowRunId: String(run.id)
      });
    }
  }
  return { ok: true, reasonCode: "github_ci_verified", evidence };
}


// Resolve the trusted Guardian branch head on the server; callers cannot choose
// a commit SHA or submit their own CI evidence.
export async function verifyGuardianBranchCi(fetchImpl = fetch, token = null) {
  const refResponse = await githubJson(fetchImpl,
    `${GITHUB_API}/repos/${GITHUB_REPOSITORY}/git/ref/heads/${encodeURIComponent(GUARDIAN_BRANCH)}`, token);
  if (!refResponse.ok) return failure(refResponse.reasonCode);
  const commitSha = refResponse.value?.object?.sha;
  if (refResponse.value?.ref !== `refs/heads/${GUARDIAN_BRANCH}` ||
      refResponse.value?.object?.type !== "commit" ||
      typeof commitSha !== "string" || !/^[a-f0-9]{40}$/i.test(commitSha)) {
    return failure("github_ci_invalid_branch_ref");
  }
  const result = await verifyGuardianGitHubCi(commitSha, fetchImpl, token);
  return { ...result, ...(result.ok ? { branch: GUARDIAN_BRANCH } : {}) };
}


// Verify a repair branch by resolving its head from GitHub; callers cannot
// provide a commit SHA or substitute CI evidence.
export async function verifyGuardianRepairBranchCi(branch, fetchImpl = fetch, token = null) {
  if (typeof branch !== "string" ||
      !/^(?:barq-brain\/repair\/(?:barq|admin)\/[a-z0-9]+(?:-[a-z0-9]+){0,5}|barq-brain\/repair\/[a-z0-9]+(?:-[a-z0-9]+){0,5})$/.test(branch)) {
    return failure("github_ci_invalid_repair_branch");
  }
  const refResponse = await githubJson(fetchImpl,
    `${GITHUB_API}/repos/${GITHUB_REPOSITORY}/git/ref/heads/${encodeURIComponent(branch)}`, token);
  if (!refResponse.ok) return failure(refResponse.reasonCode);
  const commitSha = refResponse.value?.object?.sha;
  if (refResponse.value?.ref !== `refs/heads/${branch}` ||
      refResponse.value?.object?.type !== "commit" ||
      typeof commitSha !== "string" || !/^[a-f0-9]{40}$/i.test(commitSha)) {
    return failure("github_ci_invalid_repair_branch_ref");
  }
  const result = await verifyGuardianGitHubCi(commitSha, fetchImpl, token, branch);
  return { ...result, ...(result.ok ? { branch } : {}) };
}
