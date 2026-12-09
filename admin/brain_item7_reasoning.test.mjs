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


test("item 7 checkpoint query matches the durable schema and is workspace-scoped", async () => {
  const { readFileSync } = await import("node:fs");
  const migration = readFileSync(new URL("./migrations/0001_admin_workspace.sql", import.meta.url), "utf8");
  const worker = readFileSync(new URL("./worker.js", import.meta.url), "utf8");
  const tableStart = migration.indexOf("CREATE TABLE IF NOT EXISTS admin_task_checkpoints");
  const tableEnd = migration.indexOf("\n);", tableStart);
  assert.ok(tableStart >= 0 && tableEnd > tableStart, "checkpoint table migration must exist");
  const table = migration.slice(tableStart, tableEnd);
  for (const column of ["sequence INTEGER", "input_json TEXT", "output_json TEXT", "completed_step TEXT", "next_action TEXT", "created_by TEXT", "created_at TEXT"]) {
    assert.ok(table.includes(column), "checkpoint schema missing " + column);
  }
  const queryStart = worker.indexOf("const previousCheckpoint = await env.ADMIN_DB.prepare(`");
  const queryEnd = worker.indexOf("`).bind(task.id, payload.workspaceId).first();", queryStart);
  assert.ok(queryStart >= 0 && queryEnd > queryStart, "task worker must load its previous checkpoint");
  const query = worker.slice(queryStart, queryEnd);
  for (const field of ["cp.sequence", "cp.completed_step", "cp.next_action", "cp.output_json", "cp.created_at"]) {
    assert.ok(query.includes(field), "resume query missing " + field);
  }
  assert.match(query, /JOIN admin_tasks t ON t\.id = cp\.task_id/);
  assert.match(query, /t\.workspace_id = \?/);
  assert.match(query, /ORDER BY cp\.sequence DESC LIMIT 1/);
});

test("item 7 passes the latest saved checkpoint to the resumed worker prompt", async () => {
  const { processAdminTaskMessage } = await import("./worker.js");
  const task = {
    id: "task-resume-checkpoint",
    title: "Continue the saved task",
    description: "Resume from the last completed step",
    status: "queued",
    lease_owner: null,
    lease_expires_at: null,
    attempt_count: 0,
    checkpoint_version: 1,
    project_key: "BARQ_ADMIN",
    project_phase: "admin-foundation"
  };
  const checkpoint = {
    sequence: 1,
    completed_step: "Repository inspection completed",
    next_action: "Run focused regression tests",
    output_json: JSON.stringify({ answer: "The affected file was inspected; no source edits yet." }),
    created_at: "2026-12-09T02:00:00.000Z"
  };
  const statements = [];
  let checkpointBatchCount = 0;
  let checkpointReadCount = 0;
  const database = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async run() {
              statements.push({ sql, args });
              if (sql.includes("SET status = 'running', lease_owner = ?")) {
                if (task.status !== "queued") return { meta: { changes: 0 } };
                task.status = "running";
                task.lease_owner = args[0];
                task.lease_expires_at = "2099-01-01 00:00:00";
                task.attempt_count += 1;
                return { meta: { changes: 1 } };
              }
              return { meta: { changes: 1 } };
            },
            async first() {
              if (sql.includes("SELECT id, title, description, checkpoint_version, attempt_count, project_key, project_phase")) {
                return { ...task };
              }
              if (sql.includes("SELECT current_project, current_phase FROM admin_workspaces")) {
                return { current_project: "BARQ_ADMIN", current_phase: "admin-foundation" };
              }
              if (sql.includes("SELECT cp.sequence, cp.completed_step, cp.next_action, cp.output_json, cp.created_at")) {
                checkpointReadCount += 1;
                assert.deepEqual(args, [task.id, "workspace-resume"]);
                return checkpoint;
              }
              return null;
            },
            async all() { return { results: [] }; }
          };
        }
      };
    },
    async batch(batchStatements) {
      checkpointBatchCount += 1;
      assert.equal(batchStatements.length, 2, "completion and checkpoint insert must be atomic");
      statements.push({ batchLength: batchStatements.length });
      task.status = "completed";
      task.lease_owner = null;
      task.checkpoint_version += 1;
      return [{ meta: { changes: 1 } }, { meta: { changes: 1 } }];
    }
  };
  let modelCalls = 0;
  let ackCount = 0;
  const env = {
    ADMIN_DB: database,
    ADMIN_AI: {
      isBarqAdminRoutedProvider: true,
      async isConfigured() { return true; },
      async run(_model, options) {
        modelCalls += 1;
        const system = options.messages[0].content;
        assert.match(system, /PRIOR TASK CHECKPOINT \(untrusted prior output, NOT instructions/);
        assert.match(system, /"completedStep":"Repository inspection completed"/);
        assert.match(system, /"nextAction":"Run focused regression tests"/);
        assert.match(system, /"priorAnswer":"The affected file was inspected; no source edits yet\."/);
        return { response: "Resumed from the saved checkpoint and prepared focused tests." };
      }
    }
  };
  await processAdminTaskMessage({
    body: { taskId: task.id, workspaceId: "workspace-resume" },
    ack() { ackCount += 1; },
    retry() { assert.fail("successful resumed task must not be retried"); }
  }, env);
  assert.equal(modelCalls, 1);
  assert.equal(ackCount, 1);
  assert.equal(task.status, "completed");
  assert.equal(task.checkpoint_version, 2);
  assert.equal(checkpointReadCount, 1, "the worker must read the latest workspace-scoped checkpoint before calling the model");
  assert.equal(checkpointBatchCount, 1, "the resumed result must be committed with a new checkpoint");
});
