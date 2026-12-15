#!/usr/bin/env node
/**
 * Explicit Tigris smoke test for BARQ Preview.
 * Uploads a tiny temporary object, verifies it with HEAD, then deletes it.
 * Never prints credentials or object URLs.
 *
 * Run with Node 20+:
 *   node --env-file=.env scripts/tigris-upload-diagnostic.mjs
 */
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { AwsClient } from "aws4fetch";
import { createObjectStorageUrl } from "../src/src/runtime_adapters.js";

// This is an explicitly invoked diagnostic, not an automatic node:test case.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
const bucket = String(process.env.TIGRIS_BUCKET || process.env.OBJECT_STORAGE_BUCKET || "").trim();
const accessKeyId = String(process.env.TIGRIS_ACCESS_KEY_ID || process.env.OBJECT_STORAGE_ACCESS_KEY_ID || "").trim();
const secretAccessKey = String(process.env.TIGRIS_SECRET_ACCESS_KEY || process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY || "").trim();
const region = String(process.env.OBJECT_STORAGE_REGION || "auto").trim() || "auto";

if (bucket !== "barq-preview-media") {
  console.error("STOP: this test is restricted to the barq-preview-media bucket.");
  process.exit(2);
}
if (!accessKeyId || !secretAccessKey) {
  console.error("STOP: Tigris credentials are missing. Set them in the local environment; do not paste them into chat.");
  process.exit(2);
}

const env = {
  TIGRIS_BUCKET: bucket,
  OBJECT_STORAGE_BUCKET: process.env.OBJECT_STORAGE_BUCKET || "",
  OBJECT_STORAGE_ENDPOINT: process.env.OBJECT_STORAGE_ENDPOINT || "",
  OBJECT_STORAGE_REGION: region
};
const client = new AwsClient({
  accessKeyId,
  secretAccessKey,
  service: "s3",
  region,
  retries: 0
});
const key = "barq-diagnostics/tigris-smoke-" + randomUUID() + ".txt";
const url = createObjectStorageUrl(env, key);
const body = Buffer.from("BARQ Tigris connectivity check\n", "utf8");
let uploaded = false;
let verified = false;
let deleted = false;

try {
  const put = await client.fetch(url, {
    method: "PUT",
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Length": String(body.byteLength)
    },
    body
  });
  if (!put.ok) {
    console.error("UPLOAD FAILED: HTTP " + put.status);
    process.exitCode = 1;
  } else {
    uploaded = true;
    console.log("UPLOAD OK: HTTP " + put.status);
    const head = await client.fetch(url, { method: "HEAD" });
    verified = head.ok;
    console.log((verified ? "VERIFY OK" : "VERIFY FAILED") + ": HTTP " + head.status);
    if (!verified) process.exitCode = 1;
  }
} catch {
  console.error("TIGRIS REQUEST FAILED: network, endpoint, or credentials error (details suppressed).");
  process.exitCode = 1;
} finally {
  if (uploaded) {
    try {
      const remove = await client.fetch(url, { method: "DELETE" });
      deleted = remove.ok || remove.status === 404;
      console.log((deleted ? "CLEANUP OK" : "CLEANUP FAILED") + ": HTTP " + remove.status);
      if (!deleted) process.exitCode = 1;
    } catch {
      console.error("CLEANUP FAILED: temporary object may remain; check the barq-diagnostics prefix.");
      process.exitCode = 1;
    }
  }
}
if (uploaded && verified && deleted && process.exitCode !== 1) {
  console.log("RESULT: Tigris upload, verification, and cleanup passed.");
}

}
