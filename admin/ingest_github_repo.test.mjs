import test from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { shouldIndexPath, splitKnowledgeContent, inferSourceType, normalizeAdminApiUrl, summarizeIndexCoverage, selectIndexBatch, normalizeAllowedRepositories, selectIndexBatchWithSkips, ingestRepository, reconcileRepository, containsLikelySecret, classifyIndexPath, fetchWithRetry, createKnowledgeChunkRecords, planKnowledgeReconciliation } from "./ingest_github_repo.mjs";

test("repository ingestion allowlists project files and excludes secrets/build output", () => {
  assert.equal(shouldIndexPath("docs/BARQ_PRODUCT.md"), true);
  assert.equal(shouldIndexPath("src/src/index.js"), true);
  assert.equal(shouldIndexPath("android/app/src/main/AndroidManifest.xml"), true);
  assert.equal(shouldIndexPath("android/app/build.gradle.kts"), true);
  assert.equal(shouldIndexPath("scripts/check_schema.py"), true);
  assert.equal(shouldIndexPath("secrets/private_notes.md"), false);
  assert.equal(shouldIndexPath("admin/pubspec.lock"), false);
  assert.equal(shouldIndexPath("android/app/google-services.json"), false);
  assert.equal(shouldIndexPath(".env.production"), false);
  assert.equal(shouldIndexPath("android/build/app.apk"), false);
  assert.equal(shouldIndexPath("../../secret.txt"), false);
  assert.equal(classifyIndexPath("secrets/private_notes.md"), "sensitive_path");
  assert.equal(classifyIndexPath("README.rst"), "unsupported_extension");
  assert.equal(classifyIndexPath(".env.local"), "sensitive_path");
  assert.equal(classifyIndexPath("docs/guide.md"), null);
});

test("knowledge chunking preserves content and stays within configured bounds", () => {
  const source = ("BARQ project knowledge line\n").repeat(900);
  const chunks = splitKnowledgeContent(source, 1000);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every(chunk => chunk.length <= 1000));
  assert.equal(chunks.join("\n").replace(/\n+/g, "\n").length > 0, true);
  const newline = String.fromCharCode(10);
  const whitespaceSource = "  leading indentation" + newline + newline + "trailing spaces  " + newline;
  assert.equal(splitKnowledgeContent(whitespaceSource, 100).join(""), whitespaceSource);
  const crlfSource = "  " + String.fromCharCode(13, 10) + "  ";
  assert.equal(splitKnowledgeContent(crlfSource, 100).join(""), "  " + newline + "  ");
});

test("repository source type follows the project documentation category", () => {
  assert.equal(inferSourceType("docs/BARQ_ARCHITECTURE_BLUEPRINT.md"), "architecture_decision");
  assert.equal(inferSourceType("docs/BARQ_PRODUCT_REQUIREMENTS.md"), "product_requirement");
  assert.equal(inferSourceType("migrations/0001_core.sql"), "api_contract");
  assert.equal(inferSourceType("src/src/index.js"), "repository_file");
});

test("knowledge ingestion only accepts HTTPS Admin API endpoints", () => {
  assert.equal(normalizeAdminApiUrl("https://admin.example.com/").toString(), "https://admin.example.com");
  assert.throws(() => normalizeAdminApiUrl("http://admin.example.com"), /must_be_https/);
  assert.throws(() => normalizeAdminApiUrl("https://user:pass@admin.example.com"), /must_be_https/);
  assert.throws(() => normalizeAdminApiUrl("not-a-url"), /invalid_admin_api_url/);
});



test("index coverage reports remaining files and rejects impossible counts", () => {
  assert.deepEqual(summarizeIndexCoverage(420, 300), {
    eligibleFiles: 420,
    processedFiles: 300,
    remainingFiles: 120,
    complete: false
  });
  assert.deepEqual(summarizeIndexCoverage(12, 12), {
    eligibleFiles: 12,
    processedFiles: 12,
    remainingFiles: 0,
    complete: true
  });
  assert.throws(() => summarizeIndexCoverage(10, 11), /invalid_index_coverage/);
});


