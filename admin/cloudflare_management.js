const CLOUDFLARE_API = "https://api.cloudflare.com/client/v4";
const ACCOUNT_ID_PATTERN = /^[a-f0-9]{32}$/i;
const DATABASE_ID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

function requireAccountId(value) {
  if (typeof value !== "string" || !ACCOUNT_ID_PATTERN.test(value)) {
    throw new TypeError("invalid_account_id");
  }
  return value;
}
function requireDatabaseId(value) {
  if (typeof value !== "string" || !DATABASE_ID_PATTERN.test(value)) {
    throw new TypeError("invalid_database_id");
  }
  return value;
}

function requireName(value, label) {
  if (typeof value !== "string" || !NAME_PATTERN.test(value)) {
    throw new TypeError("invalid_" + label);
  }
  return value;
}
function requireBucketName(value) {
  const name = requireName(value, "bucket_name");
  if (name.length < 3 || name.length > 64) throw new TypeError("invalid_bucket_name");
  return name;
}
function requireSecretName(value) {
  if (typeof value !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(value)) {
    throw new TypeError("invalid_worker_secret");
  }
  return value;
}

/**
 * Cloudflare is the only supported platform target for BARQ and BARQ Admin.
 * This operation catalogue deliberately exposes metadata and guarded actions;
 * secrets and raw account tokens never leave the server.
 */
export function buildCloudflareOperation(action, args = {}, connection = {}) {
  const accountId = requireAccountId(connection.account_id || connection.accountId);
  const workerName = args.workerName ? requireName(args.workerName, "worker_name") : "";
  const secretName = args.secretName ? requireSecretName(args.secretName) : "";
  const databaseId = args.databaseId ? requireDatabaseId(args.databaseId) : "";
  const bucketName = args.bucketName ? requireBucketName(args.bucketName) : "";
  const databaseName = args.databaseName ? requireName(args.databaseName, "database_name") : "";
  switch (action) {
    case "account":
      return { method: "GET", path: "/accounts/" + accountId, mutating: false };
    case "workers":
      return { method: "GET", path: "/accounts/" + accountId + "/workers/scripts", mutating: false };
    case "worker_details":
      if (!workerName) throw new TypeError("invalid_worker_name");
      return { method: "GET", path: "/accounts/" + accountId + "/workers/scripts/" + encodeURIComponent(workerName) + "/settings", mutating: false };
    case "worker_script_settings":
      if (!workerName) throw new TypeError("invalid_worker_name");
      return { method: "GET", path: "/accounts/" + accountId + "/workers/scripts/" + encodeURIComponent(workerName) + "/script-settings", mutating: false };
    case "worker_secrets":
      if (!workerName) throw new TypeError("invalid_worker_name");
      return { method: "GET", path: "/accounts/" + accountId + "/workers/scripts/" + encodeURIComponent(workerName) + "/secrets", mutating: false };
    case "worker_secret":
      if (!workerName || !secretName) throw new TypeError("invalid_worker_secret");
      return { method: "GET", path: "/accounts/" + accountId + "/workers/scripts/" + encodeURIComponent(workerName) + "/secrets/" + encodeURIComponent(secretName), mutating: false };
    case "worker_deployments":
      if (!workerName) throw new TypeError("invalid_worker_name");
      return { method: "GET", path: "/accounts/" + accountId + "/workers/scripts/" + encodeURIComponent(workerName) + "/deployments", mutating: false };
    case "worker_versions":
      if (!workerName) throw new TypeError("invalid_worker_name");
      return { method: "GET", path: "/accounts/" + accountId + "/workers/scripts/" + encodeURIComponent(workerName) + "/versions", mutating: false };
    case "worker_logs":
      if (!workerName) throw new TypeError("invalid_worker_name");
      return { method: "GET", path: "/accounts/" + accountId + "/workers/observability/telemetry?scriptName=" + encodeURIComponent(workerName), mutating: false };
    case "d1_databases":
      return { method: "GET", path: "/accounts/" + accountId + "/d1/database", mutating: false };
    case "d1_database":
      if (!databaseId) throw new TypeError("invalid_database_id");
      return { method: "GET", path: "/accounts/" + accountId + "/d1/database/" + databaseId, mutating: false };
    case "create_d1_database":
      if (!databaseName || Object.keys(args).length !== 1) throw new TypeError("invalid_database_name");
      return { method: "POST", path: "/accounts/" + accountId + "/d1/database", body: { name: databaseName }, mutating: true, destructive: false };
    case "r2_buckets":
      return { method: "GET", path: "/accounts/" + accountId + "/r2/buckets", mutating: false };
    case "r2_bucket":
      if (!bucketName) throw new TypeError("invalid_bucket_name");
      return { method: "GET", path: "/accounts/" + accountId + "/r2/buckets/" + encodeURIComponent(bucketName), mutating: false };
    case "create_r2_bucket":
      if (!bucketName || Object.keys(args).length !== 1) throw new TypeError("invalid_bucket_name");
      return { method: "POST", path: "/accounts/" + accountId + "/r2/buckets", body: { name: bucketName }, mutating: true, destructive: false };
    case "update_r2_bucket": {
      if (!bucketName || Object.keys(args).length !== 2 ||
          !["Standard", "InfrequentAccess"].includes(args.storageClass)) {
        throw new TypeError("invalid_r2_storage_class");
      }
      return { method: "PATCH", path: "/accounts/" + accountId + "/r2/buckets/" + encodeURIComponent(bucketName),
        headers: { "cf-r2-storage-class": args.storageClass }, mutating: true, destructive: false };
    }
    case "ai_models":
      return { method: "GET", path: "/accounts/" + accountId + "/ai/models/search", mutating: false };
    case "delete_worker":
      if (!workerName) throw new TypeError("invalid_worker_name");
      return { method: "DELETE", path: "/accounts/" + accountId + "/workers/scripts/" + encodeURIComponent(workerName), mutating: true, destructive: true };
    case "delete_worker_secret":
      if (!workerName || !secretName || Object.keys(args).length !== 2) throw new TypeError("invalid_worker_secret");
      return { method: "DELETE", path: "/accounts/" + accountId + "/workers/scripts/" + encodeURIComponent(workerName) + "/secrets/" + encodeURIComponent(secretName), mutating: true, destructive: true };
    case "delete_d1_database":
      if (!databaseId) throw new TypeError("invalid_database_id");
      return { method: "DELETE", path: "/accounts/" + accountId + "/d1/database/" + databaseId, mutating: true, destructive: true };
    case "delete_r2_bucket":
      if (!bucketName) throw new TypeError("invalid_bucket_name");
      return { method: "DELETE", path: "/accounts/" + accountId + "/r2/buckets/" + encodeURIComponent(bucketName), mutating: true, destructive: true };
    default:
      throw new TypeError("unsupported_cloudflare_operation");
  }
}

