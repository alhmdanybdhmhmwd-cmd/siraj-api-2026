#!/usr/bin/env node
/**
 * BARQ Tigris environment preflight.
 * Reads only process.env and NEVER prints credential values.
 * Run with Node.js 20+: node --env-file=.env scripts/check-tigris-env.mjs
 */

const required = [
  "TIGRIS_ACCESS_KEY_ID",
  "TIGRIS_SECRET_ACCESS_KEY"
];

const present = name =>
  typeof process.env[name] === "string" && process.env[name].trim().length > 0;

const checks = required.map(name => ({
  name,
  ok: present(name)
}));

const bucket =
  process.env.TIGRIS_BUCKET?.trim() ||
  process.env.OBJECT_STORAGE_BUCKET?.trim() ||
  "siraj-media";

const region =
  process.env.OBJECT_STORAGE_REGION?.trim() || "auto";

const endpoint =
  process.env.OBJECT_STORAGE_ENDPOINT?.trim() ||
  `https://${encodeURIComponent(bucket)}.t3.storage.dev`;

const endpointValid = (() => {
  try {
    const url = new URL(endpoint.replace("{bucket}", bucket));
    return url.protocol === "https:";
  } catch {
    return false;
  }
})();

console.log("BARQ / Tigris environment check");
console.log("--------------------------------");
for (const item of checks) {
  console.log(`${item.ok ? "OK" : "MISSING"}  ${item.name}`);
}
console.log(`${bucket ? "OK" : "MISSING"}  bucket: ${bucket || "(empty)"}`);
console.log(`${region ? "OK" : "MISSING"}  signing region: ${region || "(empty)"}`);
console.log(`${endpointValid ? "OK" : "INVALID"}  HTTPS endpoint configured`);
console.log("Credential values: hidden");

const missing = checks.filter(item => !item.ok).map(item => item.name);
if (!bucket) missing.push("TIGRIS_BUCKET");
if (!endpointValid) missing.push("OBJECT_STORAGE_ENDPOINT (valid HTTPS URL)");

if (missing.length) {
  console.error("\nRESULT: NOT READY. Missing/invalid configuration: " + missing.join(", "));
  process.exitCode = 1;
} else {
  console.log("\nRESULT: ENVIRONMENT VARIABLES ARE PRESENT.");
  console.log("Note: this checks configuration only; it does NOT prove Tigris authentication or file upload.");
}
