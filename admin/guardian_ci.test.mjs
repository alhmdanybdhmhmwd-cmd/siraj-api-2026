import test from "node:test";
import assert from "node:assert/strict";
import { verifyGuardianGitHubCi } from "./guardian_ci.js";

const SHA = "e7487f4d459ab8d3129b39d5dbc2a9c4395a76c2";
const workflows = [
  { id: 101, name: "Backend tests", path: ".github/workflows/backend-tests.yml",
    jobNames: ["auth-tests"] },
  { id: 102, name: "BARQ Admin Quality", path: ".github/workflows/barq-admin-quality.yml",
    jobNames: ["admin-quality", "admin-mobile-quality", "phase10-recovery-regressions",
      "phase10-security-regressions", "phase10-isolation-regressions"] },
  { id: 103, name: "BARQ Android quality gate", path: ".github/workflows/barq-android-quality.yml",
    jobNames: ["android-quality"] }
];

function makeFetch({ failedJob = null, wrongSha = null, missingWorkflow = null,
  incompleteJob = null, failedRun = null, wrongBranch = null, wrongRepository = null,
  wrongEvent = null, expectedToken = null } = {}) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    if (expectedToken) assert.equal(options.headers.Authorization, `Bearer ${expectedToken}`);
    else assert.equal(options.headers.Authorization, undefined);
    if (String(url).includes("/actions/runs?")) {
      return new Response(JSON.stringify({
        workflow_runs: workflows.filter(w => w.name !== missingWorkflow).map(w => ({
          id: w.id, name: w.name, path: w.path, head_sha: w.name === wrongSha
            ? "0".repeat(40) : SHA,
          head_branch: w.name === wrongBranch ? "untrusted-branch" : "feat/barq-brain-guardian-autonomy-2026-12-05",
          head_repository: { full_name: w.name === wrongRepository
            ? "someone-else/untrusted-fork" : "alhmdanybdhmhmwd-cmd/siraj-api-2026" },
          event: w.name === wrongEvent ? "push" : "pull_request", status: "completed",
          conclusion: w.name === failedRun ? "failure" : "success",
          run_number: 1, run_attempt: 1, created_at: "2026-12-05T00:00:00Z"
        }))
      }), { status: 200 });
    }
    const id = Number(String(url).match(/runs\/(\d+)\/jobs/)?.[1]);
    const workflow = workflows.find(w => w.id === id);
    const jobs = workflow.jobNames.map(name => ({
      name,
      status: incompleteJob === name ? "in_progress" : "completed",
      conclusion: failedJob === name ? "failure" : "success"
    }));
    return new Response(JSON.stringify({ jobs }), { status: 200 });
  };
  return { fetchImpl, calls };
}

test("Guardian verifies every required GitHub workflow and job on the exact commit", async () => {
  const { fetchImpl, calls } = makeFetch();
  const result = await verifyGuardianGitHubCi(SHA, fetchImpl);
  assert.equal(result.ok, true);
  assert.equal(result.evidence.length, 4);
  assert.deepEqual(result.evidence.map(item => item.testKey),
    ["backend_tests", "admin_quality", "admin_mobile_quality", "barq_android_quality"]);
  assert.equal(result.evidence.every(item => item.commitSha === SHA), true);
  assert.equal(calls.length, 4);
  assert.equal(calls.every(call => call.options.headers["X-GitHub-Api-Version"] === "2022-11-28"), true);
});

test("Guardian fails closed when a workflow or job is missing, stale, incomplete, or failed", async () => {
  for (const options of [
    { missingWorkflow: "Backend tests" },
    { wrongSha: "Backend tests" },
    { wrongBranch: "Backend tests" },
    { wrongRepository: "Backend tests" },
    { wrongEvent: "Backend tests" },
    { failedRun: "BARQ Admin Quality" },
    { failedJob: "admin-mobile-quality" },
    { incompleteJob: "android-quality" }
  ]) {
    const result = await verifyGuardianGitHubCi(SHA, makeFetch(options).fetchImpl);
    assert.equal(result.ok, false, JSON.stringify(options));
    assert.equal(result.evidence.length, 0);
  }
});

test("Guardian distinguishes pending CI from a confirmed failure before rollback", async () => {
  const failedWorkflow = await verifyGuardianGitHubCi(SHA,
    makeFetch({ failedRun: "BARQ Admin Quality" }).fetchImpl);
  assert.equal(failedWorkflow.reasonCode, "github_ci_workflow_failed");
  const failedJob = await verifyGuardianGitHubCi(SHA,
    makeFetch({ failedJob: "admin-mobile-quality" }).fetchImpl);
  assert.equal(failedJob.reasonCode, "github_ci_job_failed");
  const pendingJob = await verifyGuardianGitHubCi(SHA,
    makeFetch({ incompleteJob: "admin-mobile-quality" }).fetchImpl);
  assert.equal(pendingJob.reasonCode, "github_ci_jobs_in_progress");
});

