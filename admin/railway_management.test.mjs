import test from "node:test";
import assert from "node:assert/strict";
import { buildRailwayOperation, runRailwayOperation } from "./railway_management.js";
import { encryptRailwayProjectToken, decryptRailwayProjectToken } from "./railway_token_secrets.js";


function workspaceScopePayload() {
  return { data: { project: {
    id: connection.project_id,
    environments: { edges: [{ node: { id: connection.environment_id } }] },
    services: { edges: [{ node: { id: connection.service_id } }] }
  } } };
}

const connection = {
  project_id: "project_123456",
  environment_id: "environment_123",
  service_id: "service_123456"
};

test("Railway read operations are scoped to the stored project", () => {
  const operation = buildRailwayOperation("services", {}, connection);
  assert.equal(operation.mutating, false);
  assert.deepEqual(operation.variables, { id: connection.project_id });
  assert.match(operation.query, /project\(id: \$id\)/);
});

test("Railway writes require explicit owner approval", async () => {
  let calls = 0;
  const result = await runRailwayOperation({
    token: "railway-project-token-value",
    connection,
    action: "deploy",
    approved: false,
    fetchImpl: async () => { calls++; return new Response("{}"); }
  });
  assert.equal(result.error, "owner_approval_required");
  assert.equal(result.requiresApproval, true);
  assert.equal(calls, 0);
});