test("repository ingestion refuses truncated GitHub trees before indexing partial knowledge", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const revision = "c".repeat(40);
  try {
    globalThis.fetch = async input => {
      const url = String(input);
      calls.push(url);
      if (url.includes("/commits/")) {
        return new Response(JSON.stringify({ sha: revision }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (url.includes("/git/trees/")) {
        return new Response(JSON.stringify({ truncated: true, tree: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      throw new Error("unexpected_fetch_url");
    };

    await assert.rejects(ingestRepository({
      repository: "owner/repo",
      ref: "HEAD",
      githubToken: "read-only-test-token",
      adminApiUrl: "https://admin-preview.example.workers.dev",
      ownerToken: "short-lived-test-token",
      allowedRepositories: ["owner/repo"]
    }), /repository_tree_truncated_refusing_partial_index/);

    assert.equal(calls.length, 2);
    assert.equal(calls.some(url => url.endsWith("/v1/knowledge")), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("repository reconciliation fetches every indexed page and reports stale and missing current sources", async () => {
  const originalFetch = globalThis.fetch;
  const revision = "d".repeat(40);
  const oldRevision = "e".repeat(40);
  const cursor = "123e4567-e89b-42d3-a456-426614174000";
  const repository = "owner/barq";
  const calls = [];
  try {
    globalThis.fetch = async input => {
      const url = new URL(String(input));
      calls.push(url);
      if (url.pathname.endsWith("/commits/main")) {
        return new Response(JSON.stringify({
          sha: revision,
          commit: { tree: { sha: "ffffffffffffffffffffffffffffffffffffffff" } }
        }), { status: 200 });
      }
      if (url.pathname.endsWith("/git/trees/" + revision)) {
        return new Response(JSON.stringify({
          sha: "ffffffffffffffffffffffffffffffffffffffff",
          truncated: false,
          tree: [
            { type: "blob", path: "docs/a.md", size: 100 },
            { type: "blob", path: "docs/b.md", size: 100 },
            { type: "blob", path: "node_modules/pkg/index.js", size: 10 }
          ]
        }), { status: 200 });
      }
      if (url.pathname.endsWith("/admin/v1/knowledge")) {
        if (!url.searchParams.has("cursor")) {
          return new Response(JSON.stringify({
            sources: [{ source_path: repository + "/docs/a.md", source_revision: revision, title: "A" }],
            hasMore: true,
            nextCursor: cursor
          }), { status: 200 });
        }
        assert.equal(url.searchParams.get("cursor"), cursor);
        return new Response(JSON.stringify({
          sources: [{ source_path: repository + "/docs/b.md", source_revision: oldRevision, title: "B old" }],
          hasMore: false,
          nextCursor: null
        }), { status: 200 });
      }
      throw new Error("unexpected_fetch_url " + url.href);
    };
    const report = await reconcileRepository({
      repository,
      ref: "main",
      githubToken: "read-only-test-token",
      adminApiUrl: "https://admin.example.com/admin",
      ownerToken: "short-lived-owner-token",
      allowedRepositories: [repository]
    });
    assert.equal(report.currentPathCount, 2);
    assert.deepEqual(report.repositorySnapshot, {
      commitSha: revision,
      treeSha: "ffffffffffffffffffffffffffffffffffffffff",
      truncated: false
    });
    assert.equal(report.staleRevisions.length, 1);
    assert.equal(report.notYetIndexed.includes("docs/b.md"), true);
    assert.equal(report.chunkCompletenessVerified, false);
    assert.equal(calls.filter(url => url.pathname.endsWith("/admin/v1/knowledge")).length, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("repository indexing can continue in ordered batches without skipping files", () => {
  const entries = ["z.md", "a.md", "d.md", "b.md", "c.md"].map(path => ({ path }));
  const first = selectIndexBatch(entries, "", 2);
  assert.deepEqual(first.selected.map(item => item.path), ["a.md", "b.md"]);
  assert.equal(first.remaining, 3);
  assert.equal(first.nextStartAfter, "b.md");
  const second = selectIndexBatch(entries, first.nextStartAfter, 2);
  assert.deepEqual(second.selected.map(item => item.path), ["c.md", "d.md"]);
  assert.equal(second.remaining, 1);
  const last = selectIndexBatch(entries, second.nextStartAfter, 2);
  assert.deepEqual(last.selected.map(item => item.path), ["z.md"]);
  assert.equal(last.remaining, 0);
  assert.equal(last.nextStartAfter, null);
  assert.throws(() => selectIndexBatch(entries, "../unsafe", 2), /invalid_index_batch/);
});

test("repository indexing uses one consistent lexical order across mixed-case resume cursors", () => {
  const entries = ["docs/z.md", "Docs/A.md", "admin/z.md", "Admin/A.md", "docs/A.md"]
    .map(path => ({ path }));
  const seen = [];
  let cursor = "";
  while (true) {
    const batch = selectIndexBatch(entries, cursor, 2);
    seen.push(...batch.selected.map(item => item.path));
    if (!batch.nextStartAfter) break;
    cursor = batch.nextStartAfter;
  }
  assert.deepEqual(seen, [
    "Admin/A.md", "Docs/A.md", "admin/z.md", "docs/A.md", "docs/z.md"
  ]);
  assert.equal(new Set(seen).size, entries.length);
});

test("repository indexing requires an explicit exact allowlist", () => {
  assert.deepEqual(normalizeAllowedRepositories("owner/barq; owner/admin;owner/barq"), [
    "owner/barq", "owner/admin"
  ]);
  assert.throws(() => normalizeAllowedRepositories(""), /allowlist_required/);
  assert.throws(() => normalizeAllowedRepositories("owner/barq;../private"), /invalid_repository_allowlist/);
});

test("repository ingestion rejects repositories outside the approved scope", async () => {
  await assert.rejects(ingestRepository({
    repository: "other/private-project",
    githubToken: "read-only-test-token",
    adminApiUrl: "https://admin-preview.example.workers.dev",
    ownerToken: "short-lived-test-token",
    allowedRepositories: ["alhmdanybdhmhmwd-cmd/siraj-api-2026"]
  }), /repository_not_owner_approved/);
});

test("knowledge indexing counts oversized files as skipped and resumes without losing coverage", () => {
  const entries = [
    { type: "blob", path: "a.md", size: 100 },
    { type: "blob", path: "b.md", size: 130000 },
    { type: "blob", path: "c.md", size: 100 },
    { type: "blob", path: "d.md", size: 150000 },
    { type: "blob", path: "node_modules/pkg/index.js", size: 20 }
  ];
  const first = selectIndexBatchWithSkips(entries, "", 1, 120000);
  assert.deepEqual(first.selected.map(item => item.path), ["a.md"]);
  assert.equal(first.eligibleFiles, 4);
  assert.equal(first.eligibleFilesAfterCursor, 4);
  assert.equal(first.processedFiles, 1);
  assert.equal(first.skippedOversizeFiles, 0);
  assert.equal(first.remaining, 1);
  assert.equal(first.skippedByReason.sensitive_path, undefined);

  const second = selectIndexBatchWithSkips(entries, first.nextStartAfter, 1, 120000);
  assert.deepEqual(second.selected.map(item => item.path), ["c.md"]);
  assert.equal(second.processedFiles, 3);
  assert.equal(second.skippedOversizeFiles, 2);
  assert.equal(second.remaining, 0);
  assert.equal(second.eligibleFilesAfterCursor, 3);
  assert.equal(second.skippedByReason.oversized_file, 2);
  assert.equal(second.skippedByReason.sensitive_path, 1);
});


test("owner knowledge seed preserves product boundaries and flags time-sensitive decisions", () => {
  const seed = readFileSync(new URL("./knowledge/BARQ_OWNER_CONTEXT.md", import.meta.url), "utf8");
  assert.match(seed, /\*\*برق — BARQ\*\* is the main global messaging application/);
  assert.match(seed, /\*\*SPARK — سبارك\*\* is only the stories\/status feature/);
  assert.match(seed, /\*\*BARQ Admin\*\* is a separate management application/);
  assert.match(seed, /\*\*BARQ Brain\*\* is the AI assistant inside BARQ Admin/);
  assert.match(seed, /needs_owner_confirmation/);
  assert.match(seed, /No direct contradiction was found among the stable product-identity decisions/);
  assert.match(seed, /Feature requirements .* are not proof that the corresponding code is complete/);
  assert.match(seed, /The 12-stage BARQ roadmap supersedes the older 8-stage plan/);
  assert.match(seed, /Current Admin roadmap status reconciliation/);
  assert.match(seed, /The owner has explicitly authorized stage 5/);
  assert.match(seed, /BARQ Guardian is an approved product requirement/);
  assert.match(seed, /It is not yet an operational service/);
});


test("repository ingestion rejects branch-based resume to prevent mixed-revision batches", async () => {
  await assert.rejects(ingestRepository({
    repository: "alhmdanybdhmhmwd-cmd/siraj-api-2026",
    ref: "main",
    startAfter: "admin/worker.js",
    githubToken: "read-only-test-token",
    adminApiUrl: "https://admin-preview.example.workers.dev",
    ownerToken: "short-lived-test-token",
    allowedRepositories: ["alhmdanybdhmhmwd-cmd/siraj-api-2026"]
  }), /resume_requires_immutable_commit_sha/);
});

test("secret-content screening catches common provider tokens and private-key formats", () => {
  const samples = [
    ["github_pat_", "abcdefghijklmnopqrstuvwxyz1234567890"].join(""),
    ["AKIA", "1234567890ABCDEF"].join(""),
    ["xox", "b-", "123456789012-", "abcdefghijklmnop"].join(""),
    ["sk_live_", "1234567890abcdefghijkl"].join(""),
    ["-----BEGIN DSA PRIVATE KEY-----"],
    ["client_secret: ", "abcdefghijklmnopqrstuvwxyz123456"].join(""),
    ["refresh_token: ", "abcdefghijklmnopqrstuvwxyz123456"].join(""),
    ["aws_secret_access_key=", "abcdefghijklmnopqrstuvwxyz123456"].join(""),
    ["Bearer ", "abcdefghijklmnopqrstuvwxyz123456"].join("")
  ];
  for (const sample of samples) assert.equal(containsLikelySecret(sample), true, sample);
  assert.equal(containsLikelySecret("BARQ product requirements and architecture overview"), false);
});


test("index coverage reports why repository files were excluded", () => {
  const report = selectIndexBatchWithSkips([
    { type: "blob", path: "docs/guide.md", size: 100 },
    { type: "blob", path: "secrets/private.md", size: 80 },
    { type: "blob", path: "README.rst", size: 60 },
    { type: "blob", path: "android/app/large.md", size: 140000 },
    { type: "blob", path: "docs/no-size.md" },
    { type: "tree", path: "docs", size: 0 }
  ], "", 10, 120000);
  assert.deepEqual(report.skippedByReason, {
    sensitive_path: 1,
    unsupported_extension: 1,
    invalid_size: 1,
    oversized_file: 1
  });
  assert.equal(report.eligibleFiles, 2);
  assert.equal(report.selected.length, 1);
});


test("repository and knowledge API fetches retry transient failures but not permanent client errors", async () => {
  const originalFetch = globalThis.fetch;
  try {
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return calls === 1
        ? new Response("temporary", { status: 503 })
        : new Response("ok", { status: 200 });
    };
    const recovered = await fetchWithRetry("https://example.test", {}, {
      attempts: 3,
      retryDelayMs: 0
    });
    assert.equal(recovered.status, 200);
    assert.equal(calls, 2);

    calls = 0;
    globalThis.fetch = async () => {
      calls++;
      throw new Error("temporary_network_failure");
    };
    await assert.rejects(fetchWithRetry("https://example.test", {}, {
      attempts: 2,
      retryDelayMs: 0
    }), /temporary_network_failure/);
    assert.equal(calls, 2);

    calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return new Response("invalid", { status: 400 });
    };
    const rejected = await fetchWithRetry("https://example.test", {}, {
      attempts: 3,
      retryDelayMs: 0
    });
    assert.equal(rejected.status, 400);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("knowledge chunk identities are stable across retries and pinned to one source revision", () => {
  const source = "x".repeat(250);
  const revision = "a".repeat(40);
  const first = createKnowledgeChunkRecords("owner/repo", "docs/guide.md", revision, source, 100);
  const retry = createKnowledgeChunkRecords("owner/repo", "docs/guide.md", revision, source, 100);
  assert.deepEqual(retry, first);
  assert.deepEqual(first.map(record => record.sourcePath), [
    "owner/repo/docs/guide.md#chunk-1",
    "owner/repo/docs/guide.md#chunk-2",
    "owner/repo/docs/guide.md#chunk-3"
  ]);
  assert.ok(first.every(record => record.sourceRevision === revision));
  assert.equal(first.map(record => record.content).join(""), source);
  assert.throws(() => createKnowledgeChunkRecords(
    "owner/repo", "docs/guide.md", "moving-branch", source, 100
  ), /invalid_knowledge_chunk_identity/);
});


test("knowledge reconciliation rejects an unverified or mismatched repository snapshot", () => {
  const revision = "a".repeat(40);
  assert.throws(() => planKnowledgeReconciliation(
    "owner/repo", revision, [], [], { commitSha: revision, treeSha: "invalid", commitTreeSha: "invalid", truncated: false }
  ), /invalid_knowledge_reconciliation_input/);
  assert.throws(() => planKnowledgeReconciliation(
    "owner/repo", revision, [], [], { commitSha: "b".repeat(40), treeSha: "c".repeat(40), commitTreeSha: "c".repeat(40), truncated: false }
  ), /invalid_knowledge_reconciliation_input/);
  assert.throws(() => planKnowledgeReconciliation(
    "owner/repo", revision, [], [], { commitSha: revision, treeSha: "c".repeat(40), commitTreeSha: "c".repeat(40), truncated: true }
  ), /invalid_knowledge_reconciliation_input/);
});

test("knowledge snapshot requires commit tree SHA to match the fetched tree SHA", () => {
  const revision = "9".repeat(40);
  assert.throws(() => planKnowledgeReconciliation(
    "owner/repo",
    revision,
    [],
    [],
    { commitSha: revision, treeSha: "a".repeat(40), commitTreeSha: "b".repeat(40), truncated: false }
  ), /invalid_knowledge_reconciliation_input/);
  assert.throws(() => planKnowledgeReconciliation(
    "owner/repo",
    revision,
    [],
    [],
    { commitSha: revision, treeSha: "a".repeat(40), truncated: false }
  ), /invalid_knowledge_reconciliation_input/);
});

test("knowledge reconciliation detects stale, deleted and not-yet-indexed sources without cross-repo changes", () => {
  const revision = "b".repeat(40);
  const oldRevision = "a".repeat(40);
  const report = planKnowledgeReconciliation(
    "owner/repo",
    revision,
    ["docs/current.md", "docs/new.md"],
    [
      { sourcePath: "owner/repo/docs/current.md#chunk-1", sourceRevision: revision, title: "docs/current.md [part 1 of 2]" },
      { sourcePath: "owner/repo/docs/current.md#chunk-2", sourceRevision: revision, title: "docs/current.md [part 2 of 2]" },
      { sourcePath: "owner/repo/docs/old.md", sourceRevision: oldRevision },
      { sourcePath: "owner/repo/docs/current.md#chunk-2", sourceRevision: oldRevision },
      { sourcePath: "other/repo/docs/private.md", sourceRevision: oldRevision }
    ]
  );
  assert.deepEqual(report.staleRevisions.map(item => item.sourcePath), [
    "owner/repo/docs/current.md#chunk-2"
  ]);
  assert.deepEqual(report.missingFromRepository.map(item => item.relativePath), ["docs/old.md"]);
  assert.deepEqual(report.notYetIndexed, ["docs/new.md"]);
  assert.equal(report.currentPathCount, 2);
  assert.equal(report.coverageGranularity, "partial_chunk_coverage");
  assert.equal(report.chunkCompletenessVerified, false);
  assert.deepEqual(report.incompleteChunks, []);
  assert.deepEqual(report.unknownChunkMetadata, []);
  assert.equal(report.destructiveChangesApplied, false);
  assert.throws(() => planKnowledgeReconciliation(
    "owner/repo", "branch-name", [], []
  ), /invalid_knowledge_reconciliation_input/);
});


test("knowledge reconciliation flags a possible rename without silently resolving or deleting either path", () => {
  const revision = "c".repeat(40);
  const oldRevision = "b".repeat(40);
  const report = planKnowledgeReconciliation(
    "owner/repo",
    revision,
    ["docs/archive/guide.md"],
    [{ sourcePath: "owner/repo/docs/guide.md", sourceRevision: oldRevision, title: "Guide" }]
  );
  assert.deepEqual(report.missingFromRepository.map(item => item.relativePath), ["docs/guide.md"]);
  assert.deepEqual(report.notYetIndexed, ["docs/archive/guide.md"]);
  assert.deepEqual(report.possibleRenames, [{
    previousPath: "docs/guide.md",
    possibleCurrentPath: "docs/archive/guide.md",
    reason: "unique_basename_match_requires_owner_review",
    confirmed: false
  }]);
  assert.equal(report.requiresOwnerReview, true);
  assert.equal(report.chunkCompletenessVerified, false);
  assert.equal(report.destructiveChangesApplied, false);
});


test("knowledge reconciliation confirms only immutable Git rename evidence and keeps the new path unindexed", () => {
  const revision = "c".repeat(40);
  const oldRevision = "b".repeat(40);
  const report = planKnowledgeReconciliation(
    "owner/repo",
    revision,
    ["docs/archive/guide.md"],
    [{ sourcePath: "owner/repo/docs/guide.md", sourceRevision: oldRevision, title: "Guide" }],
    {
      commitSha: revision,
      treeSha: "d".repeat(40),
      commitTreeSha: "d".repeat(40),
      truncated: false,
      renames: [{
        previousPath: "docs/guide.md",
        currentPath: "docs/archive/guide.md",
        previousRevision: oldRevision,
        currentRevision: revision,
        comparisonStatus: "ahead",
        mergeBaseSha: oldRevision,
        comparisonComplete: true
      }]
    }
  );
  assert.deepEqual(report.confirmedRenames, [{
    previousPath: "docs/guide.md",
    currentPath: "docs/archive/guide.md",
    previousRevision: oldRevision,
    currentRevision: revision,
    evidence: "github_compare_renamed",
    confirmed: true
  }]);
  assert.deepEqual(report.possibleRenames, []);
  assert.deepEqual(report.missingFromRepository.map(item => item.relativePath), ["docs/guide.md"]);
  assert.deepEqual(report.notYetIndexed, ["docs/archive/guide.md"]);
  assert.equal(report.chunkCompletenessVerified, false);
  assert.equal(report.destructiveChangesApplied, false);
});

test("knowledge reconciliation rejects rename evidence without an exact merge-base proof", () => {
  const revision = "d".repeat(40);
  const oldRevision = "c".repeat(40);
  assert.throws(() => planKnowledgeReconciliation(
    "owner/repo",
    revision,
    ["docs/new.md"],
    [{ sourcePath: "owner/repo/docs/old.md", sourceRevision: oldRevision }],
    {
      commitSha: revision,
      treeSha: "e".repeat(40),
      commitTreeSha: "e".repeat(40),
      truncated: false,
      renames: [{
        previousPath: "docs/old.md",
        currentPath: "docs/new.md",
        previousRevision: oldRevision,
        currentRevision: revision,
        comparisonStatus: "ahead",
        mergeBaseSha: "f".repeat(40),
        comparisonComplete: true
      }]
    }
  ), /invalid_knowledge_rename_evidence/);
});

test("repository reconciliation confirms GitHub-reported renames but does not mark renamed content indexed", async () => {
  const originalFetch = globalThis.fetch;
  const revision = "e".repeat(40);
  const oldRevision = "d".repeat(40);
  const treeSha = "f".repeat(40);
  const repository = "owner/barq";
  const calls = [];
  try {
    globalThis.fetch = async input => {
      const url = new URL(String(input));
      calls.push(url);
      if (url.pathname.endsWith("/commits/main")) {
        return new Response(JSON.stringify({
          sha: revision,
          commit: { tree: { sha: treeSha } }
        }), { status: 200 });
      }
      if (url.pathname.endsWith("/git/trees/" + revision)) {
        return new Response(JSON.stringify({
          sha: treeSha,
          truncated: false,
          tree: [{ type: "blob", path: "docs/archive/guide.md", size: 100 }]
        }), { status: 200 });
      }
      if (url.pathname.endsWith("/admin/v1/knowledge")) {
        return new Response(JSON.stringify({
          sources: [{
            source_path: repository + "/docs/guide.md",
            source_revision: oldRevision,
            title: "Guide"
          }],
          hasMore: false,
          nextCursor: null
        }), { status: 200 });
      }
      if (url.pathname.endsWith("/compare/" + oldRevision + "..." + revision)) {
        return new Response(JSON.stringify({
          status: "ahead",
          merge_base_commit: { sha: oldRevision },
          head_commit: { sha: revision },
          too_large: false,
          files: [{
            status: "renamed",
            previous_filename: "docs/guide.md",
            filename: "docs/archive/guide.md"
          }]
        }), { status: 200 });
      }
      throw new Error("unexpected_fetch_url " + url.href);
    };
    const report = await reconcileRepository({
      repository,
      ref: "main",
      githubToken: "read-only-test-token",
      adminApiUrl: "https://admin.example.com/admin",
      ownerToken: "short-lived-owner-token",
      allowedRepositories: [repository]
    });
    assert.equal(report.confirmedRenames.length, 1);
    assert.equal(report.confirmedRenames[0].evidence, "github_compare_renamed");
    assert.deepEqual(report.notYetIndexed, ["docs/archive/guide.md"]);
    assert.equal(report.chunkCompletenessVerified, false);
    assert.equal(report.destructiveChangesApplied, false);
    assert.equal(calls.some(url => url.pathname.includes("/compare/")), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("knowledge reconciliation refuses to mark a partially indexed chunked file complete", () => {
  const revision = "d".repeat(40);
  const report = planKnowledgeReconciliation(
    "owner/repo",
    revision,
    ["docs/large.md"],
    [
      { sourcePath: "owner/repo/docs/large.md#chunk-1", sourceRevision: revision, title: "docs/large.md [part 1 of 3]" },
      { sourcePath: "owner/repo/docs/large.md#chunk-3", sourceRevision: revision, title: "docs/large.md [part 3 of 3]" }
    ]
  );
  assert.deepEqual(report.notYetIndexed, ["docs/large.md"]);
  assert.deepEqual(report.incompleteChunks, [{
    relativePath: "docs/large.md",
    reason: "missing_chunk_records",
    expectedChunks: 3,
    indexedChunks: 2,
    duplicateChunkIndexes: [],
    missingChunkIndexes: [2]
  }]);
  assert.equal(report.chunkCompletenessVerified, false);
});

test("duplicate or out-of-range knowledge chunks cannot satisfy complete coverage", () => {
  const revision = "e".repeat(40);
  const duplicate = planKnowledgeReconciliation(
    "owner/repo",
    revision,
    ["docs/duplicate.md"],
    [
      { sourcePath: "owner/repo/docs/duplicate.md#chunk-1", sourceRevision: revision, title: "docs/duplicate.md [part 1 of 2]" },
      { sourcePath: "owner/repo/docs/duplicate.md#chunk-1", sourceRevision: revision, title: "docs/duplicate.md [part 1 of 2]" }
    ]
  );
  assert.deepEqual(duplicate.notYetIndexed, ["docs/duplicate.md"]);
  assert.equal(duplicate.chunkCompletenessVerified, false);
  assert.deepEqual(duplicate.incompleteChunks, [{
    relativePath: "docs/duplicate.md",
    reason: "duplicate_chunk_records",
    expectedChunks: 2,
    indexedChunks: 1,
    duplicateChunkIndexes: [1],
    missingChunkIndexes: [2]
  }]);

  const invalidIndex = planKnowledgeReconciliation(
    "owner/repo",
    revision,
    ["docs/invalid.md"],
    [{ sourcePath: "owner/repo/docs/invalid.md#chunk-3", sourceRevision: revision, title: "docs/invalid.md [part 3 of 2]" }]
  );
  assert.deepEqual(invalidIndex.unknownChunkMetadata, ["docs/invalid.md"]);
  assert.equal(invalidIndex.chunkCompletenessVerified, false);
});

test("legacy chunk records without an expected chunk count remain explicitly unverified", () => {
  const revision = "e".repeat(40);
  const report = planKnowledgeReconciliation(
    "owner/repo",
    revision,
    ["docs/legacy.md"],
    [{ sourcePath: "owner/repo/docs/legacy.md#chunk-1", sourceRevision: revision, title: "docs/legacy.md (part 1)" }]
  );
  assert.deepEqual(report.unknownChunkMetadata, ["docs/legacy.md"]);
  assert.equal(report.chunkCompletenessVerified, false);
});


test("knowledge freshness stays unknown without an exact repository tree snapshot", () => {
  const revision = "1".repeat(40);
  const report = planKnowledgeReconciliation(
    "owner/repo",
    revision,
    ["docs/guide.md"],
    [{ sourcePath: "owner/repo/docs/guide.md", sourceRevision: revision, title: "docs/guide.md" }]
  );
  assert.equal(report.chunkCompletenessVerified, true);
  assert.equal(report.freshness, "unknown");
  assert.equal(report.authoritativeFreshnessVerified, false);
});

test("knowledge freshness is verified only against a complete exact commit and tree snapshot", () => {
  const revision = "2".repeat(40);
  const report = planKnowledgeReconciliation(
    "owner/repo",
    revision,
    ["docs/guide.md"],
    [{ sourcePath: "owner/repo/docs/guide.md", sourceRevision: revision, title: "docs/guide.md" }],
    { commitSha: revision, treeSha: "3".repeat(40), commitTreeSha: "3".repeat(40), truncated: false }
  );
  assert.equal(report.chunkCompletenessVerified, true);
  assert.equal(report.freshness, "fresh");
  assert.equal(report.authoritativeFreshnessVerified, true);
});

test("missing and unknown source revisions remain stale and never count toward freshness", () => {
  const revision = "7".repeat(40);
  const report = planKnowledgeReconciliation(
    "owner/repo",
    revision,
    ["docs/unknown.md"],
    [
      { sourcePath: "owner/repo/docs/unknown.md", title: "missing revision" },
      { sourcePath: "owner/repo/docs/unknown.md#chunk-1", sourceRevision: "unknown", title: "docs/unknown.md [part 1 of 1]" }
    ],
    { commitSha: revision, treeSha: "8".repeat(40), commitTreeSha: "8".repeat(40), truncated: false }
  );
  assert.deepEqual(report.staleRevisions.map(item => item.sourceRevision), [null, "unknown"]);
  assert.deepEqual(report.notYetIndexed, ["docs/unknown.md"]);
  assert.equal(report.freshness, "incomplete");
  assert.equal(report.authoritativeFreshnessVerified, false);
});

test("mixed-revision chunks cannot claim authoritative freshness", () => {
  const revision = "4".repeat(40);
  const previousRevision = "5".repeat(40);
  const report = planKnowledgeReconciliation(
    "owner/repo",
    revision,
    ["docs/mixed.md"],
    [
      { sourcePath: "owner/repo/docs/mixed.md#chunk-1", sourceRevision: revision, title: "docs/mixed.md [part 1 of 3]" },
      { sourcePath: "owner/repo/docs/mixed.md#chunk-2", sourceRevision: previousRevision, title: "docs/mixed.md [part 2 of 3]" },
      { sourcePath: "owner/repo/docs/mixed.md#chunk-3", sourceRevision: revision, title: "docs/mixed.md [part 3 of 3]" }
    ],
    { commitSha: revision, treeSha: "6".repeat(40), commitTreeSha: "6".repeat(40), truncated: false }
  );
  assert.deepEqual(report.staleRevisions.map(item => item.sourcePath), [
    "owner/repo/docs/mixed.md#chunk-2"
  ]);
  assert.deepEqual(report.notYetIndexed, ["docs/mixed.md"]);
  assert.equal(report.freshness, "incomplete");
  assert.equal(report.authoritativeFreshnessVerified, false);
});

test("knowledge reconciliation verifies coverage only when every current file has all chunks", () => {
  const revision = "f".repeat(40);
  const report = planKnowledgeReconciliation(
    "owner/repo",
    revision,
    ["docs/short.md", "docs/long.md"],
    [
      { sourcePath: "owner/repo/docs/short.md", sourceRevision: revision, title: "docs/short.md" },
      { sourcePath: "owner/repo/docs/long.md#chunk-1", sourceRevision: revision, title: "docs/long.md [part 1 of 2]" },
      { sourcePath: "owner/repo/docs/long.md#chunk-2", sourceRevision: revision, title: "docs/long.md [part 2 of 2]" }
    ]
  );
  assert.deepEqual(report.notYetIndexed, []);
  assert.deepEqual(report.incompleteChunks, []);
  assert.equal(report.coverageGranularity, "chunk_verified");
  assert.equal(report.chunkCompletenessVerified, true);
});


test("repository reconciliation reports oversized existing files as skipped, not deleted", async () => {
  const originalFetch = globalThis.fetch;
  const revision = "a".repeat(40);
  const oldRevision = "b".repeat(40);
  try {
    globalThis.fetch = async input => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/commits/main")) {
        return new Response(JSON.stringify({
          sha: revision,
          commit: { tree: { sha: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" } }
        }), { status: 200 });
      }
      if (url.pathname.endsWith("/git/trees/" + revision)) {
        return new Response(JSON.stringify({
          sha: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
          truncated: false,
          tree: [
            { type: "blob", path: "docs/large.md", size: 130000 },
            { type: "blob", path: "README.rst", size: 500 },
            { type: "blob", path: "secrets/private.md", size: 80 },
            { type: "blob", path: "docs/no-size.md" }
          ]
        }), { status: 200 });
      }
      if (url.pathname.endsWith("/admin/v1/knowledge")) {
        return new Response(JSON.stringify({
          sources: [{
            source_path: "owner/barq/docs/large.md",
            source_revision: oldRevision,
            title: "Large guide"
          }],
          hasMore: false,
          nextCursor: null
        }), { status: 200 });
      }
      throw new Error("unexpected_fetch_url " + url.href);
    };

    const report = await reconcileRepository({
      repository: "owner/barq",
      ref: "main",
      githubToken: "read-only-test-token",
      adminApiUrl: "https://admin.example.com/admin",
      ownerToken: "short-lived-owner-token",
      allowedRepositories: ["owner/barq"]
    });

    assert.deepEqual(report.missingFromRepository, []);
    assert.deepEqual(report.skippedCurrentFiles, [
      { relativePath: "docs/large.md", reason: "oversized_file", size: 130000 },
      { relativePath: "README.rst", reason: "unsupported_extension", size: 500 },
      { relativePath: "secrets/private.md", reason: "sensitive_path", size: 80 },
      { relativePath: "docs/no-size.md", reason: "invalid_size" }
    ]);
    assert.deepEqual(report.notYetIndexed, ["docs/large.md"]);
    assert.equal(report.chunkCompletenessVerified, false);
    assert.equal(report.destructiveChangesApplied, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("shared BARQ portfolio ledger is eligible for immutable repository knowledge ingestion", () => {
  const path = "admin/knowledge/BARQ_PROJECT_PORTFOLIO.md";
  const revision = "f".repeat(40);
  assert.equal(shouldIndexPath(path), true);
  const records = createKnowledgeChunkRecords(
    "alhmdanybdhmhmwd-cmd/siraj-api-2026",
    path,
    revision,
    "# BARQ Project Portfolio\\nBARQ and BARQ Admin remain separate project scopes."
  );
  assert.equal(records.length, 1);
  assert.equal(records[0].sourcePath,
    "alhmdanybdhmhmwd-cmd/siraj-api-2026/" + path);
  assert.equal(records[0].sourceRevision, revision);
});
