import test from "node:test";
import assert from "node:assert/strict";
import {
  generateGuardianRepairProposal,
  validateGuardianRepairProposal
} from "./guardian_repair_engine.js";

const SOURCE_SHA = "a".repeat(40);
const validProposal = {
  sourceCommit: SOURCE_SHA,
  slug: "fix-guardian-check",
  files: [{ path: "admin/guardian_ci.js", content: "export const repaired = true;\n" }]
};

function sourceFetch() {
  const seen = [];
  return {
    seen,
    async fetch(url) {
      seen.push(String(url));
      if (String(url).includes("/branches/")) {
        return new Response(JSON.stringify({
          commit: { sha: SOURCE_SHA, commit: { tree: { sha: "b".repeat(40) } } }
        }), { status: 200 });
      }
      return new Response("export const currentSource = true;\n", { status: 200 });
    }
  };
}

test("Guardian accepts only bounded allowlisted Gemini repair proposals", () => {
  assert.equal(validateGuardianRepairProposal(validProposal, "BARQ Admin").ok, true);
  assert.equal(validateGuardianRepairProposal({
    ...validProposal,
    files: [{ path: "admin/migrations/0007_schema.sql", content: "protected" }]
  }, "BARQ Admin").reasonCode, "guardian_repair_path_or_content_not_allowed");
});

test("Guardian rejects a proposal or source path belonging to the other project", () => {
  assert.equal(validateGuardianRepairProposal(validProposal, "BARQ").reasonCode,
    "guardian_repair_path_or_content_not_allowed");
  assert.equal(validateGuardianRepairProposal({
    ...validProposal, projectKey: "BARQ"
  }, "BARQ Admin").reasonCode, "guardian_repair_invalid_proposal");
});

test("Guardian rejects secret-bearing, malformed, empty, and oversized repair proposals", () => {
  assert.equal(validateGuardianRepairProposal({
    sourceCommit: SOURCE_SHA,
    slug: "fix-secret",
    files: [{ path: "admin/guardian_ci.js", content: "const token = 'ghp_123456789012345678901234567890';" }]
  }, "BARQ Admin").reasonCode, "guardian_repair_sensitive_content_blocked");
  assert.equal(validateGuardianRepairProposal({ slug: "blocked", files: [] }, "BARQ Admin").ok, false);
  assert.equal(validateGuardianRepairProposal({
    slug: "fix-large",
    files: [{ path: "admin/guardian_ci.js", content: "x".repeat(64 * 1024 + 1) }]
  }, "BARQ Admin").ok, false);
});

test("Guardian asks Gemini using trusted current source files and validates its patch", async () => {
  let received;
  const source = sourceFetch();
  const result = await generateGuardianRepairProposal({
    provider: {
      async run(model, options) {
        received = { model, options };
        return { response: JSON.stringify(validProposal) };
      }
    },
    model: "gemini-3.8-flash",
    diagnosis: { projectKey: "BARQ Admin", causeCode: "guardian_test", summary: "Failure in admin/guardian_ci.js." },
    fetchImpl: source.fetch
  });
  assert.equal(result.ok, true);
  assert.equal(result.proposal.slug, validProposal.slug);
  assert.equal(result.proposal.projectKey, "BARQ Admin");
  assert.equal(result.proposal.sourceCommit, SOURCE_SHA);
  assert.equal(received.model, "gemini-3.8-flash");
  assert.equal(received.options.provider, "gemini");
  assert.equal(received.options.max_tokens, 5000);
  assert.match(received.options.messages[1].content, /currentSourceFiles/);
  assert.equal(source.seen.length, 2);
  assert.match(source.seen[1], /raw\.githubusercontent\.com\/alhmdanybdhmhmwd-cmd\/siraj-api-2026\/a{40}\/admin\/guardian_ci\.js$/);
});