test("Railway variables are never returned to the mobile client", async () => {
  const result = await runRailwayOperation({
    token: "railway-project-token-value",
    connection,
    action: "variables",
    fetchImpl: async (_url, options) => {
      const request = JSON.parse(options.body);
      if (request.query.includes("BarqOperationScope")) {
        return new Response(JSON.stringify(workspaceScopePayload()), { status: 200,
          headers: { "content-type": "application/json" } });
      }
      assert.match(request.query, /variables\(/);
      return new Response(JSON.stringify({
        data: { variables: { DATABASE_URL: "postgres://secret", API_KEY: "sensitive" } }
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.data.variables, [
    { name: "API_KEY", valueHidden: true },
    { name: "DATABASE_URL", valueHidden: true }
  ]);
  assert.equal(JSON.stringify(result).includes("postgres://secret"), false);
});

test("Railway variable mutation validates names and values", () => {
  assert.throws(() => buildRailwayOperation("upsert_variable", {
    name: "BAD NAME", value: "abc"
  }, connection), /invalid_variable_name/);
  assert.throws(() => buildRailwayOperation("upsert_variable", {
    name: "GOOD_NAME", value: ""
  }, connection), /invalid_variable_value/);
});

test("Railway destructive operations are marked as destructive and gated", async () => {
  const operation = buildRailwayOperation("delete_service", {}, connection);
  assert.equal(operation.destructive, true);
  const result = await runRailwayOperation({
    token: "railway-project-token-value", connection,
    action: "delete_service", approved: false,
    fetchImpl: async () => { throw new Error("must_not_run"); }
  });
  assert.equal(result.error, "owner_approval_required");
});

test("Railway GraphQL errors are sanitized", async () => {
  const result = await runRailwayOperation({
    token: "railway-project-token-value", connection,
    action: "project",
    fetchImpl: async (_url, options) => {
      const request = JSON.parse(options.body);
      if (request.query.includes("BarqOperationScope")) {
        return new Response(JSON.stringify(workspaceScopePayload()), { status: 200,
          headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({
        errors: [{ message: "contains internal details", extensions: { code: "FORBIDDEN" } }]
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, "railway_operation_rejected");
  assert.equal(JSON.stringify(result).includes("internal details"), false);
});

test("Railway service creation is project-scoped and approval-gated", async () => {
  const operation = buildRailwayOperation("create_service", {
    name: "worker", image: "node:22"
  }, connection);
  assert.equal(operation.mutating, true);
  assert.deepEqual(operation.variables.input, {
    projectId: connection.project_id,
    name: "worker",
    source: { image: "node:22" }
  });
  const result = await runRailwayOperation({
    token: "railway-project-token-value", connection,
    action: "create_service", args: { name: "worker", image: "node:22" },
    approved: false, fetchImpl: async () => { throw new Error("must_not_run"); }
  });
  assert.equal(result.error, "owner_approval_required");
});

test("unsupported Railway actions cannot submit arbitrary GraphQL", () => {
  assert.throws(() => buildRailwayOperation("raw_graphql", {
    query: "mutation { projectDelete(id: \"all\") }"
  }, connection), /unsupported_railway_operation/);
});

test("Railway rollback and source changes are mutation-gated", () => {
  assert.equal(buildRailwayOperation("rollback_deployment", {
    deploymentId: "deployment_123456"
  }, connection).destructive, true);
  assert.equal(buildRailwayOperation("connect_service", {
    repo: "owner/repo", branch: "main"
  }, connection).mutating, true);
  assert.throws(() => buildRailwayOperation("connect_service", {
    repo: "https://example.invalid/repo"
  }, connection), /invalid_repository/);
});

test("Railway metrics accept only known measurement names", () => {
  const operation = buildRailwayOperation("metrics", {
    measurements: ["CPU_USAGE", "SOME_PRIVATE_FIELD"]
  }, connection);
  assert.deepEqual(operation.variables.measurements, ["CPU_USAGE"]);
  assert.equal(operation.mutating, false);
});

test("Railway variable redaction also handles JSON-encoded scalar responses", async () => {
  const secret = "postgres://do-not-return";
  const result = await runRailwayOperation({
    token: "railway-project-token-value", connection, action: "variables",
    fetchImpl: async (_url, options) => {
      const request = JSON.parse(options.body);
      if (request.query.includes("BarqOperationScope")) {
        return new Response(JSON.stringify(workspaceScopePayload()), { status: 200,
          headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({
        data: { variables: JSON.stringify({ DATABASE_URL: secret }) }
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.data.variables, [{ name: "DATABASE_URL", valueHidden: true }]);
  assert.equal(JSON.stringify(result).includes(secret), false);
});

test("Railway Project Token uses the documented Project-Access-Token header", async () => {
  let capturedHeaders;
  const result = await runRailwayOperation({
    token: "railway-project-token-value", tokenType: "project", connection, action: "deployments",
    fetchImpl: async (_url, options) => {
      capturedHeaders = options.headers;
      const request = JSON.parse(options.body);
      const payload = request.query.includes("BarqOperationScope")
        ? workspaceScopePayload()
        : { data: { project: { id: connection.project_id, name: "BARQ Preview" } } };
      return new Response(JSON.stringify(payload), { status: 200,
        headers: { "content-type": "application/json" } });
    }
  });
  assert.equal(result.ok, true);
  assert.equal(capturedHeaders["Project-Access-Token"], "railway-project-token-value");
  assert.equal("Authorization" in capturedHeaders, false);
});

test("Railway deploy operation uses the documented V2 mutation", () => {
  const operation = buildRailwayOperation("deploy", {}, connection);
  assert.match(operation.query, /serviceInstanceDeployV2/);
});

test("Railway project token encryption is domain-separated and round-trips", async () => {
  const secret = "a-long-admin-root-secret-used-for-tests";
  const token = "railway-project-token-for-encryption-test";
  const encrypted = await encryptRailwayProjectToken(token, secret);
  assert.notEqual(encrypted.ciphertext, token);
  assert.match(encrypted.ciphertext, /^[A-Za-z0-9_-]+$/);
  assert.match(encrypted.nonce, /^[A-Za-z0-9_-]+$/);
  assert.equal(await decryptRailwayProjectToken(encrypted, secret), token);
  await assert.rejects(() => decryptRailwayProjectToken(encrypted, secret + "-wrong"));
  await assert.rejects(() => decryptRailwayProjectToken({ ...encrypted, keyVersion: 2 }, secret),
    /unsupported_railway_token_key_version/);
});

test("Railway environment operations are project-scoped and destructive actions are gated", () => {
  const create = buildRailwayOperation("create_environment", { name: "test-preview" }, connection);
  assert.equal(create.variables.input.projectId, connection.project_id);
  assert.equal(create.variables.input.skipInitialDeploys, true);
  assert.equal(create.mutating, true);
  const rename = buildRailwayOperation("rename_environment", { name: "renamed" }, connection);
  assert.equal(rename.variables.id, connection.environment_id);
  assert.equal(buildRailwayOperation("delete_environment", {}, connection).destructive, true);
});

test("Railway domains and deployment stop/cancel use documented GraphQL operations", () => {
  assert.match(buildRailwayOperation("domains", {}, connection).query, /domains\(/);
  assert.match(buildRailwayOperation("create_service_domain", { targetPort: 8080 }, connection).query, /serviceDomainCreate/);
  assert.equal(buildRailwayOperation("create_service_domain", { targetPort: 8080 }, connection).variables.input.targetPort, 8080);
  assert.equal(buildRailwayOperation("stop_deployment", { deploymentId: "deployment_123456" }, connection).destructive, true);
  assert.match(buildRailwayOperation("cancel_deployment", { deploymentId: "deployment_123456" }, connection).query, /deploymentCancel/);
});

test("Project token cannot invoke workspace-wide mutations", async () => {
  let calls = 0;
  const result = await runRailwayOperation({
    token: "railway-project-token-value", tokenType: "project", connection,
    action: "delete_service", approved: true,
    fetchImpl: async () => { calls++; return new Response("{}"); }
  });
  assert.equal(result.error, "operation_not_supported_by_project_token");
  assert.equal(calls, 0);
});

test("Workspace token uses Bearer authentication", async () => {
  let capturedHeaders;
  const result = await runRailwayOperation({
    token: "railway-workspace-token-value", tokenType: "workspace", connection, action: "project",
    fetchImpl: async (_url, options) => {
      capturedHeaders = options.headers;
      const request = JSON.parse(options.body);
      const payload = request.query.includes("BarqOperationScope")
        ? workspaceScopePayload()
        : { data: { project: { id: connection.project_id, name: "BARQ Preview" } } };
      return new Response(JSON.stringify(payload), { status: 200,
        headers: { "content-type": "application/json" } });
    }
  });
  assert.equal(result.ok, true);
  assert.equal(capturedHeaders.Authorization, "Bearer railway-workspace-token-value");
  assert.equal("Project-Access-Token" in capturedHeaders, false);
});

test("Workspace token cannot target a service outside the selected project", async () => {
  let calls = 0;
  const result = await runRailwayOperation({
    token: "railway-workspace-token-value", tokenType: "workspace", connection,
    action: "delete_service", args: { serviceId: "service_other123" }, approved: true,
    fetchImpl: async () => {
      calls++;
      return new Response(JSON.stringify(workspaceScopePayload()), { status: 200,
        headers: { "content-type": "application/json" } });
    }
  });
  assert.equal(result.error, "railway_service_outside_project");
  assert.equal(calls, 1);
});
