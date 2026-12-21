import test from "node:test";
import assert from "node:assert/strict";
import { verifyBrainExecutionCi } from "./brain_ci_runner.js";

const commitSha = "a".repeat(40);
const token = "github-token-for-test-1234567890";
const workflows = [
  { name: "Backend tests", path: ".github/workflows/backend-tests.yml", id: 101,
    jobs: ["auth-tests"] },
  { name: "BARQ Admin Quality", path: ".github/workflows/barq-admin-quality.yml", id: 102,
    jobs: ["admin-quality", "admin-mobile-quality", "phase10-security-regressions",
      "phase10-recovery-regressions", "phase10-isolation-regressions"] }
];
function response(value, status = 200) {
  return { status, async json() { return value; } };
}
function makeFetch({ failJobs = false, wrongBranch = false, pending = false } = {}) {
  const calls = [];
  const fetchImpl = async url => {
    calls.push(String(url));
    if (String(url).includes("/branches/")) {
      return response({ name: "feat/barq-guardian-brain-execution-2026-12-10",
        commit: { sha: commitSha } });
    }
    if (String(url).includes("/actions/runs?")) {
      return response({ workflow_runs: workflows.map(item => ({
        id: item.id, name: item.name, path: item.path, event: "pull_request",
        head_branch: wrongBranch ? "untrusted-branch" : "feat/barq-guardian-brain-execution-2026-12-10",
        head_sha: commitSha, head_repository: { full_name: "alhmdanybdhmhmwd-cmd/siraj-api-2026" },
        status: pending ? "in_progress" : "completed",
        conclusion: pending ? null : "success", run_attempt: 1
      })) });
    }
    const id = Number(String(url).match(/runs\/(\d+)\/jobs/)?.[1]);
    const item = workflows.find(workflow => workflow.id === id);
    return response({ jobs: item.jobs.map(name => ({
      name, status: "completed", conclusion: failJobs && name === "admin-mobile-quality" ? "failure" : "success"
    })) });
  };
  return { fetchImpl, calls };
}

test("verifies exact trusted branch HEAD and all required successful workflow jobs", async () => {
  const { fetchImpl, calls } = makeFetch();
  const result = await verifyBrainExecutionCi(fetchImpl, token);
  assert.equal(result.ok, true);
  assert.equal(result.exitCode, 0);
  const evidence = JSON.parse(result.summary);
  assert.equal(evidence.commitSha, commitSha);
  assert.equal(evidence.verified.length, 2);
  assert.equal(calls.length, 4);
});

test("rejects workflow evidence from another branch", async () => {
  const { fetchImpl } = makeFetch({ wrongBranch: true });
  const result = await verifyBrainExecutionCi(fetchImpl, token);
  assert.equal(result.ok, false);
  assert.equal(result.summary, "github_ci_workflow_missing_or_commit_mismatch");
});

test("rejects incomplete workflow runs and failed jobs", async () => {
  const pending = await verifyBrainExecutionCi(makeFetch({ pending: true }).fetchImpl, token);
  assert.equal(pending.summary, "github_ci_workflow_in_progress");
  const failed = await verifyBrainExecutionCi(makeFetch({ failJobs: true }).fetchImpl, token);
  assert.equal(failed.summary, "github_ci_job_not_successful");
});

test("requires an authorized GitHub token and never treats missing access as success", async () => {
  const result = await verifyBrainExecutionCi(async () => {
    throw new Error("must not call fetch");
  }, null);
  assert.equal(result.ok, false);
  assert.equal(result.summary, "github_ci_not_connected");
});
