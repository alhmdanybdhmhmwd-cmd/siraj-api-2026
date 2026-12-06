const ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
const VARIABLE_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const SERVICE_SETTING_FIELDS = new Set([
  "startCommand", "buildCommand", "rootDirectory", "healthcheckPath",
  "numReplicas", "restartPolicyType", "restartPolicyMaxRetries"
]);

export function buildRailwayOperation(action, args = {}, connection = {}) {
  const projectId = connection.project_id || connection.projectId;
  const environmentId = args.environmentId || connection.environment_id || connection.environmentId;
  const serviceId = args.serviceId || connection.service_id || connection.serviceId;
  const deploymentId = args.deploymentId;
  const requireId = (value, label) => {
    if (typeof value !== "string" || !ID_PATTERN.test(value)) {
      throw new TypeError("invalid_" + label);
    }
    return value;
  };
  const requireText = (value, label, max = 512) => {
    if (typeof value !== "string" || !value.trim() || value.length > max) {
      throw new TypeError("invalid_" + label);
    }
    return value.trim();
  };
  const project = requireId(projectId, "project_id");
  switch (action) {
    case "project":
      return { query: "query BarqProject($id: String!) { project(id: $id) { id name } }",
        variables: { id: project }, mutating: false };
    case "environments":
      return { query: "query BarqEnvironments($id: String!) { project(id: $id) { id name environments { edges { node { id name } } } } }",
        variables: { id: project }, mutating: false };
    case "create_environment": {
      const name = requireText(args.name, "environment_name", 120);
      const input = { projectId: project, name, skipInitialDeploys: true };
      if (args.sourceEnvironmentId) input.sourceEnvironmentId = requireId(args.sourceEnvironmentId, "source_environment_id");
      return { query: "mutation BarqEnvironmentCreate($input: EnvironmentCreateInput!) { environmentCreate(input: $input) { id name } }",
        variables: { input }, mutating: true, actionDetails: { name, sourceEnvironmentConfigured: Boolean(input.sourceEnvironmentId) } };
    }
    case "rename_environment": {
      const eid = requireId(environmentId, "environment_id");
      const name = requireText(args.name, "environment_name", 120);
      return { query: "mutation BarqEnvironmentRename($id: String!, $input: EnvironmentRenameInput!) { environmentRename(id: $id, input: $input) }",
        variables: { id: eid, input: { name } }, mutating: true, actionDetails: { environmentId: eid, name } };
    }
    case "delete_environment": {
      const eid = requireId(environmentId, "environment_id");
      return { query: "mutation BarqEnvironmentDelete($id: String!) { environmentDelete(id: $id) }",
        variables: { id: eid }, mutating: true, destructive: true, actionDetails: { environmentId: eid } };
    }
    case "environment_logs": {
      const eid = requireId(environmentId, "environment_id");
      const filter = typeof args.filter === "string" ? args.filter.trim().slice(0, 120) : "";
      return { query: "query BarqEnvironmentLogs($environmentId: String!, $filter: String) { environmentLogs(environmentId: $environmentId, filter: $filter) { timestamp message severity tags { serviceId deploymentId } } }",
        variables: { environmentId: eid, filter: filter || null }, mutating: false };
    }
    case "services":
      return { query: "query BarqServices($id: String!) { project(id: $id) { id name services { edges { node { id name } } } } }",
        variables: { id: project }, mutating: false };
    case "deployments": {
      const sid = requireId(serviceId, "service_id");
      return { query: "query BarqDeployments($input: DeploymentListInput!) { deployments(input: $input, first: 20) { edges { node { id status createdAt } } } }",
        variables: { input: { projectId: project, serviceId: sid, ...(environmentId ? { environmentId } : {}) } }, mutating: false };
    }
    case "service_instance_limits": {
      const sid = requireId(serviceId, "service_id");
      const eid = requireId(environmentId, "environment_id");
      return { query: "query BarqServiceInstanceLimits($serviceId: String!, $environmentId: String!) { serviceInstanceLimits(serviceId: $serviceId, environmentId: $environmentId) }",
        variables: { serviceId: sid, environmentId: eid }, mutating: false };
    }
    case "domains": {
      const sid = requireId(serviceId, "service_id");
      const eid = requireId(environmentId, "environment_id");
      return { query: "query BarqDomains($projectId: String!, $environmentId: String!, $serviceId: String!) { domains(projectId: $projectId, environmentId: $environmentId, serviceId: $serviceId) { serviceDomains { id domain suffix targetPort } customDomains { id domain } } }",
        variables: { projectId: project, environmentId: eid, serviceId: sid }, mutating: false };
    }
    case "create_service_domain": {
      const sid = requireId(serviceId, "service_id");
      const eid = requireId(environmentId, "environment_id");
      const targetPort = args.targetPort == null || args.targetPort === "" ? undefined : Number(args.targetPort);
      if (targetPort !== undefined && (!Number.isSafeInteger(targetPort) || targetPort < 1 || targetPort > 65535)) {
        throw new TypeError("invalid_target_port");
      }
      const input = { serviceId: sid, environmentId: eid };
      if (targetPort !== undefined) input.targetPort = targetPort;
      return { query: "mutation BarqServiceDomainCreate($input: ServiceDomainCreateInput!) { serviceDomainCreate(input: $input) { id domain } }",
        variables: { input }, mutating: true, actionDetails: { serviceId: sid, environmentId: eid, targetPort: targetPort || null } };
    }
    case "service_instance": {
      const sid = requireId(serviceId, "service_id");
      const eid = requireId(environmentId, "environment_id");
      return { query: "query BarqServiceInstance($serviceId: String!, $environmentId: String!) { serviceInstance(serviceId: $serviceId, environmentId: $environmentId) { id serviceName startCommand buildCommand rootDirectory healthcheckPath region numReplicas restartPolicyType restartPolicyMaxRetries latestDeployment { id status createdAt } } }",
        variables: { serviceId: sid, environmentId: eid }, mutating: false };
    }
    case "metrics": {
      const eid = requireId(environmentId, "environment_id");
      const sid = requireId(serviceId, "service_id");
      const startDate = typeof args.startDate === "string" && !Number.isNaN(Date.parse(args.startDate))
        ? new Date(args.startDate).toISOString() : new Date(Date.now() - 60 * 60 * 1000).toISOString();
      const allowed = new Set(["CPU_USAGE", "CPU_LIMIT", "MEMORY_USAGE_GB", "MEMORY_LIMIT_GB",
        "NETWORK_RX_GB", "NETWORK_TX_GB", "DISK_USAGE_GB", "EPHEMERAL_DISK_USAGE_GB"]);
      const measurements = Array.isArray(args.measurements)
        ? args.measurements.filter(item => allowed.has(item)).slice(0, 8)
        : ["CPU_USAGE", "MEMORY_USAGE_GB"];
      if (!measurements.length) throw new TypeError("invalid_metric_measurements");
      return { query: "query BarqMetrics($environmentId: String!, $serviceId: String, $startDate: DateTime!, $measurements: [MetricMeasurement!]!) { metrics(environmentId: $environmentId, serviceId: $serviceId, startDate: $startDate, measurements: $measurements) { measurement tags { serviceId deploymentId region } values { ts value } } }",
        variables: { environmentId: eid, serviceId: sid, startDate, measurements }, mutating: false };
    }
    case "deployment_logs": {
      const did = requireId(deploymentId, "deployment_id");
      const limit = Number.isSafeInteger(args.limit) ? Math.max(1, Math.min(200, args.limit)) : 100;
      return { query: "query BarqDeploymentLogs($deploymentId: String!, $limit: Int) { deploymentLogs(deploymentId: $deploymentId, limit: $limit) { timestamp message severity } }",
        variables: { deploymentId: did, limit }, mutating: false };
    }
    case "variables": {
      const eid = requireId(environmentId, "environment_id");
      const sid = requireId(serviceId, "service_id");
      return { query: "query BarqVariables($projectId: String!, $environmentId: String!, $serviceId: String) { variables(projectId: $projectId, environmentId: $environmentId, serviceId: $serviceId) }",
        variables: { projectId: project, environmentId: eid, serviceId: sid }, mutating: false,
        redactVariables: true };
    }
    case "upsert_variable": {
      const eid = requireId(environmentId, "environment_id");
      const sid = requireId(serviceId, "service_id");
      const name = requireText(args.name, "variable_name", 128);
      if (!VARIABLE_PATTERN.test(name)) throw new TypeError("invalid_variable_name");
      const value = requireText(args.value, "variable_value", 8192);
      return { query: "mutation BarqVariableUpsert($input: VariableUpsertInput!) { variableUpsert(input: $input) }",
        variables: { input: { projectId: project, environmentId: eid, serviceId: sid, name, value, skipDeploys: true } },
        mutating: true, actionDetails: { name, valueChanged: true } };
    }
    case "delete_variable": {
      const eid = requireId(environmentId, "environment_id");
      const sid = requireId(serviceId, "service_id");
      const name = requireText(args.name, "variable_name", 128);
      if (!VARIABLE_PATTERN.test(name)) throw new TypeError("invalid_variable_name");
      return { query: "mutation BarqVariableDelete($input: VariableDeleteInput!) { variableDelete(input: $input) }",
        variables: { input: { projectId: project, environmentId: eid, serviceId: sid, name } },
        mutating: true, destructive: true, actionDetails: { name } };
    }
    case "deploy":
    case "redeploy": {
      const eid = requireId(environmentId, "environment_id");
      const sid = requireId(serviceId, "service_id");
      const field = action === "deploy" ? "serviceInstanceDeployV2" : "serviceInstanceRedeploy";
      return { query: "mutation BarqServiceAction($serviceId: String!, $environmentId: String!) { " +
          field + "(serviceId: $serviceId, environmentId: $environmentId) }",
        variables: { serviceId: sid, environmentId: eid }, mutating: true,
        actionDetails: { serviceId: sid, environmentId: eid } };
    }
    case "stop_deployment": {
      const did = requireId(deploymentId, "deployment_id");
      return { query: "mutation BarqDeploymentStop($id: String!) { deploymentStop(id: $id) }",
        variables: { id: did }, mutating: true, destructive: true, actionDetails: { deploymentId: did } };
    }
    case "cancel_deployment": {
      const did = requireId(deploymentId, "deployment_id");
      return { query: "mutation BarqDeploymentCancel($id: String!) { deploymentCancel(id: $id) }",
        variables: { id: did }, mutating: true, destructive: true, actionDetails: { deploymentId: did } };
    }
    case "rollback_deployment": {
      const did = requireId(deploymentId, "deployment_id");
      return { query: "mutation BarqDeploymentRollback($id: String!) { deploymentRollback(id: $id) { id } }",
        variables: { id: did }, mutating: true, destructive: true,
        actionDetails: { deploymentId: did } };
    }
    case "rename_project": {
      const name = requireText(args.name, "project_name", 120);
      return { query: "mutation BarqProjectUpdate($id: String!, $input: ProjectUpdateInput!) { projectUpdate(id: $id, input: $input) { id name } }",
        variables: { id: project, input: { name } }, mutating: true,
        actionDetails: { projectId: project, name } };
    }
    case "connect_service": {
      const sid = requireId(serviceId, "service_id");
      const repoName = requireText(args.repo, "repository", 240);
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repoName)) throw new TypeError("invalid_repository");
      const branch = requireText(args.branch || "main", "branch", 120);
      return { query: "mutation BarqServiceConnect($id: String!, $input: ServiceConnectInput!) { serviceConnect(id: $id, input: $input) { id } }",
        variables: { id: sid, input: { repo: repoName, branch } }, mutating: true,
        actionDetails: { serviceId: sid, repository: repoName, branch } };
    }
    case "disconnect_service": {
      const sid = requireId(serviceId, "service_id");
      return { query: "mutation BarqServiceDisconnect($id: String!) { serviceDisconnect(id: $id) { id } }",
        variables: { id: sid }, mutating: true, destructive: true,
        actionDetails: { serviceId: sid } };
    }
    case "restart_deployment": {
      const did = requireId(deploymentId, "deployment_id");
      return { query: "mutation BarqDeploymentRestart($id: String!) { deploymentRestart(id: $id) }",
        variables: { id: did }, mutating: true, actionDetails: { deploymentId: did } };
    }
    case "rename_service": {
      const sid = requireId(serviceId, "service_id");
      const name = requireText(args.name, "service_name", 120);
      return { query: "mutation BarqServiceRename($id: String!, $input: ServiceUpdateInput!) { serviceUpdate(id: $id, input: $input) { id name } }",
        variables: { id: sid, input: { name } }, mutating: true,
        actionDetails: { serviceId: sid, name } };
    }
    case "update_service_settings": {
      const sid = requireId(serviceId, "service_id");
      const eid = requireId(environmentId, "environment_id");
      if (!args.settings || typeof args.settings !== "object" || Array.isArray(args.settings)) {
        throw new TypeError("invalid_service_settings");
      }
      const settings = {};
      for (const [key, value] of Object.entries(args.settings)) {
        if (!SERVICE_SETTING_FIELDS.has(key)) throw new TypeError("unsupported_service_setting");
        if (typeof value !== "string" && !Number.isSafeInteger(value)) {
          throw new TypeError("invalid_service_setting_value");
        }
        if (String(value).length > 512) throw new TypeError("invalid_service_setting_value");
        settings[key] = value;
      }
      if (!Object.keys(settings).length) throw new TypeError("empty_service_settings");
      return { query: "mutation BarqServiceInstanceUpdate($serviceId: String!, $environmentId: String!, $input: ServiceInstanceUpdateInput!) { serviceInstanceUpdate(serviceId: $serviceId, environmentId: $environmentId, input: $input) }",
        variables: { serviceId: sid, environmentId: eid, input: settings }, mutating: true,
        actionDetails: { serviceId: sid, environmentId: eid, changedFields: Object.keys(settings) } };
    }
    case "create_service": {
      const name = requireText(args.name, "service_name", 120);
      const image = typeof args.image === "string" ? args.image.trim() : "";
      const repoName = typeof args.repo === "string" ? args.repo.trim() : "";
      if ((!image && !repoName) || (image && image.length > 240) ||
          (repoName && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repoName))) {
        throw new TypeError("invalid_service_source");
      }
      const source = image ? { image } : { repo: repoName };
      return { query: "mutation BarqServiceCreate($input: ServiceCreateInput!) { serviceCreate(input: $input) { id name } }",
        variables: { input: { projectId: project, name, source } }, mutating: true,
        actionDetails: { name, sourceType: image ? "image" : "repo" } };
    }
    case "delete_service": {
      const sid = requireId(serviceId, "service_id");
      return { query: "mutation BarqServiceDelete($id: String!) { serviceDelete(id: $id) }",
        variables: { id: sid }, mutating: true, destructive: true,
        actionDetails: { serviceId: sid } };
    }
    default:
      throw new TypeError("unsupported_railway_operation");
  }
}

