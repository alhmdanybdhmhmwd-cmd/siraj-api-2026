#!/usr/bin/env node
/**
 * BARQ Tigris environment preflight.
 * Reads only process.env and NEVER prints credential values.
 * Run with Node.js 20+: node --env-file=.env scripts/check-tigris-env.mjs
 */

const EXPECTED_BUCKET = "barq-preview-media";
const required = [
  "TIGRIS_ACCESS_KEY_ID",
  "TIGRIS_SECRET_ACCESS_KEY"
];

const present = name =>
  typeof process.env[name] === "string" && process.env[name].trim().length > 0;

const checks = required.map(name => ({ name, ok: present(name) }));
const bucket =
  process.env.TIGRIS_BUCKET?.trim() ||
  process.env.OBJECT_STORAGE_BUCKET?.trim() ||
  "";
const bucketOk = bucket === EXPECTED_BUCKET;
const region = process.env.OBJECT_STORAGE_REGION?.trim() || "auto";
const endpoint =
  process.env.OBJECT_STORAGE_ENDPOINT?.trim() ||
  (bucket ? `https://${encodeURIComponent(bucket)}.t3.storage.dev` : "");

const endpointValid = (() => {
  if (!endpoint) return false;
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
console.log(`${bucketOk ? "OK" : "INVALID"}  bucket must be ${EXPECTED_BUCKET}`);
console.log(`${region ? "OK" : "MISSING"}  signing region configured (default: auto)`);
console.log(`${endpointValid ? "OK" : "INVALID"}  HTTPS endpoint configured`);
console.log("Credential values: hidden");

const missing = checks.filter(item => !item.ok).map(item => item.name);
if (!bucketOk) missing.push("TIGRIS_BUCKET=barq-preview-media");
if (!endpointValid) missing.push("valid HTTPS Tigris endpoint");

if (missing.length) {
  console.error("\nRESULT: NOT READY. Missing/invalid configuration: " + missing.join(", "));
  process.exitCode = 1;
} else {
  console.log("\nRESULT: ENVIRONMENT VARIABLES ARE PRESENT.");
  console.log("This checks configuration only; it does NOT prove Tigris authentication or file upload.");
}
