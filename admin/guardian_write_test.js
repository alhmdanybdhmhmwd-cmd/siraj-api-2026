// A single-purpose, fixed-scope GitHub write probe for BARQ Guardian.
// It can only create one named test branch, one exact marker file, and one Draft PR.
const OWNER = "alhmdanybdhmhmwd-cmd";
const REPO = "siraj-api-2026";
const BASE = "feat/barq-guardian-brain-execution-2026-12-10";
const BRANCH = "test/guardian-write-check-2026-12-10";
const FILE = "BARQ_GUARDIAN_WRITE_TEST.md";
const CONTENT = "BARQ Guardian write test\n";
const API = "https://api.github.com";

async function github(fetchImpl, token, path, method = "GET", body) {
  const response = await fetchImpl(API + path, {
    method,
    headers: { Authorization: "Bearer " + token, Accept: "application/vnd.github+json",
      "Content-Type": "application/json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "BARQ-Guardian" },
    redirect: "error", signal: AbortSignal.timeout(12_000),
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  let data = {};
  try { data = await response.json(); } catch {}
  return { ok: response.ok, status: response.status, data };
}

export async function runGuardianWriteTest({ token, fetchImpl = fetch } = {}) {
  if (typeof token !== "string" || token.length < 10)
    return { ok: false, reasonCode: "github_write_token_unavailable", summary: "GitHub write credential is not configured", exitCode: null };
  const base = await github(fetchImpl, token, "/repos/" + OWNER + "/" + REPO + "/branches/" + encodeURIComponent(BASE));
  if (!base.ok || !/^[a-f0-9]{40}$/i.test(base.data?.commit?.sha || ""))
    return { ok: false, reasonCode: "github_base_branch_unavailable", summary: "Could not verify the approved base branch", exitCode: null };
  const created = await github(fetchImpl, token, "/repos/" + OWNER + "/" + REPO + "/git/refs", "POST",
    { ref: "refs/heads/" + BRANCH, sha: base.data.commit.sha });
  if (!created.ok) return { ok: false,
    reasonCode: created.status === 422 ? "github_test_branch_already_exists" : "github_test_branch_create_failed",
    summary: "Test branch creation failed (" + created.status + ")", exitCode: null };
  const file = await github(fetchImpl, token, "/repos/" + OWNER + "/" + REPO + "/contents/" + FILE + "?ref=" + encodeURIComponent(BRANCH), "PUT",
    { message: "test: add BARQ Guardian write permission marker", content: btoa(CONTENT), branch: BRANCH });
  if (!file.ok) return { ok: false, reasonCode: "github_test_file_create_failed", branchName: BRANCH,
    summary: "Branch created, but test file creation failed (" + file.status + "); no PR was opened", exitCode: null };
  const pull = await github(fetchImpl, token, "/repos/" + OWNER + "/" + REPO + "/pulls", "POST", {
    title: "test: BARQ Guardian GitHub write permission probe",
    body: "Owner-approved permission test only. Adds BARQ_GUARDIAN_WRITE_TEST.md on an isolated branch. Do not merge. No deployment or production changes.",
    head: BRANCH, base: BASE, draft: true
  });
  if (!pull.ok || !Number.isSafeInteger(pull.data?.number) || pull.data?.draft !== true || pull.data?.state !== "open" || pull.data?.merged === true)
    return { ok: false, reasonCode: "github_test_draft_pr_create_failed", branchName: BRANCH,
      commitSha: file.data?.commit?.sha || null, summary: "Branch and marker file created, but Draft PR creation was not confirmed (" + pull.status + ")", exitCode: null };
  return { ok: true, exitCode: 0, branchName: BRANCH, commitSha: file.data?.commit?.sha || null,
    pullRequestNumber: pull.data.number, pullRequestUrl: pull.data.html_url, merged: false, deployed: false,
    summary: JSON.stringify({ baseBranch: BASE, baseSha: base.data.commit.sha, branchName: BRANCH,
      file: FILE, content: CONTENT.trim(), pullRequestNumber: pull.data.number,
      pullRequestUrl: pull.data.html_url, draft: true, merged: false, deployed: false }) };
}

export async function verifyGuardianWriteTest({ token, fetchImpl = fetch } = {}) {
  if (typeof token !== "string" || token.length < 10)
    return { ok: false, reasonCode: "github_read_token_unavailable", summary: "GitHub credential is not configured", exitCode: null };
  const branch = await github(fetchImpl, token, "/repos/" + OWNER + "/" + REPO + "/branches/" + encodeURIComponent(BRANCH));
  if (!branch.ok || !/^[a-f0-9]{40}$/i.test(branch.data?.commit?.sha || ""))
    return { ok: false, reasonCode: "github_test_branch_not_found", summary: "Test branch was not found", exitCode: null };
  const file = await github(fetchImpl, token, "/repos/" + OWNER + "/" + REPO + "/contents/" + FILE + "?ref=" + encodeURIComponent(BRANCH));
  let decoded = "";
  try { decoded = atob(String(file.data?.content || "").replace(/\s/g, "")); } catch {}
  if (!file.ok || decoded !== CONTENT)
    return { ok: false, reasonCode: "github_test_file_verification_failed", summary: "Test marker file or its exact content could not be verified", exitCode: null };
  const pulls = await github(fetchImpl, token, "/repos/" + OWNER + "/" + REPO + "/pulls?state=all&head=" + OWNER + ":" + encodeURIComponent(BRANCH) + "&base=" + encodeURIComponent(BASE));
  const pr = Array.isArray(pulls.data) ? pulls.data.find(item => item?.state === "open" && item?.draft === true && item?.merged_at == null) : null;
  if (!pulls.ok || !pr)
    return { ok: false, reasonCode: "github_test_draft_pr_verification_failed", summary: "An open, unmerged Draft PR was not found", exitCode: null };
  return { ok: true, exitCode: 0, summary: JSON.stringify({ branchName: BRANCH, branchSha: branch.data.commit.sha,
    file: FILE, content: decoded.trim(), pullRequestNumber: pr.number, pullRequestUrl: pr.html_url,
    draft: pr.draft, merged: false, deployed: false }) };
}

export async function inspectGuardianWriteTest({ token, fetchImpl = fetch } = {}) {
  if (typeof token !== "string" || token.length < 10)
    return { ok: false, reasonCode: "github_read_token_unavailable", summary: "GitHub credential is not configured", exitCode: null };
  const base = await github(fetchImpl, token, "/repos/" + OWNER + "/" + REPO + "/branches/" + encodeURIComponent(BASE));
  if (!base.ok || !/^[a-f0-9]{40}$/i.test(base.data?.commit?.sha || ""))
    return { ok: false, reasonCode: "github_base_branch_unavailable", summary: "Approved base branch could not be verified", exitCode: null };
  const testBranch = await github(fetchImpl, token, "/repos/" + OWNER + "/" + REPO + "/branches/" + encodeURIComponent(BRANCH));
  if (testBranch.ok)
    return { ok: false, reasonCode: "github_test_branch_already_exists", summary: "The fixed test branch already exists; preflight stopped without changing it", exitCode: null };
  if (testBranch.status !== 404)
    return { ok: false, reasonCode: "github_test_branch_preflight_failed", summary: "Could not safely confirm that the test branch is unused (" + testBranch.status + ")", exitCode: null };
  return { ok: true, exitCode: 0, summary: JSON.stringify({ baseBranch: BASE, baseSha: base.data.commit.sha,
    testBranch: BRANCH, testBranchAvailable: true, writeNotAttempted: true }) };
}