export async function runCloudflareOperation({
  token, connection, action, args = {}, approved = false, fetchImpl = fetch
}) {
  if (typeof token !== "string" || token.length < 20 || token.length > 4096 || /\\s/.test(token)) {
    return { ok: false, error: "cloudflare_token_unavailable", status: 503 };
  }
  let operation;
  try {
    operation = buildCloudflareOperation(action, args, connection);
  } catch (error) {
    return { ok: false, error: error.message, status: 400 };
  }
  if (operation.mutating && !approved) {
    return { ok: false, error: "owner_approval_required", requiresApproval: true, status: 409 };
  }
  try {
    const response = await fetchImpl(CLOUDFLARE_API + operation.path, {
      method: operation.method,
      headers: { Authorization: "Bearer " + token, Accept: "application/json",
        ...(operation.headers || {}),
        ...(operation.body ? { "Content-Type": "application/json" } : {}) },
      ...(operation.body ? { body: JSON.stringify(operation.body) } : {}),
      redirect: "error",
      signal: AbortSignal.timeout(15000)
    });
    let payload = {};
    try { payload = await response.json(); } catch {}
    if (!response.ok || payload?.success === false) {
      const first = Array.isArray(payload?.errors) ? payload.errors[0] : null;
      return { ok: false, error: response.status === 401 || response.status === 403
        ? "cloudflare_permission_denied" : "cloudflare_api_error",
        status: response.status, details: Number.isInteger(first?.code) ? first.code : undefined };
    }
    return { ok: true, data: payload?.result ?? null, mutating: operation.mutating,
      destructive: operation.destructive === true };
  } catch (error) {
    return { ok: false, error: error?.name === "TimeoutError"
      ? "cloudflare_api_timeout" : "cloudflare_api_unavailable", status: 503 };
  }
}
