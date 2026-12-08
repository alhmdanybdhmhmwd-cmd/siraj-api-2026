function internalUrlFor(key, query = {}) {
  if (typeof key !== "string" || !key || key.startsWith("/") ||
      key.includes("\\") || key.split("/").some(part => !part || part === "." || part === "..")) {
    throw new TypeError("A safe relative object key is required");
  }
  const url = new URL("https://r2.internal/" + key.split("/").map(encodeURIComponent).join("/"));
  for (const [name, value] of Object.entries(query || {})) {
    if (value !== undefined && value !== null) url.searchParams.set(name, String(value));
  }
  return url.toString();
}
function objectKeyFromUrl(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.hostname !== "r2.internal" || url.username || url.password || url.port) {
    throw new TypeError("invalid_r2_internal_url");
  }
  const segments = url.pathname.slice(1).split("/").map(segment => {
    let decoded;
    try { decoded = decodeURIComponent(segment); }
    catch { throw new TypeError("invalid_r2_internal_url"); }
    if (!decoded || decoded === "." || decoded === ".." || decoded.includes("/") || decoded.includes("\\")) {
      throw new TypeError("invalid_r2_internal_url");
    }
    return decoded;
  });
  return segments.join("/");
}
function metadataFromHeaders(headers) {
  const customMetadata = {};
  for (const [name, value] of new Headers(headers || {})) {
    const lower = name.toLowerCase();
    if (lower.startsWith("x-amz-meta-")) customMetadata[lower.slice(11)] = value;
  }
  const contentType = new Headers(headers || {}).get("content-type");
  return {
    httpMetadata: contentType ? { contentType } : undefined,
    customMetadata: Object.keys(customMetadata).length ? customMetadata : undefined
  };
}
function objectHeaders(object) {
  const headers = new Headers();
  object?.writeHttpMetadata?.(headers);
  if (object?.httpEtag) headers.set("ETag", object.httpEtag);
  if (Number.isFinite(object?.size)) headers.set("Content-Length", String(object.size));
  for (const [name, value] of Object.entries(object?.customMetadata || {})) {
    headers.set("x-amz-meta-" + name, String(value));
  }
  return headers;
}
function parseCompleteParts(xml) {
  const parts = [];
  const pattern = /<Part>\s*<PartNumber>(\d+)<\/PartNumber>\s*<ETag>([^<]+)<\/ETag>\s*<\/Part>/g;
  let match;
  while ((match = pattern.exec(xml)) !== null) {
    parts.push({ partNumber: Number(match[1]), etag: match[2].replace(/^"|"$/g, "") });
  }
  if (!parts.length || parts.some((part, index) => !Number.isSafeInteger(part.partNumber) || part.partNumber !== index + 1 || !part.etag)) {
    throw new TypeError("invalid_r2_multipart_completion");
  }
  return parts;
}

/**
 * Adapts Cloudflare's native R2 binding to the existing BARQ object-storage
 * contract, including resumable multipart uploads. No external S3 provider or
 * access keys are needed by the Worker.
 */
export function createR2ObjectStorageProvider(bucket) {
  if (!bucket || typeof bucket.put !== "function" || typeof bucket.get !== "function" ||
      typeof bucket.delete !== "function" || typeof bucket.createMultipartUpload !== "function") {
    throw new TypeError("Cloudflare R2 bucket binding is not configured");
  }
  async function request(url, init = {}) {
    const key = objectKeyFromUrl(url);
    const parsed = new URL(url);
    const method = String(init.method || "GET").toUpperCase();
    const uploadId = parsed.searchParams.get("uploadId");
    if (method === "POST" && parsed.searchParams.has("uploads")) {
      const upload = await bucket.createMultipartUpload(key, metadataFromHeaders(init.headers));
      return new Response("<InitiateMultipartUploadResult><UploadId>" + upload.uploadId +
        "</UploadId></InitiateMultipartUploadResult>", { status: 200, headers: { "Content-Type": "application/xml" } });
    }
    if (uploadId && method === "PUT") {
      const partNumber = Number(parsed.searchParams.get("partNumber"));
      if (!Number.isSafeInteger(partNumber) || partNumber < 1 || partNumber > 10000) {
        return new Response("Invalid part number", { status: 400 });
      }
      const upload = bucket.resumeMultipartUpload(key, uploadId);
      const part = await upload.uploadPart(partNumber, init.body);
      return new Response(null, { status: 200, headers: { ETag: '"' + part.etag + '"' } });
    }
    if (uploadId && method === "POST") {
      const xml = typeof init.body === "string" ? init.body : await new Response(init.body).text();
      const upload = bucket.resumeMultipartUpload(key, uploadId);
      await upload.complete(parseCompleteParts(xml));
      return new Response("", { status: 200 });
    }
    if (uploadId && method === "DELETE") {
      await bucket.resumeMultipartUpload(key, uploadId).abort();
      return new Response(null, { status: 204 });
    }
    if (method === "PUT") {
      await bucket.put(key, init.body, metadataFromHeaders(init.headers));
      return new Response(null, { status: 200 });
    }
    if (method === "GET") {
      const object = await bucket.get(key);
      if (!object) return new Response(null, { status: 404 });
      return new Response(object.body, { status: 200, headers: objectHeaders(object) });
    }
    if (method === "HEAD") {
      const object = await bucket.head(key);
      return object ? new Response(null, { status: 200, headers: objectHeaders(object) }) : new Response(null, { status: 404 });
    }
    if (method === "DELETE") {
      await bucket.delete(key);
      return new Response(null, { status: 204 });
    }
    return new Response("Unsupported R2 storage operation", { status: 405 });
  }
  const send = (key, init = {}, query = {}) => request(internalUrlFor(key, query), init);
  return Object.freeze({
    request: send,
    fetchUrl: (url, init = {}) => request(url, init),
    fetch: (url, init = {}) => request(url, init),
    get: (key, query) => send(key, { method: "GET" }, query),
    put: (key, body, headers = {}, query) => send(key, { method: "PUT", headers, body }, query),
    delete: (key, query) => send(key, { method: "DELETE" }, query),
    head: (key, query) => send(key, { method: "HEAD" }, query),
    post: (key, body, headers = {}, query) => send(key, { method: "POST", headers, body }, query)
  });
}
