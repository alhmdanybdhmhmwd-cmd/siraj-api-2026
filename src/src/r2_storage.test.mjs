import test from "node:test";
import assert from "node:assert/strict";
import { createR2ObjectStorageProvider } from "./r2_storage.js";

function mockBucket() {
  const objects = new Map();
  const uploads = new Map();
  return {
    objects, uploads,
    async put(key, value, options) { objects.set(key, { value, options }); },
    async get(key) {
      const item = objects.get(key);
      if (!item) return null;
      return { body: item.value, size: item.value.byteLength, httpEtag: '"etag-1"',
        writeHttpMetadata(headers) { if (item.options?.httpMetadata?.contentType) headers.set("Content-Type", item.options.httpMetadata.contentType); },
        customMetadata: item.options?.customMetadata || {} };
    },
    async head(key) { const item = objects.get(key); return item ? {
      size: item.value.byteLength, httpEtag: '"etag-1"', writeHttpMetadata(headers) {
        if (item.options?.httpMetadata?.contentType) headers.set("Content-Type", item.options.httpMetadata.contentType);
      }, customMetadata: item.options?.customMetadata || {}
    } : null; },
    async delete(key) { objects.delete(key); },
    async createMultipartUpload(key, options) {
      const uploadId = "upload-123";
      uploads.set(uploadId, { key, options, parts: new Map() });
      return { uploadId };
    },
    resumeMultipartUpload(key, uploadId) {
      const item = uploads.get(uploadId);
      assert.equal(item.key, key);
      return {
        async uploadPart(number, body) { item.parts.set(number, body); return { etag: "part-" + number }; },
        async complete(parts) {
          assert.equal(parts.length, item.parts.size);
          objects.set(key, { value: new Uint8Array(parts.length), options: item.options });
          uploads.delete(uploadId);
        },
        async abort() { uploads.delete(uploadId); }
      };
    }
  };
}

test("native R2 adapter preserves object metadata and get/put/delete contract", async () => {
  const bucket = mockBucket();
  const storage = createR2ObjectStorageProvider(bucket);
  const put = await storage.put("user-a/chat/file-1", new Uint8Array([1, 2, 3]),
    { "Content-Type": "image/jpeg", "x-amz-meta-ownerid": "user-a" });
  assert.equal(put.ok, true);
  const get = await storage.get("user-a/chat/file-1");
  assert.equal(get.status, 200);
  assert.equal(get.headers.get("Content-Type"), "image/jpeg");
  assert.equal(get.headers.get("x-amz-meta-ownerid"), "user-a");
  assert.deepEqual(Array.from(new Uint8Array(await get.arrayBuffer())), [1, 2, 3]);
  assert.equal((await storage.delete("user-a/chat/file-1")).status, 204);
  assert.equal((await storage.get("user-a/chat/file-1")).status, 404);
});

test("native R2 adapter supports S3-compatible multipart lifecycle used by BARQ uploads", async () => {
  const bucket = mockBucket();
  const storage = createR2ObjectStorageProvider(bucket);
  const started = await storage.request("user-a/chat/file-2", { method: "POST" }, { uploads: "" });
  const xml = await started.text();
  assert.match(xml, /<UploadId>upload-123<\/UploadId>/);
  const part = await storage.request("user-a/chat/file-2", { method: "PUT", body: new Uint8Array([1, 2]) },
    { uploadId: "upload-123", partNumber: "1" });
  assert.equal(part.headers.get("ETag"), '"part-1"');
  const completed = await storage.request("user-a/chat/file-2", { method: "POST",
    body: '<CompleteMultipartUpload><Part><PartNumber>1</PartNumber><ETag>"part-1"</ETag></Part></CompleteMultipartUpload>' },
    { uploadId: "upload-123" });
  assert.equal(completed.status, 200);
  assert.equal(bucket.uploads.size, 0);
  assert.equal((await storage.get("user-a/chat/file-2")).status, 200);
});

test("native R2 adapter aborts incomplete multipart uploads and rejects unsafe keys", async () => {
  const bucket = mockBucket();
  const storage = createR2ObjectStorageProvider(bucket);
  await storage.request("user-a/chat/file-3", { method: "POST" }, { uploads: "" });
  const aborted = await storage.request("user-a/chat/file-3", { method: "DELETE" }, { uploadId: "upload-123" });
  assert.equal(aborted.status, 204);
  assert.equal(bucket.uploads.size, 0);
  assert.throws(() => storage.put("../outside", new Uint8Array([1])), /safe relative object key/);
  await assert.rejects(storage.fetchUrl("https://r2.internal/user-a%2f..%2fsecret"), /invalid_r2_internal_url/);
});