test("Guardian refuses incomplete GitHub trees before asking Gemini to select files", async () => {
  let called = false;
  const result = await generateGuardianRepairProposal({
    provider: { async run() { called = true; return { response: JSON.stringify({ paths: ["admin/mobile/lib/main.dart"] }) }; } },
    model: "gemini-3.8-flash",
    diagnosis: {
      projectKey: "BARQ Admin", causeCode: "tree_test",
      summary: "Find the source for an owner dashboard rendering issue."
    },
    fetchImpl: async url => {
      if (String(url).includes("/branches/")) {
        return new Response(JSON.stringify({
          commit: { sha: "a".repeat(40), commit: { tree: { sha: "b".repeat(40) } } }
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ truncated: true, tree: [] }), { status: 200 });
    }
  });
  assert.equal(result.reasonCode, "guardian_repair_repository_tree_incomplete");
  assert.equal(called, false);
});

test("Guardian refuses to load another project's source even when its path is mentioned", async () => {
  let called = false;
  const result = await generateGuardianRepairProposal({
    provider: { async run() { called = true; return { response: JSON.stringify(validProposal) }; } },
    model: "gemini-3.8-flash",
    diagnosis: {
      projectKey: "BARQ Admin", causeCode: "scope_test",
      summary: "Cross-project reference src/src/index.js"
    },
    fetchImpl: sourceFetch().fetch
  });
  assert.equal(result.reasonCode, "guardian_repair_target_file_missing_or_disallowed");
  assert.equal(called, false);
});

test("Guardian discovers source files from the selected project's trusted repository tree", async () => {
  const calls = [];
  const fetchImpl = async url => {
    const target = String(url);
    calls.push(target);
    if (target.includes("/branches/")) {
      return new Response(JSON.stringify({
        commit: { sha: "a".repeat(40), commit: { tree: { sha: "b".repeat(40) } } }
      }), { status: 200 });
    }
    if (target.includes("/git/trees/")) {
      return new Response(JSON.stringify({
        truncated: false,
        tree: [
          { type: "blob", path: "admin/mobile/lib/main.dart" },
          { type: "blob", path: "admin/worker.js" },
          { type: "blob", path: "android/lib/main.dart" },
          { type: "blob", path: "admin/migrations/0001_schema.js" }
        ]
      }), { status: 200 });
    }
    if (target.includes("/admin/mobile/lib/main.dart")) {
      return new Response("class AdminHome {}\n", { status: 200 });
    }
    throw new Error("unexpected source request");
  };
  let callsToModel = 0;
  const result = await generateGuardianRepairProposal({
    provider: {
      async run(model, options) {
        callsToModel++;
        if (callsToModel === 1) {
          const prompt = options.messages[1].content;
          assert.match(prompt, /admin\/mobile\/lib\/main\.dart/);
          assert.doesNotMatch(prompt, /android\/lib\/main\.dart/);
          return { response: JSON.stringify({ paths: ["admin/mobile/lib/main.dart"] }) };
        }
        return { response: JSON.stringify({
          slug: "fix-admin-home",
          files: [{ path: "admin/mobile/lib/main.dart", content: "class AdminHome { bool ready = true; }" }]
        }) };
      }
    },
    model: "gemini-3.8-flash",
    diagnosis: {
      projectKey: "BARQ Admin", causeCode: "admin_ui_crash",
      summary: "Repair the owner dashboard startup crash and preserve its existing navigation."
    },
    fetchImpl
  });
  assert.equal(result.ok, true);
  assert.equal(result.proposal.projectKey, "BARQ Admin");
  assert.deepEqual(result.proposal.files.map(file => file.path), ["admin/mobile/lib/main.dart"]);
  assert.equal(callsToModel, 2);
  assert.equal(calls.filter(url => url.includes("/git/trees/")).length, 1);
  assert.ok(calls.some(url => url.includes("/" + "a".repeat(40) + "/admin/mobile/lib/main.dart")));
});

test("Guardian refuses truncated source trees and cross-project file selections", async () => {
  const fetchImpl = async url => {
    if (String(url).includes("/branches/")) {
      return new Response(JSON.stringify({
        commit: { sha: "a".repeat(40), commit: { tree: { sha: "b".repeat(40) } } }
      }), { status: 200 });
    }
    if (String(url).includes("/git/trees/")) {
      return new Response(JSON.stringify({
        truncated: false, tree: [{ type: "blob", path: "admin/mobile/lib/main.dart" }]
      }), { status: 200 });
    }
    return new Response("class AdminHome {}", { status: 200 });
  };
  const crossProject = await generateGuardianRepairProposal({
    provider: { async run() { return { response: JSON.stringify({ paths: ["android/lib/main.dart"] }) }; } },
    model: "gemini-3.8-flash",
    diagnosis: {
      projectKey: "BARQ Admin", causeCode: "scope_test",
      summary: "Please identify the correct file for a dashboard crash."
    },
    fetchImpl
  });
  assert.equal(crossProject.reasonCode, "guardian_repair_path_selection_out_of_scope");
});

test("Guardian rejects proposals that cannot fit the authenticated execution request", async () => {
  const oversized = {
    slug: "fix-guardian-check",
    files: [{ path: "admin/guardian_ci.js", content: "x".repeat(31 * 1024) }]
  };
  const result = await generateGuardianRepairProposal({
    provider: { async run() { return { response: JSON.stringify(oversized) }; } },
    model: "gemini-3.8-flash",
    diagnosis: { projectKey: "BARQ Admin", causeCode: "guardian_test", summary: "Failure in admin/guardian_ci.js." },
    fetchImpl: sourceFetch().fetch
  });
  assert.equal(result.reasonCode, "guardian_repair_proposal_too_large");
});

test("Guardian refuses to generate patches without a source path or trusted source file", async () => {
  const noPath = await generateGuardianRepairProposal({
    provider: { async run() { throw new Error("must_not_call"); } },
    model: "gemini-3.8-flash",
    diagnosis: { projectKey: "BARQ Admin", causeCode: "guardian_test", summary: "A test failure." },
    fetchImpl: async url => String(url).includes("/branches/")
      ? new Response(JSON.stringify({
          commit: { sha: SOURCE_SHA, commit: { tree: { sha: "b".repeat(40) } } }
        }), { status: 200 })
      : new Response("", { status: 404 })
  });
  assert.equal(noPath.reasonCode, "guardian_repair_repository_tree_unavailable");
  const missingSource = await generateGuardianRepairProposal({
    provider: { async run() { throw new Error("must_not_call"); } },
    model: "gemini-3.8-flash",
    diagnosis: { projectKey: "BARQ Admin", causeCode: "guardian_test", summary: "Failure in admin/guardian_ci.js." },
    fetchImpl: async url => String(url).includes("/branches/")
      ? new Response(JSON.stringify({
          commit: { sha: SOURCE_SHA, commit: { tree: { sha: "b".repeat(40) } } }
        }), { status: 200 })
      : new Response("", { status: 404 })
  });
  assert.equal(missingSource.reasonCode, "guardian_repair_source_file_unavailable");
});

test("Guardian never treats free-form or invalid provider output as a repair", async () => {
  const source = sourceFetch();
  const result = await generateGuardianRepairProposal({
    provider: { async run() { return { response: "I fixed it successfully." }; } },
    model: "gemini-3.8-flash",
    diagnosis: { projectKey: "BARQ Admin", causeCode: "guardian_test", summary: "A test failure in admin/guardian_ci.js." },
    fetchImpl: source.fetch
  });
  assert.equal(result.ok, false);
  assert.equal(result.reasonCode, "guardian_repair_proposal_invalid_json");
});