test("Guardian rejects malformed commits and unavailable or rate-limited GitHub API responses", async () => {
  assert.deepEqual(await verifyGuardianGitHubCi("not-a-commit", async () => {
    throw new Error("must not fetch");
  }), { ok: false, reasonCode: "github_ci_invalid_commit", evidence: [] });
  for (const status of [403, 429, 503]) {
    const result = await verifyGuardianGitHubCi(SHA, async () => new Response("unavailable", { status }));
    assert.equal(result.ok, false);
    assert.equal(result.evidence.length, 0);
    assert.equal(result.reasonCode, status === 403 || status === 429
      ? "github_ci_rate_limited" : "github_ci_unavailable");
  }
  const networkFailure = await verifyGuardianGitHubCi(SHA, async () => {
    throw new Error("simulated network failure");
  });
  assert.deepEqual(networkFailure, {
    ok: false, reasonCode: "github_ci_unavailable", evidence: []
  });
  const malformedResponse = await verifyGuardianGitHubCi(SHA, async () =>
    new Response("not-json", { status: 200 }));
  assert.deepEqual(malformedResponse, {
    ok: false, reasonCode: "github_ci_invalid_response", evidence: []
  });
  const invalidToken = await verifyGuardianGitHubCi(SHA, async () => {
    throw new Error("invalid token must not make a request");
  }, "bad token");
  assert.deepEqual(invalidToken, {
    ok: false, reasonCode: "github_ci_invalid_token_configuration", evidence: []
  });
  const token = "github_pat_" + "a".repeat(30);
  const authenticated = await verifyGuardianGitHubCi(SHA,
    makeFetch({ expectedToken: token }).fetchImpl, token);
  assert.equal(authenticated.ok, true);
});


test("Guardian CI resolves the approved branch head itself before verifying evidence", async () => {
  const { fetchImpl: workflowFetch, calls } = makeFetch();
  const seen = [];
  const fetchImpl = async (url, options) => {
    seen.push(String(url));
    if (String(url).includes("/git/ref/heads/")) {
      return new Response(JSON.stringify({ ref: "refs/heads/feat/barq-brain-guardian-autonomy-2026-12-05", object: { type: "commit", sha: SHA } }), { status: 200 });
    }
    return workflowFetch(url, options);
  };
  const result = await (await import("./guardian_ci.js")).verifyGuardianBranchCi(fetchImpl);
  assert.equal(result.ok, true);
  assert.equal(result.branch, "feat/barq-brain-guardian-autonomy-2026-12-05");
  assert.equal(result.evidence.length, 4);
  assert.match(seen[0], /git\/ref\/heads\/feat%2Fbarq-brain-guardian-autonomy-2026-12-05$/);
  assert.equal(calls.length, 4);
});

test("Guardian CI fails closed when the approved branch ref cannot be trusted", async () => {
  const result = await (await import("./guardian_ci.js")).verifyGuardianBranchCi(async () =>
    new Response(JSON.stringify({ ref: "refs/heads/untrusted", object: { type: "commit", sha: "not-a-commit" } }), { status: 200 }));
  assert.deepEqual(result, { ok: false, reasonCode: "github_ci_invalid_branch_ref", evidence: [] });
});

test("Guardian repair CI resolves its own branch SHA and requires every workflow on that exact branch", async () => {
  const { fetchImpl: workflowFetch } = makeFetch();
  const branch = "barq-brain/repair/admin/fix-safe-check";
  const seen = [];
  const fetchImpl = async (url, options) => {
    seen.push(String(url));
    if (String(url).includes("/git/ref/heads/")) {
      return new Response(JSON.stringify({
        ref: "refs/heads/" + branch,
        object: { type: "commit", sha: SHA }
      }), { status: 200 });
    }
    const response = await workflowFetch(url, options);
    if (String(url).includes("/actions/runs?")) {
      const payload = await response.json();
      for (const run of payload.workflow_runs) run.head_branch = branch;
      return new Response(JSON.stringify(payload), { status: 200 });
    }
    return response;
  };
  const result = await (await import("./guardian_ci.js")).verifyGuardianRepairBranchCi("barq-brain/repair/admin/fix-safe-check", fetchImpl);
  assert.equal(result.ok, true);
  assert.equal(result.branch, branch);
  assert.equal(result.evidence.length, 4);
  assert.match(seen[0], /git\/ref\/heads\/barq-brain%2Frepair%2Fadmin%2Ffix-safe-check$/);
});

test("Guardian repair CI rejects a workflow run from another branch", async () => {
  const { fetchImpl: workflowFetch } = makeFetch();
  const fetchImpl = async (url, options) => {
    if (String(url).includes("/git/ref/heads/")) {
      return new Response(JSON.stringify({
        ref: "refs/heads/barq-brain/repair/admin/fix-safe-check",
        object: { type: "commit", sha: SHA }
      }), { status: 200 });
    }
    const response = await workflowFetch(url, options);
    if (String(url).includes("/actions/runs?")) {
      const payload = await response.json();
      payload.workflow_runs[0].head_branch = "untrusted-branch";
      return new Response(JSON.stringify(payload), { status: 200 });
    }
    return response;
  };
  const result = await (await import("./guardian_ci.js")).verifyGuardianRepairBranchCi("barq-brain/repair/admin/fix-safe-check", fetchImpl);
  assert.equal(result.ok, false);
  assert.equal(result.reasonCode, "github_ci_workflow_missing_or_commit_mismatch");
});
