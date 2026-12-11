const REPOSITORY = "alhmdanybdhmhmwd-cmd/siraj-api-2026";
const BRANCH = "feat/barq-guardian-brain-execution-2026-12-10";
const API = "https://api.github.com";
const WORKFLOWS = [
  {
    name: "Backend tests",
    path: ".github/workflows/backend-tests.yml",
    jobs: ["auth-tests"]
  },
  {
    name: "BARQ Admin Quality",
    path: ".github/workflows/barq-admin-quality.yml",
    jobs: [
      "admin-quality",
      "admin-mobile-quality",
      "phase10-security-regressions",
      "phase10-recovery-regressions",
      "phase10-isolation-regressions"
    ]
  }
];

function fail(reasonCode) {
  return { ok: false, exitCode: null, summary: reasonCode };
}

async function githubJson(fetchImpl, url, token) {
  let response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: "Bearer " + token,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "BARQ-Brain-CI-Verifier"
      },
      redirect: "error",
      signal: AbortSignal.timeout(4500)
    });
  } catch {
    return { ok: false, reasonCode: "github_ci_network_unavailable" };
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

// Verifies completed GitHub Actions evidence for the exact trusted branch HEAD.
// It never dispatches workflows and never accepts client-supplied commit IDs.
export async function verifyBrainExecutionCi(fetchImpl = fetch, token) {
  if (typeof token !== "string" || !/^[A-Za-z0-9_=-]{20,8192}$/.test(token)) {
    return fail("github_ci_not_connected");
  }
  const branchResponse = await githubJson(fetchImpl,
    API + "/repos/" + REPOSITORY + "/branches/" + encodeURIComponent(BRANCH), token);
  if (!branchResponse.ok) return fail(branchResponse.reasonCode);
  const commitSha = branchResponse.value?.commit?.sha;
  if (branchResponse.value?.name !== BRANCH || !/^[a-f0-9]{40}$/i.test(commitSha || "")) {
    return fail("github_ci_branch_ref_invalid");
  }
  const runsResponse = await githubJson(fetchImpl,
    API + "/repos/" + REPOSITORY + "/actions/runs?head_sha=" + commitSha.toLowerCase() + "&per_page=100", token);
  if (!runsResponse.ok) return fail(runsResponse.reasonCode);
  const runs = runsResponse.value?.workflow_runs;
  if (!Array.isArray(runs)) return fail("github_ci_invalid_response");

  const verified = [];
  for (const workflow of WORKFLOWS) {
    const candidates = runs.filter(run => run && run.name === workflow.name &&
      run.path === workflow.path && run.event === "pull_request" &&
      run.head_branch === BRANCH && run.head_sha?.toLowerCase() === commitSha.toLowerCase() &&
      run.head_repository?.full_name === REPOSITORY);
    candidates.sort((a, b) => Number(b.run_attempt || 0) - Number(a.run_attempt || 0) ||
      String(b.created_at || "").localeCompare(String(a.created_at || "")));
    const selected = candidates[0];
    if (!selected) return fail("github_ci_workflow_missing_or_commit_mismatch");
    if (selected.status !== "completed") return fail("github_ci_workflow_in_progress");
    if (selected.conclusion !== "success" || !Number.isSafeInteger(Number(selected.id)) || Number(selected.id) < 1) {
      return fail("github_ci_workflow_not_successful");
    }
    const jobsResponse = await githubJson(fetchImpl,
      API + "/repos/" + REPOSITORY + "/actions/runs/" + Number(selected.id) + "/jobs?per_page=100", token);
    if (!jobsResponse.ok) return fail(jobsResponse.reasonCode);
    const jobs = jobsResponse.value?.jobs;
    if (!Array.isArray(jobs)) return fail("github_ci_invalid_response");
    if (jobs.some(job => !job || job.status !== "completed" || job.conclusion !== "success")) {
      return fail("github_ci_job_not_successful");
    }
    const successful = new Set(jobs.map(job => job.name));
    if (workflow.jobs.some(name => !successful.has(name))) return fail("github_ci_required_job_missing");
    verified.push({ workflow: workflow.name, runId: Number(selected.id), jobs: workflow.jobs });
  }

  return {
    ok: true,
    exitCode: 0,
    summary: JSON.stringify({ branch: BRANCH, commitSha: commitSha.toLowerCase(), verified })
  };
}
