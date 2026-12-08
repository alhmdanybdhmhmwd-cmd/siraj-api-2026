import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";

const read = path => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const [packageJson, nodeServer, workerEntry, runtimeAdapters, mediaRoutes, notifications] =
  await Promise.all([
    read("package.json").then(JSON.parse),
    read("node_server.mjs"),
    read("src/src/index.js"),
    read("src/src/runtime_adapters.js"),
    read("src/src/media_multipart_routes.js"),
    read("src/src/notification_service.js")
  ]);

const workerSource = [workerEntry, runtimeAdapters, mediaRoutes, notifications].join("\n");

// Railway is the deployed process. The Worker-compatible module is intentionally
// reused as the shared route handler; it is not itself the Railway process entrypoint.
assert.equal(packageJson.scripts?.start, "node node_server.mjs",
  "Railway must start the standalone Node.js API entrypoint.");
assert.match(nodeServer, /import worker from ["']\.\/src\/src\/index\.js["']/,
  "The Railway server must reuse the shared BARQ route handler.");
assert.match(nodeServer, /createNodeApiServer/,
  "The Node.js HTTP adapter must remain the active server implementation.");
assert.match(nodeServer, /createLibsqlDatabaseProvider/,
  "Railway must use the libSQL database adapter.");
assert.match(nodeServer, /fetchHandler = worker\.fetch/,
  "HTTP requests must be forwarded to the shared route handler.");
assert.match(nodeServer, /RAILWAY_ENVIRONMENT_NAME/,
  "Railway environment guards must remain active.");
assert.match(workerSource, /AwsClient/,
  "The shared route code must retain its S3-compatible media adapter.");

const references = [...workerSource.matchAll(/\benv(?:\?\.|\.)([A-Za-z_$][\w$]*)/g)]
  .reduce((counts, match) => {
    counts[match[1]] = (counts[match[1]] || 0) + 1;
    return counts;
  }, {});

const report = {
  activeRuntime: "Railway Node.js service",
  startCommand: packageJson.scripts.start,
  entrypoint: "node_server.mjs",
  sharedRouteHandler: "src/src/index.js (Worker-compatible fetch handler hosted inside Node.js)",
  databaseAdapter: "libSQL through createLibsqlDatabaseProvider",
  adminHosting: "BARQ Admin routes share the BARQ API process under /admin",
  legacyCloudflare: {
    status: "not the active Railway entrypoint",
    note: "Wrangler and Worker configuration files are retained for legacy isolated tests/fallback; this audit does not deploy or change them."
  },
  workerEnvironmentReferenceInventory: references,
  limitations: [
    "Static source audit only; it does not prove live authentication, Gemini/Groq connectivity, or phone behavior.",
    "It does not verify Tigris credentials or successful remote media uploads.",
    "It does not inspect or print secret values."
  ]
};

process.stdout.write(JSON.stringify(report, null, 2) + "\n");