export async function runRailwayOperation({
  token, tokenType = "workspace", connection, action, args = {}, approved = false, fetchImpl = fetch
}) {
  const operation = buildRailwayOperation(action, args, connection);
  if (tokenType === "project" && !new Set([
    "deploy", "redeploy", "deployments", "deployment_logs", "restart_deployment"
  ]).has(action)) {
    return { ok: false, error: "operation_not_supported_by_project_token" };
  }
  if (operation.mutating && approved !== true) {
    return { ok: false, error: "owner_approval_required", requiresApproval: true };
  }
  if (tokenType === "project") {
    const requestedEnvironment = args.environmentId || connection.environment_id || connection.environmentId;
    if (requestedEnvironment && requestedEnvironment !== (connection.environment_id || connection.environmentId)) {
      return { ok: false, error: "railway_project_token_environment_mismatch" };
    }
  } else {
    const projectId = connection.project_id || connection.projectId;
    const scopeResponse = await fetchImpl("https://backboard.railway.com/graphql/v2", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({
        query: "query BarqOperationScope($id: String!) { project(id: $id) { id environments { edges { node { id } } } services { edges { node { id } } } } }",
        variables: { id: projectId }
      }),
      redirect: "error",
      signal: AbortSignal.timeout(10000)
    });
    if (!scopeResponse.ok) return { ok: false, error: "railway_scope_check_failed" };
    const scopePayload = await scopeResponse.json();
    const project = scopePayload?.data?.project;
    if (scopePayload?.errors?.length || !project || project.id !== projectId) {
      return { ok: false, error: "railway_project_scope_denied" };
    }
    const environmentIds = new Set((project.environments?.edges || []).map(edge => edge?.node?.id).filter(Boolean));
    const serviceIds = new Set((project.services?.edges || []).map(edge => edge?.node?.id).filter(Boolean));
    const environmentId = args.environmentId || connection.environment_id || connection.environmentId;
    const serviceId = args.serviceId || connection.service_id || connection.serviceId;
    if (environmentId && !environmentIds.has(environmentId)) {
      return { ok: false, error: "railway_environment_outside_project" };
    }
    if (serviceId && !serviceIds.has(serviceId)) {
      return { ok: false, error: "railway_service_outside_project" };
    }
    if (operation.actionDetails?.deploymentId || args.deploymentId) {
      if (!serviceId) return { ok: false, error: "railway_service_scope_required" };
      const input = { projectId, serviceId, ...(environmentId ? { environmentId } : {}) };
      const deploymentResponse = await fetchImpl("https://backboard.railway.com/graphql/v2", {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({
          query: "query BarqDeploymentScope($input: DeploymentListInput!) { deployments(input: $input, first: 100) { edges { node { id } } } }",
          variables: { input }
        }),
        redirect: "error",
        signal: AbortSignal.timeout(10000)
      });
      if (!deploymentResponse.ok) return { ok: false, error: "railway_deployment_scope_check_failed" };
      const deploymentPayload = await deploymentResponse.json();
      const deploymentIds = new Set((deploymentPayload?.data?.deployments?.edges || []).map(edge => edge?.node?.id).filter(Boolean));
      if (deploymentPayload?.errors?.length || !deploymentIds.has(args.deploymentId)) {
        return { ok: false, error: "railway_deployment_outside_project" };
      }
    }
  }
  const upstream = await fetchImpl("https://backboard.railway.com/graphql/v2", {
    method: "POST",
    headers: tokenType === "project"
      ? { "Project-Access-Token": token, "Content-Type": "application/json" }
      : { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ query: operation.query, variables: operation.variables }),
    redirect: "error",
    signal: AbortSignal.timeout(15000)
  });
  if (!upstream.ok) {
    return { ok: false, error: upstream.status === 401 || upstream.status === 403
      ? "railway_token_rejected" : "railway_api_unavailable", status: upstream.status };
  }
  const payload = await upstream.json();
  if (Array.isArray(payload?.errors) && payload.errors.length) {
    return { ok: false, error: "railway_operation_rejected",
      details: payload.errors.slice(0, 3).map(item => ({
        code: typeof item?.extensions?.code === "string" ? item.extensions.code.slice(0, 80) : "graphql_error"
      })) };
  }
  let data = payload?.data ?? null;
  if (operation.redactVariables) {
    let rawVariables = data?.variables;
    if (typeof rawVariables === "string") {
      try { rawVariables = JSON.parse(rawVariables); } catch { rawVariables = null; }
    }
    const names = rawVariables && typeof rawVariables === "object" && !Array.isArray(rawVariables)
      ? Object.keys(rawVariables).sort() : [];
    data = { variables: names.map(name => ({ name, valueHidden: true })), valuesRedacted: true };
  }
  return { ok: true, action, data, mutating: operation.mutating,
    destructive: operation.destructive === true };
}
