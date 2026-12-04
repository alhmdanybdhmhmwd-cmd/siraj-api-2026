import { AwsClient } from "aws4fetch";
import { createAiProvider, createDatabaseProvider, createS3ObjectStorageProvider, createObjectStorageUrl, createBackgroundTaskScheduler, runScheduledTasks } from "./runtime_adapters.js";
import { sendBarqPushNotification } from "./notification_service.js";
import { prepareConversationSummaryTranscript, buildConversationSummaryMessages, extractConversationSummaryText } from "./conversation_summary.js";
import { handleResumableMediaUpload, cleanupExpiredUploadSessions } from "./media_multipart_routes.js";


const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, Range, X-File-Name, X-Recipient-Id, X-Group-Id, X-Idempotency-Key, X-Caption, X-Status-Caption, X-Status-Id, X-Audio-Duration-Ms",
  "Access-Control-Expose-Headers": "Accept-Ranges, Content-Range, Content-Disposition, ETag, X-Request-Id",
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "X-Permitted-Cross-Domain-Policies": "none",
  "Content-Security-Policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  "Strict-Transport-Security": "max-age=31536000"
};

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    // Unique response IDs help trace incidents without exposing user data.
    headers: { ...corsHeaders, "X-Request-Id": crypto.randomUUID() }
  });

const SPARK_STATUS_BACKGROUNDS = new Set(["electric_blue", "violet", "gold", "midnight"]);
const SPARK_STATUS_TEXT_COLORS = new Set(["white", "black", "gold"]);
const SPARK_STATUS_FONTS = new Set(["modern", "classic", "mono"]);
const SPARK_STATUS_TTL_MS = 24 * 60 * 60 * 1000;
const SPARK_POSTS_PER_RATE_WINDOW = 10;
const SPARK_MAX_ACTIVE_STATUSES = 5;
const SPARK_MEDIA_PER_STATUS = 10;

async function rollbackSparkMediaUpload(env, storage, storageUrl, objectKey) {
  let objectDeleted = false;
  try {
    const response = await storage.fetch(storageUrl, { method: "DELETE" });
    objectDeleted = response.ok || response.status === 404;
  } catch (error) {
    console.error("SPARK media rollback delete failed:", error);
  }
  try {
    if (objectDeleted) {
      await env.DB.prepare("DELETE FROM media_expirations WHERE object_key = ?").bind(objectKey).run();
    } else {
      // A failed upload rollback must become immediately eligible for the scheduled
      // cleanup; otherwise a successful PUT followed by a D1 failure can orphan media.
      await env.DB.prepare(
        "INSERT INTO media_expirations (object_key, expires_at) VALUES (?, ?) ON CONFLICT(object_key) DO UPDATE SET expires_at = excluded.expires_at"
      ).bind(objectKey, new Date().toISOString()).run();
    }
  } catch (error) {
    console.error("SPARK media rollback cleanup record failed:", error);
  }
  return objectDeleted;
}

async function ensureSparkStatusStyleColumns(env) {
  const columns = await env.DB.prepare("PRAGMA table_info(status_posts)").all();
  const names = new Set((columns.results || []).map(column => column.name));
  const additions = [
    ["background_key", "TEXT NOT NULL DEFAULT 'midnight'"],
    ["text_color_key", "TEXT NOT NULL DEFAULT 'white'"],
    ["font_key", "TEXT NOT NULL DEFAULT 'modern'"]
  ];
  for (const [name, definition] of additions) {
    if (!names.has(name)) {
      await env.DB.prepare(`ALTER TABLE status_posts ADD COLUMN ${name} ${definition}`).run();
    }
  }
}

const encoder = new TextEncoder();

function base64url(bytes) {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function decodeBase64url(value) {
  const s = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(s + "=".repeat((4 - s.length % 4) % 4));
  return Uint8Array.from(binary, c => c.charCodeAt(0));
}


async function ensureAccountSecurity(env) {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS account_security (
      user_id TEXT PRIMARY KEY,
      session_version INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `).run();
}

async function getSessionVersion(env, userId) {
  await ensureAccountSecurity(env);
  await env.DB.prepare(
    "INSERT OR IGNORE INTO account_security (user_id, session_version) VALUES (?, 0)"
  ).bind(userId).run();
  const row = await env.DB.prepare(
    "SELECT session_version FROM account_security WHERE user_id = ?"
  ).bind(userId).first();
  return Number(row?.session_version || 0);
}

async function registerDeviceSession(env, userId, deviceId, deviceName = "جهاز غير معروف") {
  const existing = await env.DB.prepare(
    "SELECT device_id FROM device_sessions WHERE user_id = ? AND device_id = ? AND revoked_at IS NULL"
  ).bind(userId, deviceId).first();
  await env.DB.prepare(`
    INSERT INTO device_sessions (user_id, device_id, device_name, first_seen_at, last_seen_at, revoked_at)
    VALUES (?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, NULL)
    ON CONFLICT(user_id, device_id) DO UPDATE SET
      device_name = excluded.device_name,
      last_seen_at = CURRENT_TIMESTAMP,
      revoked_at = NULL
  `).bind(userId, deviceId, String(deviceName || "جهاز غير معروف").slice(0, 80)).run();
  return !existing;
}

async function signToken(user, secret, sessionVersion = 0, deviceId = null) {
  const header = base64url(
    encoder.encode(JSON.stringify({ alg: "HS256", typ: "JWT" }))
  );

  const payload = base64url(
    encoder.encode(JSON.stringify({
      sub: user.id,
      username: user.username,
      sv: Number(sessionVersion || 0),
      ...(deviceId ? { did: deviceId } : {}),
      exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30
    }))
  );

  const data = header + "." + payload;

  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(data)
  );

  return data + "." + base64url(new Uint8Array(signature));
}

async function verifyToken(token, secret) {
  try {
    if (typeof token !== "string" || token.length > 8192) return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;

    // Accept only the exact JWT profile issued by this API.
    const header = JSON.parse(
      new TextDecoder().decode(decodeBase64url(parts[0]))
    );
    if (header.alg !== "HS256" || header.typ !== "JWT") return null;

    const key = await crypto.subtle.importKey(
      "raw",
      encoder.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"]
    );

    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      decodeBase64url(parts[2]),
      encoder.encode(parts[0] + "." + parts[1])
    );

    if (!valid) return null;

    const payload = JSON.parse(
      new TextDecoder().decode(decodeBase64url(parts[1]))
    );

    // Treat JWT claims as typed security data, not JavaScript-coercible values.
    // This rejects numeric/string confusion, empty subjects and fractional expiries.
    if (
      typeof payload.sub !== "string" ||
      payload.sub.trim().length === 0 ||
      !Number.isSafeInteger(payload.exp) ||
      payload.exp <= Math.floor(Date.now() / 1000)
    ) {
      return null;
    }

    return payload;
  } catch {
    return null;
  }
}

async function hashPassword(password, salt) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );

  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: decodeBase64url(salt),
      iterations: 100000,
      hash: "SHA-256"
    },
    key,
    256
  );

  return base64url(new Uint8Array(bits));
}

async function authenticate(request, env) {
  const auth = request.headers.get("Authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";

  if (!token) return null;

  const payload = await verifyToken(token, env.JWT_SECRET);
  if (!payload || !Number.isSafeInteger(payload.sv) || payload.sv < 0) return null;
  try {
    const row = await env.DB.prepare(
      "SELECT session_version FROM account_security WHERE user_id = ?"
    ).bind(payload.sub).first();
    // A valid session must carry an explicit, non-negative integer version.
    if (!row || !Number.isSafeInteger(Number(row.session_version)) ||
        payload.sv !== Number(row.session_version)) {
      return null;
    }
    if (payload.did) {
      const device = await env.DB.prepare(
        "SELECT device_id FROM device_sessions WHERE user_id = ? AND device_id = ? AND revoked_at IS NULL"
      ).bind(payload.sub, payload.did).first();
      if (!device) return null;
      await env.DB.prepare(
        "UPDATE device_sessions SET last_seen_at = CURRENT_TIMESTAMP WHERE user_id = ? AND device_id = ? AND revoked_at IS NULL"
      ).bind(payload.sub, payload.did).run();
    }
    const tokenHash = await sha256Hex(token);
    const revoked = await env.DB.prepare(
      "SELECT 1 FROM revoked_sessions WHERE token_hash = ? AND user_id = ? AND expires_at > unixepoch()"
    ).bind(tokenHash, payload.sub).first();
    if (revoked) return null;
  } catch (error) {
    // Never accept a session when its revocation state cannot be verified.
    console.error("Session security check failed:", error);
    return null;
  }
  return payload;
}


function normalizeInternationalPhone(value) {
  // Accept common international formatting and Arabic/Persian numerals, then
  // store one canonical E.164 value so equivalent inputs cannot create duplicates.
  let raw = String(value || "").trim().replace(/[٠-٩۰-۹]/g, digit => {
    const code = digit.charCodeAt(0);
    return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660);
  });
  raw = raw.replace(/[\s().-]/g, "");
  if (raw.startsWith("00")) raw = "+" + raw.slice(2);
  if (!raw.startsWith("+") || !/^\+[1-9][0-9]{7,14}$/.test(raw)) return "";
  return raw;
}

function phoneVariants(value) {
  // Accept Arabic-Indic and Persian digits commonly used in saved phone contacts.
  const normalized = String(value || "").replace(/[٠-٩۰-۹]/g, digit => {
    const code = digit.charCodeAt(0);
    return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660);
  });
  const digits = normalized.replace(/\D/g, "");
  const variants = new Set();
  const add = candidate => {
    if (candidate.length >= 7 && candidate.length <= 15) variants.add(candidate);
  };
  add(digits);
  const international = digits.startsWith("00") ? digits.slice(2) : digits;
  add(international);
  if (international.startsWith("967") && international.length >= 10) {
    add(international.slice(3));
  }
  if (international.startsWith("0") && international.length >= 8) {
    add(international.slice(1));
  }
  return [...variants];
}


function normalizedPhoneSql(column = "phone") {
  let expression = column;
  const digits = [
    ["٠", "0"], ["١", "1"], ["٢", "2"], ["٣", "3"], ["٤", "4"],
    ["٥", "5"], ["٦", "6"], ["٧", "7"], ["٨", "8"], ["٩", "9"],
    ["۰", "0"], ["۱", "1"], ["۲", "2"], ["۳", "3"], ["۴", "4"],
    ["۵", "5"], ["۶", "6"], ["۷", "7"], ["۸", "8"], ["۹", "9"]
  ];
  for (const [from, to] of digits) {
    expression = `replace(${expression}, '${from}', '${to}')`;
  }
  for (const character of [" ", "+", "-", "(", ")", ".", "\\t"]) {
    expression = `replace(${expression}, '${character}', '')`;
  }
  return expression;
}

function phoneConflictCondition(column, phone) {
  const variants = [...new Set(phoneVariants(phone))];
  if (!variants.length) return { sql: "0", bindings: [] };

  // Registration accepts E.164 input. Match the raw canonical value and the
  // small set of exact forms generated in JS; keep the race guard shallow so
  // libSQL does not need to parse a deeply nested Unicode normalization tree.
  const rawVariants = new Set([String(phone || "").trim()]);
  for (const variant of variants) {
    rawVariants.add(variant);
    rawVariants.add("+" + variant);
    rawVariants.add("00" + variant);
  }
  const values = [...rawVariants].filter(Boolean);
  return {
    sql: `${column} IN (${values.map(() => "?").join(", ")})`,
    bindings: values
  };
}

async function phoneAlreadyInUse(env, phone, excludeUserId = "") {
  const requested = [...new Set(phoneVariants(phone))];
  if (!requested.length) return false;
  const normalizedPhone = normalizedPhoneSql("phone");
  for (let offset = 0; offset < requested.length; offset += 40) {
    const chunk = requested.slice(offset, offset + 40);
    const suffixes = [...new Set(chunk.filter(value => value.length >= 9).map(value => value.slice(-9)))];
    const exactPlaceholders = chunk.map(() => "?").join(", ");
    const suffixPlaceholders = suffixes.map(() => "?").join(", ");
    const result = await env.DB.prepare(
      `SELECT id, phone FROM users
       WHERE id != ? AND (
         ${normalizedPhone} IN (${exactPlaceholders})
         OR substr(${normalizedPhone}, -9) IN (${suffixPlaceholders || "''"})
       )`
    ).bind(excludeUserId, ...chunk, ...suffixes).all();
    for (const candidate of result.results || []) {
      if (phoneVariants(candidate.phone).some(value => requested.includes(value))) {
        return true;
      }
    }
  }
  return false;
}

function cleanUser(user) {
  return {
    id: user.id,
    username: user.username,
    displayName: user.display_name,
    phone: user.phone || null,
    ...(user.chat_hidden !== undefined ? { chatHidden: Number(user.chat_hidden) === 1 } : {}),
    ...(user.photo_updated_at ? {
      photoUrl: "/api/profile/photo/" + encodeURIComponent(user.id),
      photoUpdatedAt: user.photo_updated_at
    } : {})
  };
}

async function readJsonRequestLimited(request, maxBytes = 256 * 1024) {
  const declaredLength = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    try { await request.body?.cancel(); } catch (_) {}
    const error = new Error("JSON request body is too large");
    error.status = 413;
    throw error;
  }
  const bytes = await readRequestBodyLimited(request, maxBytes);
  if (!bytes) {
    const error = new Error("JSON request body is too large");
    error.status = 413;
    throw error;
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

async function readRequestBodyLimited(request, maxBytes) {
  const stream = request.body;
  if (!stream) return new Uint8Array();
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
      total += chunk.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch (_) {}
        return null;
      }
      chunks.push(chunk);
    }
  } finally {
    try { reader.releaseLock(); } catch (_) {}
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

function detectSparkMediaType(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const ascii = (start, end) => String.fromCharCode(...b.slice(start, end));
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && b[0] === 0x89 && ascii(1, 4) === "PNG" &&
      b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return "image/png";
  if (b.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (b.length >= 6 && (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a")) return "image/gif";
  if (b.length >= 12 && ascii(4, 8) === "ftyp") {
    // QuickTime MOV uses the qt\u0020\u0020 major brand; other ISO-BMFF brands remain MP4.
    return ascii(8, 12) === "qt  " ? "video/quicktime" : "video/mp4";
  }
  if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "video/webm";
  return null;
}

function detectProfileImageType(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 &&
      b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return "image/png";
  if (b.length >= 12 && String.fromCharCode(...b.slice(0, 4)) === "RIFF" &&
      String.fromCharCode(...b.slice(8, 12)) === "WEBP") return "image/webp";
  return null;
}

async function ensureProfilePhotos(env) {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS profile_photos (
      user_id TEXT PRIMARY KEY,
      object_key TEXT NOT NULL UNIQUE,
      content_type TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `).run();
}

function safeFileName(value) {
  let decoded = String(value || "attachment");
  try { decoded = decodeURIComponent(decoded); } catch (_) {}
  const cleaned = Array.from(decoded, char => { const code = char.charCodeAt(0); return char === "/" || code === 92 || code < 32 || code === 127 ? "_" : char; }).join("").trim().slice(0, 180);
  return cleaned || "attachment";
}


async function sendSirajPush(env, recipientId, senderId, senderName, messageText, options = {}) {
  return sendBarqPushNotification(env, recipientId, senderId, senderName, messageText, options);
}


const RECOVERY_CODE_TTL_SECONDS = 90 * 24 * 60 * 60;

function randomHex(byteLength) {
  return Array.from(crypto.getRandomValues(new Uint8Array(byteLength)))
    .map(value => value.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return Array.from(new Uint8Array(digest))
    .map(value => value.toString(16).padStart(2, "0")).join("");
}

function constantTimeHexEqual(left, right) {
  const a = String(left || "");
  const b = String(right || "");
  let difference = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) {
    difference |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return difference === 0;
}

async function generateRecoveryCode() {
  const code = randomHex(20).toUpperCase();
  const salt = randomHex(16);
  const codeHash = await sha256Hex(salt + ":" + code);
  return { code, salt, codeHash };
}

async function saveRecoveryCode(env, userId, recovery) {
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    "INSERT INTO recovery_codes (user_id, code_hash, code_salt, expires_at, consumed_at, created_at) VALUES (?, ?, ?, ?, NULL, ?) ON CONFLICT(user_id) DO UPDATE SET code_hash = excluded.code_hash, code_salt = excluded.code_salt, expires_at = excluded.expires_at, consumed_at = NULL, created_at = excluded.created_at"
  ).bind(userId, recovery.codeHash, recovery.salt, now + RECOVERY_CODE_TTL_SECONDS, now).run();
}

async function consumeLoginAttempt(env, scope, identifier, maxAttempts = 10) {
  const normalized = String(identifier || "").trim().toLowerCase().slice(0, 256);
  const bucketKey = await sha256Hex("login:" + scope + ":" + normalized);
  const now = Math.floor(Date.now() / 1000);
  const windowStart = now - 15 * 60;
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS login_rate_limits (
      bucket_key TEXT PRIMARY KEY,
      window_started INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0
    )
  `).run();
  await env.DB.prepare(
    "INSERT INTO login_rate_limits (bucket_key, window_started, attempts) VALUES (?, ?, 1) ON CONFLICT(bucket_key) DO UPDATE SET window_started = CASE WHEN login_rate_limits.window_started <= ? THEN excluded.window_started ELSE login_rate_limits.window_started END, attempts = CASE WHEN login_rate_limits.window_started <= ? THEN 1 ELSE login_rate_limits.attempts + 1 END"
  ).bind(bucketKey, now, windowStart, windowStart).run();
  const row = await env.DB.prepare(
    "SELECT attempts FROM login_rate_limits WHERE bucket_key = ?"
  ).bind(bucketKey).first();
  return Number(row?.attempts || 0) <= maxAttempts;
}

async function consumeRecoveryAttempt(env, scope, identifier, maxAttempts = 5) {
  const normalized = String(identifier).toLowerCase().replace(/[\s()+.-]/g, "");
  const bucketKey = await sha256Hex("recovery:" + scope + ":" + normalized);
  const now = Math.floor(Date.now() / 1000);
  const windowStart = now - 15 * 60;
  await env.DB.prepare(
    "INSERT INTO recovery_rate_limits (bucket_key, window_started, attempts) VALUES (?, ?, 1) ON CONFLICT(bucket_key) DO UPDATE SET window_started = CASE WHEN recovery_rate_limits.window_started <= ? THEN excluded.window_started ELSE recovery_rate_limits.window_started END, attempts = CASE WHEN recovery_rate_limits.window_started <= ? THEN 1 ELSE recovery_rate_limits.attempts + 1 END"
  ).bind(bucketKey, now, windowStart, windowStart).run();
  const row = await env.DB.prepare(
    "SELECT attempts FROM recovery_rate_limits WHERE bucket_key = ?"
  ).bind(bucketKey).first();
  return Number(row?.attempts || 0) <= maxAttempts;
}

function parseMessageAttachment(rawBody) {
  try {
    const body = JSON.parse(String(rawBody || ""));
    if (!body || body.type !== "attachment" || typeof body.attachmentId !== "string") return null;
    const attachmentId = body.attachmentId;
    if (!attachmentId || attachmentId.length > 512 || attachmentId.startsWith("/") ||
        attachmentId.includes(String.fromCharCode(92)) || attachmentId.split("/").some(part => !part || part === "." || part === "..")) return null;
    return {
      attachmentId,
      fileName: safeFileName(body.fileName || "attachment"),
      contentType: typeof body.contentType === "string" && body.contentType.length <= 128
        ? body.contentType : "application/octet-stream"
    };
  } catch (_) {
    return null;
  }
}

async function cleanupExpiredMedia(env, now = Date.now()) {
  if (!env.TIGRIS_ACCESS_KEY_ID || !env.TIGRIS_SECRET_ACCESS_KEY) {
    throw new Error("Media storage credentials are not configured");
  }
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS media_expirations (object_key TEXT PRIMARY KEY, expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS media_access (
      object_key TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      recipient_id TEXT,
      group_id TEXT,
      file_name TEXT NOT NULL,
      content_type TEXT NOT NULL,
      expires_at TEXT NOT NULL
    )
  `).run();
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS status_posts (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, content TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, expires_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `).run();
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS status_media (
      id TEXT PRIMARY KEY, status_id TEXT NOT NULL, object_key TEXT NOT NULL UNIQUE,
      file_name TEXT NOT NULL, content_type TEXT NOT NULL,
      size INTEGER NOT NULL, caption TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (status_id) REFERENCES status_posts(id) ON DELETE CASCADE
    )
  `).run();
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS status_audio_replies (
      id TEXT PRIMARY KEY, status_id TEXT NOT NULL, user_id TEXT NOT NULL,
      object_key TEXT NOT NULL UNIQUE, content_type TEXT NOT NULL,
      size INTEGER NOT NULL, duration_ms INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (status_id) REFERENCES status_posts(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `).run();
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS status_views (
      status_id TEXT NOT NULL, viewer_id TEXT NOT NULL,
      viewed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (status_id, viewer_id),
      FOREIGN KEY (status_id) REFERENCES status_posts(id) ON DELETE CASCADE,
      FOREIGN KEY (viewer_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `).run();
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS status_reactions (
      status_id TEXT NOT NULL, user_id TEXT NOT NULL, emoji TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (status_id, user_id, emoji),
      FOREIGN KEY (status_id) REFERENCES status_posts(id) ON DELETE CASCADE
    )
  `).run();
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS status_replies (
      id TEXT PRIMARY KEY, status_id TEXT NOT NULL, user_id TEXT NOT NULL,
      body TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (status_id) REFERENCES status_posts(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `).run();
  const cutoff = new Date(now).toISOString();
  const expired = await env.DB.prepare(
    "SELECT object_key FROM media_expirations WHERE expires_at <= ? ORDER BY expires_at ASC LIMIT 100"
  ).bind(cutoff).all();
  const storage = createS3ObjectStorageProvider(env, AwsClient);
  let deleted = 0;
  for (const item of expired.results || []) {
    const key = String(item.object_key || "");
    if (!key || key.length > 512 || key.startsWith("/") ||
        key.split("/").some(part => !part || part === "." || part === "..")) {
      console.error("Skipping invalid media expiration key");
      continue;
    }
      const storageUrl = createObjectStorageUrl(env, key);
    try {
      const response = await storage.fetch(storageUrl, { method: "DELETE" });
      if (response.ok || response.status === 404) {
        await env.DB.prepare("DELETE FROM status_media WHERE object_key = ?").bind(key).run();
        await env.DB.prepare("DELETE FROM status_audio_replies WHERE object_key = ?").bind(key).run();
        await env.DB.prepare("DELETE FROM media_access WHERE object_key = ?").bind(key).run();
        await env.DB.prepare(
          "DELETE FROM media_expirations WHERE object_key = ? AND expires_at <= ?"
        ).bind(key, cutoff).run();
        deleted++;
      } else {
        console.error("Expired media deletion failed:", response.status);
      }
    } catch (error) {
      // Keep this record for retry, but do not let one failed object block the rest.
      console.error("Expired media cleanup item failed:", error);
    }
  }
  await env.DB.prepare(
    "DELETE FROM status_views WHERE status_id IN (SELECT id FROM status_posts WHERE expires_at <= ?)"
  ).bind(cutoff).run();
  await env.DB.prepare(
    "DELETE FROM status_reactions WHERE status_id IN (SELECT id FROM status_posts WHERE expires_at <= ?)"
  ).bind(cutoff).run();
  await env.DB.prepare(
    "DELETE FROM status_replies WHERE status_id IN (SELECT id FROM status_posts WHERE expires_at <= ?)"
  ).bind(cutoff).run();
  await env.DB.prepare(
    "DELETE FROM status_media WHERE status_id IN (SELECT id FROM status_posts WHERE expires_at <= ?)"
  ).bind(cutoff).run();
  await env.DB.prepare(
    "DELETE FROM status_audio_replies WHERE status_id IN (SELECT id FROM status_posts WHERE expires_at <= ?)"
  ).bind(cutoff).run();
  await env.DB.prepare("DELETE FROM status_posts WHERE expires_at <= ?").bind(cutoff).run();
  return { checked: (expired.results || []).length, deleted };
}

async function cleanupExpiredEphemeralMessages(env, now = Date.now()) {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS ephemeral_messages (
      id TEXT PRIMARY KEY,
      sender_id TEXT NOT NULL,
      receiver_id TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      read_at INTEGER,
      delete_at INTEGER,
      FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (receiver_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `).run();
  await env.DB.prepare(
    "CREATE INDEX IF NOT EXISTS idx_ephemeral_expiration ON ephemeral_messages(delete_at)"
  ).run();
  const cutoff = Math.floor(now / 1000);
  const result = await env.DB.prepare(
    "DELETE FROM ephemeral_messages WHERE delete_at IS NOT NULL AND delete_at <= ?"
  ).bind(cutoff).run();
  return { deleted: Number(result?.meta?.changes || 0), cutoff };
}

async function cleanupExpiredRevokedSessions(env, now = Date.now()) {
  const cutoff = Math.floor(now / 1000);
  const result = await env.DB.prepare(
    "DELETE FROM revoked_sessions WHERE expires_at <= ?"
  ).bind(cutoff).run();
  return { deleted: Number(result?.meta?.changes || 0), cutoff };
}

async function cleanupExpiredRateLimits(env, now = Date.now()) {
  const cutoff = Math.floor(now / 1000) - 24 * 60 * 60;
  const results = {};
  for (const table of ["login_rate_limits", "recovery_rate_limits", "transcription_rate_limits"]) {
    try {
      const result = await env.DB.prepare(
        `DELETE FROM ${table} WHERE window_started < ?`
      ).bind(cutoff).run();
      results[table] = Number(result?.meta?.changes || 0);
    } catch (error) {
      // Recovery limits may not exist until the additive recovery migration is applied.
      console.error("Rate limit cleanup failed for " + table + ":", error);
      results[table] = null;
    }
  }
  return results;
}

const MOBILE_DIAGNOSTIC_CATEGORIES = new Set([
  "flutter_error", "platform_error", "network_error",
  "startup_error", "ui_error", "background_sync_error"
]);
const MOBILE_DIAGNOSTIC_AREAS = new Set([
  "startup", "runtime", "auth", "chat", "groups", "media",
  "contacts", "spark", "sync", "notifications", "ui", "unknown"
]);

export function validateMobileDiagnosticBatch(payload, now = Date.now()) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      !Array.isArray(payload.events) || payload.events.length < 1 || payload.events.length > 20) {
    return { ok: false, error: "invalid_diagnostic_batch" };
  }
  const events = [];
  const seen = new Set();
  for (const item of payload.events) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return { ok: false, error: "invalid_diagnostic_event" };
    const eventId = typeof item.eventId === "string" ? item.eventId : "";
    const category = typeof item.category === "string" ? item.category : "";
    const area = typeof item.area === "string" ? item.area : "";
    const errorType = typeof item.errorType === "string" ? item.errorType : "";
    const appVersion = typeof item.appVersion === "string" ? item.appVersion : "";
    const occurredAt = typeof item.occurredAt === "string" ? item.occurredAt : "";
    const timestamp = Date.parse(occurredAt);
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(eventId) || seen.has(eventId) ||
        !MOBILE_DIAGNOSTIC_CATEGORIES.has(category) || !MOBILE_DIAGNOSTIC_AREAS.has(area) ||
        !/^[A-Za-z0-9_.<>-]{1,64}$/.test(errorType) ||
        !/^[A-Za-z0-9.+_-]{1,40}$/.test(appVersion) ||
        !Number.isFinite(timestamp) || timestamp > now + 5 * 60 * 1000 ||
        timestamp < now - 30 * 24 * 60 * 60 * 1000) {
      return { ok: false, error: "invalid_diagnostic_event" };
    }
    seen.add(eventId);
    events.push({ eventId, category, area, errorType, appVersion, occurredAt: new Date(timestamp).toISOString() });
  }
  return { ok: true, events };
}

async function cleanupExpiredMobileDiagnostics(env) {
  const result = await env.DB.prepare(
    "DELETE FROM barq_mobile_diagnostics WHERE received_at < datetime('now', '-30 days')"
  ).run();
  return { deleted: Number(result?.meta?.changes || 0), retentionDays: 30 };
}

export { phoneVariants, safeFileName, cleanupExpiredMobileDiagnostics, cleanupExpiredMedia, cleanupExpiredRateLimits, cleanupExpiredEphemeralMessages, cleanupExpiredRevokedSessions, signToken, verifyToken, authenticate, hashPassword, sendSirajPush, detectProfileImageType, readRequestBodyLimited, rollbackSparkMediaUpload };


async function createConversationSummary(env, messages, conversationType) {
  const ai = createAiProvider(env.AI);
  if (!ai.isAvailable()) {
    return json({ error: "Conversation summaries are not configured" }, 503);
  }
  const transcript = prepareConversationSummaryTranscript(messages);
  if (!transcript.length) {
    return json({ error: "لا توجد رسائل نصية كافية لتلخيصها." }, 422);
  }
  try {
    const result = await ai.run("@cf/qwen/qwen3.8-27b", {
      messages: buildConversationSummaryMessages(transcript, conversationType),
      max_tokens: 380,
      temperature: 0.2
    });
    const summary = extractConversationSummaryText(result);
    if (!summary) return json({ error: "تعذر إنشاء ملخص واضح. حاول مرة أخرى." }, 502);
    return json({
      summary,
      messageCount: transcript.length,
      generatedAt: new Date().toISOString(),
      scope: "latest_available_messages"
    });
  } catch (error) {
    console.error("Conversation summary inference failed:", error?.name || "Error");
    return json({ error: "تعذر إنشاء ملخص المحادثة حاليًا. حاول مرة أخرى." }, 502);
  }
}

export default {
  async scheduled(_controller, env) {
    env = { ...env, DB: createDatabaseProvider(env.DB) };
    // Each cleanup is isolated: a transient failure must not block other jobs.
    await runScheduledTasks([
      {
        name: "Revoked session cleanup",
        successMessage: "Revoked session cleanup:",
        failureMessage: "Revoked session cleanup failed:",
        run: () => cleanupExpiredRevokedSessions(env)
      },
      {
        name: "Rate limit cleanup",
        successMessage: "Rate limit cleanup:",
        failureMessage: "Rate limit cleanup failed:",
        run: () => cleanupExpiredRateLimits(env)
      },
      {
        name: "Media expiration cleanup",
        successMessage: "Media expiration cleanup:",
        failureMessage: "Media expiration cleanup failed:",
        run: () => cleanupExpiredMedia(env)
      },
      {
        name: "Expired multipart session cleanup",
        successMessage: "Expired multipart session cleanup:",
        failureMessage: "Expired multipart session cleanup failed:",
        run: () => cleanupExpiredUploadSessions(env)
      },
      {
        name: "Ephemeral message cleanup",
        successMessage: "Ephemeral message cleanup:",
        failureMessage: "Ephemeral message cleanup failed:",
        run: () => cleanupExpiredEphemeralMessages(env)
      },
      {
        name: "Mobile diagnostics retention cleanup",
        successMessage: "Mobile diagnostics retention cleanup:",
        failureMessage: "Mobile diagnostics retention cleanup failed:",
        run: () => cleanupExpiredMobileDiagnostics(env)
      },
      {
        name: "BARQ Admin background monitoring",
        successMessage: "BARQ Admin background monitoring:",
        failureMessage: "BARQ Admin background monitoring failed:",
        run: async () => {
          const { runSharedAdminScheduled } = await import("../../admin/shared_runtime.js");
          await runSharedAdminScheduled(_controller, env);
        }
      }
    ]);
  },
  async queue(batch, env) {
    try {
      const { handleSharedAdminQueue } = await import("../../admin/shared_runtime.js");
      const handled = await handleSharedAdminQueue(batch, env);
      if (!handled) throw new Error("unrecognized_queue");
    } catch (error) {
      console.error("BARQ Admin queue handler failed:", error?.name || "Error");
      throw error;
    }
  },
  async fetch(request, env, ctx) {
    env = { ...env, DB: createDatabaseProvider(env.DB) };
    const requestPath = new URL(request.url).pathname;
    if (requestPath === "/admin" || requestPath.startsWith("/admin/")) {
      try {
        const { handleSharedAdminRequest } = await import("../../admin/shared_runtime.js");
        const adminResponse = await handleSharedAdminRequest(request, env);
        if (adminResponse) return adminResponse;
      } catch (error) {
        console.error("BARQ Admin shared route failed:", error?.name || "Error");
        return json({ error: "Admin service unavailable" }, 503);
      }
    }
    if (request.method === "OPTIONS") {
      return new Response(null, {
        headers: { ...corsHeaders, "X-Request-Id": crypto.randomUUID() }
      });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = request.method;

    // Reject oversized request targets and unsupported HTTP verbs before
    // database access or route processing.
    if (url.href.length > 8192) {
      return json({ error: "Request URL is too long" }, 414);
    }
    if (!["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].includes(method)) {
      return new Response(JSON.stringify({ error: "Method not allowed" }), {
        status: 405,
        headers: { ...corsHeaders, "Allow": "GET, HEAD, POST, PUT, PATCH, DELETE", "X-Request-Id": crypto.randomUUID() }
      });
    }

    try {
      // Liveness is intentionally independent of D1 and secrets so platform
      // probes can distinguish a running Worker from a ready API instance.
      if (method === "GET" && path === "/health/live") {
        return json({ status: "alive", service: "barq-api" });
      }

      // Readiness performs a read-only D1 probe. It never creates tables,
      // applies migrations, or mutates production data.
      if (method === "GET" && path === "/health/ready") {
        if (!env.DB || !env.JWT_SECRET) {
          return json({ status: "not_ready" }, 503);
        }
        try {
          const probe = await env.DB.prepare("SELECT 1 AS ok").first();
          if (Number(probe?.ok) !== 1) {
            return json({ status: "not_ready" }, 503);
          }
        } catch { 
          console.error("Readiness database probe failed");
          return json({ status: "not_ready" }, 503);
        }
        return json({ status: "ready", service: "barq-api" });
      }

      if (!env.DB || !env.JWT_SECRET) {
        return json(
          { error: "Server configuration is incomplete" },
          500
        );
      }

      // API status
      if (method === "GET" && path === "/") {
        return json({ name: "Siraj API", status: "ready" });
      }

      // Register
      if (method === "POST" && path === "/api/register") {
        const body = await readJsonRequestLimited(request);

        const displayName = String(body.displayName || body.name || body.display_name || "").trim();
        let username = String(body.username || body.userName || "").trim().toLowerCase();
        const password = String(body.password || "");
        let phone = normalizeInternationalPhone(body.phone);
        if (!displayName || !phone || !password) {
          return json({
            error: "Display name, international phone number and password are required"
          }, 400);
        }

        if (username && !/^[a-zA-Z0-9_.]{3,30}$/.test(username)) {
          return json({
            error: "Username must be 3-30 characters: letters, numbers, _ or ."
          }, 400);
        }

        if (password.length < 8 || password.length > 128) {
          return json({
            error: "Password must be 8-128 characters"
          }, 400);
        }

        // Registration uses an international E.164 phone as the primary account
        // identifier. National/local formatting must be normalized by the client
        // using the selected country code before reaching this endpoint.
        if (!/^\+[1-9][0-9]{7,14}$/.test(phone)) {
          return json({ error: "Enter a valid international phone number including its country code" }, 400);
        }
        if (await phoneAlreadyInUse(env, phone)) {
          return json({ error: "Phone number is already registered" }, 409);
        }
        // Apply independent, privacy-preserving registration limits before password hashing.
        // The phone identifier is hashed inside consumeLoginAttempt; the raw number is not stored
        // in the rate-limit table. A per-phone bucket also protects deployments where the
        // trusted Cloudflare client-IP header is unavailable.
        if (!(await consumeLoginAttempt(env, "register-phone", phone, 5))) {
          return new Response(JSON.stringify({
            error: "Too many registration attempts for this number. Please try again in 15 minutes."
          }), {
            status: 429,
            headers: { ...corsHeaders, "Retry-After": "900" }
          });
        }

        // Cloudflare's connecting-IP header is trusted at the Worker edge. Never put all
        // users into one shared "unknown" bucket when the header is absent. Keep this network
        // ceiling generous for carrier-grade NAT and shared household/mobile connections.
        const registrationIp = request.headers.get("CF-Connecting-IP");
        if (registrationIp && registrationIp.trim() &&
            !(await consumeLoginAttempt(env, "register-client", registrationIp, 20))) {
          return new Response(JSON.stringify({
            error: "Too many registration attempts from this network. Please try again in 15 minutes."
          }), {
            status: 429,
            headers: { ...corsHeaders, "Retry-After": "900" }
          });
        }

        // Usernames are optional and secondary. Generate a private handle when
        // the user chooses not to create one; phone remains the login identifier.
        if (!username) username = "barq" + randomHex(6).toLowerCase();

        const id = crypto.randomUUID();
        const salt = base64url(
          crypto.getRandomValues(new Uint8Array(16))
        );

        const passwordHash = await hashPassword(password, salt);

        const deviceId = String(body.deviceId || "");
        const deviceName = String(body.deviceName || "جهاز غير معروف").slice(0, 80);
        if (deviceId && !/^[a-f0-9-]{36}$/i.test(deviceId)) {
          return json({ error: "معرّف الجهاز غير صالح. حدّث التطبيق وحاول مجددًا." }, 400);
        }
        const recovery = await generateRecoveryCode();
        const createdAt = Math.floor(Date.now() / 1000);
        const registrationStatements = [
          (() => {
            const phoneConflict = phone ? phoneConflictCondition("phone", phone) : { sql: "0", bindings: [] };
            return env.DB.prepare(`INSERT INTO users
              (id, username, display_name, password_hash, password_salt, phone)
              SELECT ?, ?, ?, ?, ?, ?
              WHERE NOT EXISTS (
                SELECT 1 FROM users WHERE ${phoneConflict.sql}
              )`).bind(id, username, displayName, passwordHash, salt, phone || null,
                ...phoneConflict.bindings);
          })(),
          env.DB.prepare(`INSERT INTO recovery_codes
            (user_id, code_hash, code_salt, expires_at, consumed_at, created_at)
            SELECT ?, ?, ?, ?, NULL, ?
            WHERE EXISTS (SELECT 1 FROM users WHERE id = ?)`)
            .bind(id, recovery.codeHash, recovery.salt, createdAt + RECOVERY_CODE_TTL_SECONDS, createdAt, id)
        ];
        const registrationResults = await env.DB.batch(registrationStatements);
        if (Number(registrationResults?.[0]?.meta?.changes || 0) !== 1) {
          return json({ error: phone ? "Phone number is already registered" : "Unable to create account" }, 409);
        }

        const user = {
          id,
          username,
          display_name: displayName,
          phone
        };

        const recoveryCode = recovery.code;
        const sessionVersion = await getSessionVersion(env, id);
        if (deviceId) await registerDeviceSession(env, id, deviceId, deviceName);
        const token = await signToken(user, env.JWT_SECRET, sessionVersion, deviceId || null);

        return json({
          user: cleanUser(user),
          token,
          recoveryCode
        }, 201);
      }


      // Recover an account with its one-time recovery code (no SMS/email dependency).
      if (method === "POST" && path === "/api/password/recover") {
        const body = await readJsonRequestLimited(request);
        const identifier = String(body.identifier || body.username || body.phone || "").trim();
        const recoveryCode = String(body.recoveryCode || "").replace(/[\s-]/g, "").toUpperCase();
        const newPassword = String(body.newPassword || "");
        if (!identifier || !/^[A-F0-9]{40}$/.test(recoveryCode)) {
          return json({ error: "تعذر استرداد الحساب. تحقق من البيانات وحاول مجددًا." }, 400);
        }
        if (newPassword.length < 8 || newPassword.length > 128) {
          return json({ error: "كلمة المرور يجب أن تكون بين 8 و128 حرفًا" }, 400);
        }
        // Recovery codes are the additional proof for high-risk account recovery.
        // Keep per-identifier throttling even without edge metadata, but never place
        // every user into one shared "unknown" network bucket.
        const clientIp = request.headers.get("CF-Connecting-IP");
        const [identifierAllowed, clientAllowed] = await Promise.all([
          consumeRecoveryAttempt(env, "identifier", identifier, 5),
          clientIp && clientIp.trim()
            ? consumeRecoveryAttempt(env, "client", clientIp, 20)
            : Promise.resolve(true)
        ]);
        if (!identifierAllowed || !clientAllowed) {
          return json({ error: "محاولات كثيرة. انتظر 15 دقيقة ثم حاول مجددًا." }, 429);
        }

        const variants = phoneVariants(identifier);
        const suffixes = [...new Set(variants.filter(value => value.length >= 9).map(value => value.slice(-9)))];
        const normalizedPhone = normalizedPhoneSql("phone");
        const phoneClauses = [];
        const bindings = [identifier.toLowerCase(), identifier];
        if (variants.length) {
          phoneClauses.push(`${normalizedPhone} IN (${variants.map(() => "?").join(", ")})`);
          bindings.push(...variants);
        }
        if (suffixes.length) {
          phoneClauses.push(`substr(${normalizedPhone}, -9) IN (${suffixes.map(() => "?").join(", ")})`);
          bindings.push(...suffixes);
        }
        const phoneLookup = phoneClauses.length ? " OR " + phoneClauses.join(" OR ") : "";
        const user = await env.DB.prepare(
          `SELECT id FROM users WHERE username = ? OR phone = ?${phoneLookup} LIMIT 1`
        ).bind(...bindings).first();
        if (!user) {
          return json({ error: "تعذر استرداد الحساب. تحقق من البيانات وحاول مجددًا." }, 400);
        }

        if (!(await consumeRecoveryAttempt(env, "account", user.id))) {
          return json({ error: "محاولات كثيرة. انتظر 15 دقيقة ثم حاول مجددًا." }, 429);
        }
        const stored = await env.DB.prepare(
          "SELECT code_hash, code_salt, consumed_at, expires_at FROM recovery_codes WHERE user_id = ?"
        ).bind(user.id).first();
        if (!stored || (stored.consumed_at !== null && stored.consumed_at !== undefined)) {
          return json({ error: "تعذر استرداد الحساب. تحقق من البيانات وحاول مجددًا." }, 400);
        }

        const suppliedHash = await sha256Hex(stored.code_salt + ":" + recoveryCode);
        const now = Math.floor(Date.now() / 1000);
        if (!constantTimeHexEqual(suppliedHash, stored.code_hash) ||
            stored.expires_at === null || stored.expires_at === undefined ||
            Number(stored.expires_at) <= now) {
          return json({ error: "تعذر استرداد الحساب. تحقق من البيانات وحاول مجددًا." }, 400);
        }

        const newSalt = base64url(crypto.getRandomValues(new Uint8Array(16)));
        const newHash = await hashPassword(newPassword, newSalt);
        await ensureAccountSecurity(env);
        await env.DB.prepare(
          "INSERT OR IGNORE INTO account_security (user_id, session_version) VALUES (?, 0)"
        ).bind(user.id).run();

        const results = await env.DB.batch([
          env.DB.prepare(
            "UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ? AND EXISTS (SELECT 1 FROM recovery_codes WHERE user_id = ? AND code_hash = ? AND consumed_at IS NULL AND expires_at > ?)"
          ).bind(newHash, newSalt, user.id, user.id, stored.code_hash, now),
          env.DB.prepare(
            "UPDATE recovery_codes SET consumed_at = ? WHERE user_id = ? AND code_hash = ? AND consumed_at IS NULL AND expires_at > ?"
          ).bind(now, user.id, stored.code_hash, now),
          env.DB.prepare(
            "UPDATE account_security SET session_version = session_version + 1, updated_at = CURRENT_TIMESTAMP WHERE user_id = ? AND EXISTS (SELECT 1 FROM recovery_codes WHERE user_id = ? AND code_hash = ? AND consumed_at = ?)"
          ).bind(user.id, user.id, stored.code_hash, now)
        ]);
        if (Number(results?.[0]?.meta?.changes || 0) !== 1 ||
            Number(results?.[1]?.meta?.changes || 0) !== 1 ||
            Number(results?.[2]?.meta?.changes || 0) !== 1) {
          return json({ error: "تعذر استرداد الحساب. تحقق من البيانات وحاول مجددًا." }, 400);
        }
        return json({ message: "تم تحديث كلمة المرور وإبطال الجلسات السابقة. سجّل الدخول من جديد." });
      }

      // Login
      if (method === "POST" && path === "/api/login") {
        const body = await readJsonRequestLimited(request);

        const username = String(body.username || "").trim().toLowerCase();
        const password = String(body.password || "");
        const deviceId = String(body.deviceId || "");
        const deviceName = String(body.deviceName || "جهاز غير معروف").slice(0, 80);
        if (deviceId && !/^[a-f0-9-]{36}$/i.test(deviceId)) {
          return json({ error: "معرّف الجهاز غير صالح. حدّث التطبيق وحاول مجددًا." }, 400);
        }

        // Apply independent per-identifier and per-client limits. The identifier
        // bucket prevents IP rotation from bypassing protection; the IP bucket
        // limits bursts across many account names from one client.
        // Limit attempts against each account identifier to slow password guessing.
        // Network limits are applied only when the trusted edge IP exists; a shared
        // "unknown" bucket would otherwise block unrelated users globally.
        const clientIp = request.headers.get("CF-Connecting-IP");
        // Canonicalize phone identifiers so local, international, and formatted
        // versions of the same number share one account-level rate-limit bucket.
        const phoneIdentifierVariants = phoneVariants(username);
        const rateLimitIdentifier = phoneIdentifierVariants.length
          ? phoneIdentifierVariants.sort((a, b) => a.length - b.length)[0]
          : username;
        const [identifierAllowed, clientAllowed] = await Promise.all([
          consumeLoginAttempt(env, "identifier", rateLimitIdentifier, 10),
          clientIp && clientIp.trim()
            ? consumeLoginAttempt(env, "client", clientIp, 40)
            : Promise.resolve(true)
        ]);
        if (!identifierAllowed || !clientAllowed) {
          return new Response(JSON.stringify({
            error: "Too many login attempts. Please try again in 15 minutes."
          }), {
            status: 429,
            headers: { ...corsHeaders, "Retry-After": "900" }
          });
        }

        // Match phone identifiers across Yemen local/international formats,
        // while retaining exact username lookup.
        const phoneConflict = phoneConflictCondition("phone", username);
        const user = await env.DB.prepare(
          `SELECT * FROM users
           WHERE username = ? OR phone = ? OR ${phoneConflict.sql}
           LIMIT 1`
        ).bind(username, username, ...phoneConflict.bindings).first();

        if (
          !user ||
          await hashPassword(password, user.password_salt) !== user.password_hash
        ) {
          return json({
            error: "Incorrect username or password"
          }, 401);
        }

        const sessionVersion = await getSessionVersion(env, user.id);
        const isNewDevice = deviceId
          ? await registerDeviceSession(env, user.id, deviceId, deviceName)
          : false;
        const token = await signToken(user, env.JWT_SECRET, sessionVersion, deviceId || null);

        return json({
          user: cleanUser(user),
          token,
          isNewDevice
        });
      }

      // Authentication required below this point
      const currentUser = await authenticate(request, env);

      if (!currentUser) {
        return json({ error: "Unauthorized" }, 401);
      }

      if (method === "POST" && path === "/api/diagnostics/mobile") {
        let payload;
        try {
          payload = await readJsonRequestLimited(request, 16 * 1024);
        } catch {
          return json({ error: "Invalid diagnostic payload" }, 400);
        }
        const validated = validateMobileDiagnosticBatch(payload);
        if (!validated.ok) return json({ error: "Invalid diagnostic payload" }, 400);
        const recent = await env.DB.prepare(
          "SELECT COUNT(*) AS total FROM barq_mobile_diagnostics WHERE user_id = ? AND received_at >= datetime('now', '-1 minute')"
        ).bind(currentUser.sub).first();
        if (Number(recent?.total || 0) >= 100) return json({ error: "Diagnostic upload rate limit reached" }, 429);
        let stored = 0;
        for (const event of validated.events) {
          const result = await env.DB.prepare(`
            INSERT OR IGNORE INTO barq_mobile_diagnostics
              (user_id, event_id, category, area, error_type, app_version, occurred_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
          `).bind(currentUser.sub, event.eventId, event.category, event.area, event.errorType, event.appVersion, event.occurredAt).run();
          stored += Number(result?.meta?.changes || 0);
        }
        return json({ accepted: stored });
      }

      // Optional visual identity packages are small, versioned JSON bundles.
      // They are delivered only to authenticated accounts and do not touch production assets.
      if (method === "GET" && path.startsWith("/api/identity-packages/")) {
        const identity = path.slice("/api/identity-packages/".length);
        const packages = {
          purpleShadow: {
            identity: "purpleShadow",
            version: "1.0.0",
            palette: {
              primary: "#9B75F5", secondary: "#D0B7FF", background: "#0B0812",
              surface: "#191326", text: "#F8F4FF", mutedText: "#BDB3CC",
              onPrimary: "#160D25", onSecondary: "#21152C", border: "#7A55C7",
              glow: "#9B35FF", tagline: "قوة في التفاصيل", motif: "diamond_outlined"
            }
          },
          skyJewel: {
            identity: "skyJewel",
            version: "1.0.0",
            palette: {
              primary: "#A9E8FF", secondary: "#398DFF", background: "#06111D",
              surface: "#10243B", text: "#F2FBFF", mutedText: "#B7D0DD",
              onPrimary: "#06202B", onSecondary: "#FFFFFF", border: "#58C8E8",
              glow: "#6ECFFF", tagline: "صفاء يلامس النجوم", motif: "diamond"
            }
          }
        };
        const bundle = packages[identity];
        if (!bundle) return json({ error: "Identity package not found" }, 404);
        return json(bundle);
      }

      // Media recipient authorization also observes user blocks before upload sessions are created.
      if (path === "/api/media/uploads" || path.startsWith("/api/media/uploads/")) {
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS blocked_users (
            blocker_id TEXT NOT NULL, blocked_id TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (blocker_id, blocked_id), CHECK (blocker_id <> blocked_id),
            FOREIGN KEY (blocker_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (blocked_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
      }
      // Resumable chat media uploads are isolated behind authenticated session routes.
      const resumableMediaResponse = await handleResumableMediaUpload(request, env, currentUser, url, path, method, sendSirajPush);
      if (resumableMediaResponse) return resumableMediaResponse;

      // Permanently delete the authenticated account only after an explicit username confirmation.
      // Media objects are first queued for the existing storage-cleanup worker; access rows are
      // removed in the same D1 batch so the deleted account cannot continue reading them.
      if (method === "DELETE" && path === "/api/account") {
        const body = await readJsonRequestLimited(request);
        const account = await env.DB.prepare(
          "SELECT id, username FROM users WHERE id = ?"
        ).bind(currentUser.sub).first();
        if (!account) return json({ error: "Account not found" }, 404);
        const confirmation = String(body?.confirmUsername || "").trim();
        if (!confirmation || confirmation.toLowerCase() !== String(account.username || "").toLowerCase()) {
          return json({ error: "Username confirmation does not match this account" }, 403);
        }

        const tableRows = await env.DB.prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table'"
        ).all();
        const tables = new Set((tableRows.results || []).map(row => row.name));
        const has = name => tables.has(name);
        const objectKeys = new Set();
        const collectKeys = async (sql, ...values) => {
          const rows = await env.DB.prepare(sql).bind(...values).all();
          for (const row of rows.results || []) {
            const key = String(row.object_key || "").trim();
            if (key && key.length <= 512 && !key.startsWith("/") &&
                !key.split("/").some(part => !part || part === "." || part === "..")) {
              objectKeys.add(key);
            }
          }
        };

        if (has("media_access")) {
          await collectKeys("SELECT object_key FROM media_access WHERE owner_id = ?", currentUser.sub);
        }
        if (has("profile_photos")) {
          await collectKeys("SELECT object_key FROM profile_photos WHERE user_id = ?", currentUser.sub);
        }
        if (has("private_memory_media")) {
          await collectKeys("SELECT object_key FROM private_memory_media WHERE owner_id = ?", currentUser.sub);
        }
        if (has("status_media") && has("status_posts")) {
          await collectKeys(
            "SELECT sm.object_key FROM status_media sm JOIN status_posts sp ON sp.id = sm.status_id WHERE sp.user_id = ?",
            currentUser.sub
          );
        }
        if (has("status_audio_replies")) {
          await collectKeys("SELECT object_key FROM status_audio_replies WHERE user_id = ?", currentUser.sub);
        }

        // Abort any unfinished multipart uploads before deleting their owning session rows.
        if (has("media_upload_sessions")) {
          await env.DB.prepare(
            "UPDATE media_upload_sessions SET expires_at = ? WHERE owner_id = ? AND state IN ('uploading', 'completing', 'failed')"
          ).bind(new Date(Date.now() - 1000).toISOString(), currentUser.sub).run();
          try {
            for (let attempt = 0; attempt < 4; attempt++) {
              const cleaned = await cleanupExpiredUploadSessions(env);
              if (!cleaned.checked || cleaned.checked < 50) break;
            }
          } catch (error) {
            console.error("Account deletion could not safely abort pending media uploads:", error?.name || "Error");
            return json({ error: "Pending media uploads could not be safely closed. Please retry account deletion." }, 503);
          }
        }

        if (!has("media_expirations")) {
          await env.DB.prepare(
            "CREATE TABLE IF NOT EXISTS media_expirations (object_key TEXT PRIMARY KEY, expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"
          ).run();
        }
        const statements = [];
        const add = (table, sql, ...values) => {
          if (has(table)) statements.push(env.DB.prepare(sql).bind(...values));
        };
        const cleanupAt = new Date(Date.now() - 1000).toISOString();
        for (const key of objectKeys) {
          statements.push(env.DB.prepare(
            "INSERT INTO media_expirations (object_key, expires_at) VALUES (?, ?) ON CONFLICT(object_key) DO UPDATE SET expires_at = excluded.expires_at"
          ).bind(key, cleanupAt));
        }

        // Preserve groups that still have members by transferring ownership before the account is removed.
        if (has("chat_groups") && has("group_members")) {
          statements.push(env.DB.prepare(
            "UPDATE chat_groups SET owner_id = (SELECT gm.user_id FROM group_members gm WHERE gm.group_id = chat_groups.id AND gm.user_id <> ? ORDER BY gm.joined_at ASC LIMIT 1) WHERE owner_id = ? AND EXISTS (SELECT 1 FROM group_members gm WHERE gm.group_id = chat_groups.id AND gm.user_id <> ?)"
          ).bind(currentUser.sub, currentUser.sub, currentUser.sub));
        }

        // Remove user-authored and user-received content before deleting the user row.
        add("group_hidden_messages", "DELETE FROM group_hidden_messages WHERE user_id = ?", currentUser.sub);
        add("hidden_private_messages", "DELETE FROM hidden_private_messages WHERE user_id = ?", currentUser.sub);
        add("hidden_ephemeral_messages", "DELETE FROM hidden_ephemeral_messages WHERE user_id = ?", currentUser.sub);
        add("message_reactions", "DELETE FROM message_reactions WHERE user_id = ?", currentUser.sub);
        add("pinned_messages", "DELETE FROM pinned_messages WHERE pinned_by = ?", currentUser.sub);
        add("status_reactions", "DELETE FROM status_reactions WHERE user_id = ?", currentUser.sub);
        add("status_replies", "DELETE FROM status_replies WHERE user_id = ?", currentUser.sub);
        add("status_views", "DELETE FROM status_views WHERE viewer_id = ?", currentUser.sub);
        add("status_audio_replies", "DELETE FROM status_audio_replies WHERE user_id = ?", currentUser.sub);
        add("private_memory_media", "DELETE FROM private_memory_media WHERE owner_id = ?", currentUser.sub);
        add("messages", "DELETE FROM messages WHERE sender_id = ? OR receiver_id = ?", currentUser.sub, currentUser.sub);
        add("ephemeral_messages", "DELETE FROM ephemeral_messages WHERE sender_id = ? OR receiver_id = ?", currentUser.sub, currentUser.sub);
        add("group_messages", "DELETE FROM group_messages WHERE sender_id = ?", currentUser.sub);
        add("group_message_reads", "DELETE FROM group_message_reads WHERE user_id = ?", currentUser.sub);
        add("group_invites", "DELETE FROM group_invites WHERE created_by = ?", currentUser.sub);
        add("group_member_roles", "DELETE FROM group_member_roles WHERE user_id = ?", currentUser.sub);
        add("group_members", "DELETE FROM group_members WHERE user_id = ?", currentUser.sub);
        add("chat_groups", "DELETE FROM chat_groups WHERE owner_id = ?", currentUser.sub);
        add("friendships", "DELETE FROM friendships WHERE user_id = ? OR friend_id = ?", currentUser.sub, currentUser.sub);
        add("private_conversation_state", "DELETE FROM private_conversation_state WHERE user_id = ? OR peer_id = ?", currentUser.sub, currentUser.sub);
        add("blocked_users", "DELETE FROM blocked_users WHERE blocker_id = ? OR blocked_id = ?", currentUser.sub, currentUser.sub);
        add("status_posts", "DELETE FROM status_posts WHERE user_id = ?", currentUser.sub);
        add("private_memories", "DELETE FROM private_memories WHERE owner_id = ?", currentUser.sub);
        add("profile_photos", "DELETE FROM profile_photos WHERE user_id = ?", currentUser.sub);
        add("device_tokens", "DELETE FROM device_tokens WHERE user_id = ?", currentUser.sub);
        add("notification_preferences", "DELETE FROM notification_preferences WHERE user_id = ?", currentUser.sub);
        add("transcription_rate_limits", "DELETE FROM transcription_rate_limits WHERE user_id = ?", currentUser.sub);
        add("user_privacy", "DELETE FROM user_privacy WHERE user_id = ?", currentUser.sub);
        add("account_security", "DELETE FROM account_security WHERE user_id = ?", currentUser.sub);
        add("recovery_codes", "DELETE FROM recovery_codes WHERE user_id = ?", currentUser.sub);
        add("revoked_sessions", "DELETE FROM revoked_sessions WHERE user_id = ?", currentUser.sub);
        add("media_upload_sessions", "DELETE FROM media_upload_sessions WHERE owner_id = ?", currentUser.sub);
        add("media_access", "UPDATE media_access SET recipient_id = NULL WHERE recipient_id = ? AND owner_id <> ?", currentUser.sub, currentUser.sub);
        add("media_access", "DELETE FROM media_access WHERE owner_id = ?", currentUser.sub);
        add("users", "DELETE FROM users WHERE id = ?", currentUser.sub);

        try {
          if (statements.length) await env.DB.batch(statements);
        } catch (error) {
          console.error("Account deletion D1 transaction failed:", error?.name || "Error");
          return json({ error: "Account data could not be deleted safely. No success was reported; please retry." }, 503);
        }
        return json({ message: "Account deleted", mediaCleanupQueued: objectKeys.size });
      }

      // Revoke only this bearer token; other device sessions remain valid.
      if (method === "POST" && path === "/api/logout") {
        const authHeader = request.headers.get("Authorization") || "";
        const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
        if (!bearerToken) return json({ error: "Unauthorized" }, 401);
        await ensureAccountSecurity(env);
        await env.DB.prepare(
          "INSERT OR IGNORE INTO revoked_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)"
        ).bind(await sha256Hex(bearerToken), currentUser.sub, currentUser.exp).run();
        return json({ message: "تم تسجيل الخروج من هذا الجهاز." });
      }

      // Revoke every active session after password re-authentication.
      // This protects an account if a device is lost or the user suspects takeover.
      if (method === "POST" && path === "/api/security/logout-all") {
        const body = await readJsonRequestLimited(request);
        const password = String(body.password || "");
        if (password.length < 8 || password.length > 128) {
          return json({ error: "أدخل كلمة المرور الحالية لتأكيد تسجيل الخروج من جميع الأجهزة." }, 400);
        }
        const clientIp = request.headers.get("CF-Connecting-IP");
        const [accountAllowed, networkAllowed] = await Promise.all([
          consumeLoginAttempt(env, "security-logout-all", currentUser.sub, 5),
          clientIp && clientIp.trim()
            ? consumeLoginAttempt(env, "security-logout-all-network", clientIp, 20)
            : Promise.resolve(true)
        ]);
        if (!accountAllowed || !networkAllowed) {
          return new Response(JSON.stringify({
            error: "محاولات كثيرة. انتظر 15 دقيقة ثم حاول مجددًا."
          }), {
            status: 429,
            headers: { ...corsHeaders, "Retry-After": "900" }
          });
        }
        const credentials = await env.DB.prepare(
          "SELECT password_hash, password_salt FROM users WHERE id = ?"
        ).bind(currentUser.sub).first();
        if (!credentials ||
            await hashPassword(password, credentials.password_salt) !== credentials.password_hash) {
          return json({ error: "كلمة المرور غير صحيحة." }, 401);
        }
        await ensureAccountSecurity(env);
        const result = await env.DB.prepare(
          "UPDATE account_security SET session_version = session_version + 1, updated_at = CURRENT_TIMESTAMP WHERE user_id = ?"
        ).bind(currentUser.sub).run();
        if (Number(result?.meta?.changes || 0) !== 1) {
          return json({ error: "تعذر إنهاء الجلسات بأمان. حاول مجددًا." }, 503);
        }
        return json({ message: "تم تسجيل الخروج من جميع الأجهزة. سجّل الدخول مجددًا على هذا الجهاز." });
      }

      // List active device sessions without exposing installation identifiers.
      if (method === "GET" && path === "/api/security/devices") {
        await ensureDeviceSessions(env);
        const result = await env.DB.prepare(
          "SELECT device_id AS deviceId, device_name AS deviceName, first_seen_at AS firstSeenAt, last_seen_at AS lastSeenAt, device_id = ? AS isCurrent FROM device_sessions WHERE user_id = ? AND revoked_at IS NULL ORDER BY last_seen_at DESC LIMIT 20"
        ).bind(String(currentUser.did || ""), currentUser.sub).all();
        return json({ devices: result?.results || [] });
      }

      // Revoke one device session. The current device may also revoke itself.
      if (method === "DELETE" && path.startsWith("/api/security/devices/")) {
        const targetDeviceId = decodeURIComponent(path.slice("/api/security/devices/".length));
        if (!/^[a-f0-9-]{36}$/i.test(targetDeviceId)) {
          return json({ error: "معرّف الجهاز غير صالح." }, 400);
        }
        await ensureDeviceSessions(env);
        const result = await env.DB.prepare(
          "UPDATE device_sessions SET revoked_at = CURRENT_TIMESTAMP WHERE user_id = ? AND device_id = ? AND revoked_at IS NULL"
        ).bind(currentUser.sub, targetDeviceId).run();
        if (Number(result?.meta?.changes || 0) !== 1) {
          return json({ error: "الجهاز غير موجود أو تم إنهاء جلسته." }, 404);
        }
        return json({ message: "تم إنهاء جلسة الجهاز." });
      }

      // Private memories are isolated by owner_id; saved message text is copied
      // into the private vault and does not depend on the source chat remaining.
      if (path === "/api/private-memories" || path.startsWith("/api/private-memories/")) {
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS private_memories (
            id TEXT PRIMARY KEY,
            owner_id TEXT NOT NULL,
            title TEXT NOT NULL DEFAULT '',
            content TEXT NOT NULL,
            source_type TEXT NOT NULL DEFAULT 'text' CHECK (source_type IN ('text', 'message')),
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        await env.DB.prepare(
          "CREATE INDEX IF NOT EXISTS idx_private_memories_owner_updated ON private_memories(owner_id, updated_at DESC)"
        ).run();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS private_memory_media (
            id TEXT PRIMARY KEY,
            memory_id TEXT NOT NULL,
            owner_id TEXT NOT NULL,
            object_key TEXT NOT NULL UNIQUE,
            file_name TEXT NOT NULL,
            content_type TEXT NOT NULL,
            size INTEGER NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (memory_id) REFERENCES private_memories(id) ON DELETE CASCADE,
            FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();

        if (method === "GET" && path === "/api/private-memories") {
          const result = await env.DB.prepare(
            "SELECT id, title, content, source_type AS sourceType, created_at AS createdAt, updated_at AS updatedAt FROM private_memories WHERE owner_id = ? ORDER BY updated_at DESC, created_at DESC LIMIT 200"
          ).bind(currentUser.sub).all();
          const memories = result.results || [];
          const mediaResult = await env.DB.prepare(
            "SELECT id, memory_id AS memoryId, object_key AS attachmentId, file_name AS fileName, content_type AS contentType, size, created_at AS createdAt FROM private_memory_media WHERE owner_id = ? ORDER BY created_at DESC"
          ).bind(currentUser.sub).all();
          const mediaByMemory = new Map();
          for (const media of mediaResult.results || []) {
            const list = mediaByMemory.get(media.memoryId) || [];
            list.push(media);
            mediaByMemory.set(media.memoryId, list);
          }
          for (const memory of memories) memory.media = mediaByMemory.get(memory.id) || [];
          return json({ memories });
        }

        if (method === "POST" && path === "/api/private-memories") {
          const body = await readJsonRequestLimited(request);
          const title = String(body.title || "").trim();
          const content = String(body.content || "").trim();
          const sourceType = body.sourceType === undefined ? "text" : String(body.sourceType);
          if (title.length > 120 || (!content && !title) || content.length > 10000 ||
              !["text", "message"].includes(sourceType)) {
            return json({ error: "Memory title, content, or type is invalid" }, 400);
          }
          const id = crypto.randomUUID();
          await env.DB.prepare(
            "INSERT INTO private_memories (id, owner_id, title, content, source_type) VALUES (?, ?, ?, ?, ?)"
          ).bind(id, currentUser.sub, title, content, sourceType).run();
          const memory = await env.DB.prepare(
            "SELECT id, title, content, source_type AS sourceType, created_at AS createdAt, updated_at AS updatedAt FROM private_memories WHERE id = ? AND owner_id = ?"
          ).bind(id, currentUser.sub).first();
          return json({ memory }, 201);
        }

        const memoryPathPrefix = "/api/private-memories/";
        const memoryPathPart = path.startsWith(memoryPathPrefix) ? path.slice(memoryPathPrefix.length) : "";
        const memoryMediaId = memoryPathPart.endsWith("/media") ? memoryPathPart.slice(0, -6) : "";
        if (memoryMediaId && method === "POST") {
          let memoryId;
          try { memoryId = decodeURIComponent(memoryMediaId); } catch (_) {
            return json({ error: "Invalid memory identifier" }, 400);
          }
          const memory = await env.DB.prepare(
            "SELECT id FROM private_memories WHERE id = ? AND owner_id = ?"
          ).bind(memoryId, currentUser.sub).first();
          if (!memory) return json({ error: "Memory not found" }, 404);
          if (!env.TIGRIS_ACCESS_KEY_ID || !env.TIGRIS_SECRET_ACCESS_KEY) {
            return json({ error: "Media storage credentials are not configured" }, 503);
          }
          const contentType = (request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
          if (!["image/jpeg", "image/png", "image/webp"].includes(contentType)) {
            return json({ error: "Private memory photos must be JPEG, PNG, or WebP" }, 415);
          }
          const maxPhotoBytes = 4 * 1024 * 1024;
          const declaredLength = Number(request.headers.get("Content-Length"));
          if (Number.isFinite(declaredLength) && declaredLength > maxPhotoBytes) {
            return json({ error: "Private memory photo must not exceed 4 MB" }, 413);
          }
          const bytes = await readRequestBodyLimited(request, maxPhotoBytes);
          if (!bytes || !bytes.byteLength) return json({ error: "Photo is empty or exceeds 4 MB" }, 413);
          if (detectProfileImageType(bytes) !== contentType) {
            return json({ error: "Photo content does not match its declared image type" }, 415);
          }
          let suppliedName = "memory-photo";
          try {
            suppliedName = safeFileName(decodeURIComponent(request.headers.get("X-File-Name") || "memory-photo"));
          } catch (_) {
            return json({ error: "Invalid photo filename" }, 400);
          }
          await env.DB.prepare(
            "CREATE TABLE IF NOT EXISTS media_expirations (object_key TEXT PRIMARY KEY, expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"
          ).run();
          const objectKey = currentUser.sub + "/private-memories/" + crypto.randomUUID();
                  const storageUrl = createObjectStorageUrl(env, objectKey);
          const storage = createS3ObjectStorageProvider(env, AwsClient);
          const expiresAt = "9999-12-31T23:59:59.999Z";
          const putResponse = await storage.fetch(storageUrl, {
            method: "PUT",
            headers: {
              "Content-Type": contentType,
              "x-amz-meta-ownerid": currentUser.sub,
              "x-amz-meta-category": "private-memory",
              "x-amz-meta-expiresat": expiresAt
            },
            body: bytes
          });
          if (!putResponse.ok) return json({ error: "Private memory photo upload failed" }, 502);
          const mediaId = crypto.randomUUID();
          try {
            await env.DB.prepare(`
              CREATE TABLE IF NOT EXISTS media_access (
                object_key TEXT PRIMARY KEY,
                owner_id TEXT NOT NULL,
                recipient_id TEXT,
                group_id TEXT,
                file_name TEXT NOT NULL,
                content_type TEXT NOT NULL,
                expires_at TEXT NOT NULL
              )
            `).run();
            const savedRows = await env.DB.batch([
              env.DB.prepare(
                "INSERT INTO private_memory_media (id, memory_id, owner_id, object_key, file_name, content_type, size) VALUES (?, ?, ?, ?, ?, ?, ?)"
              ).bind(mediaId, memoryId, currentUser.sub, objectKey, suppliedName, contentType, bytes.byteLength),
              env.DB.prepare(
                "INSERT INTO media_access (object_key, owner_id, recipient_id, group_id, file_name, content_type, expires_at) VALUES (?, ?, NULL, NULL, ?, ?, ?)"
              ).bind(objectKey, currentUser.sub, suppliedName, contentType, expiresAt)
            ]);
            if (Number(savedRows?.[0]?.meta?.changes || 0) !== 1 ||
                Number(savedRows?.[1]?.meta?.changes || 0) !== 1) {
              await rollbackSparkMediaUpload(env, storage, storageUrl, objectKey);
              return json({ error: "Could not save private memory photo metadata" }, 500);
            }
          } catch (error) {
            await rollbackSparkMediaUpload(env, storage, storageUrl, objectKey);
            throw error;
          }
          return json({
            media: { id: mediaId, memoryId, attachmentId: objectKey, fileName: suppliedName, contentType, size: bytes.byteLength }
          }, 201);
        }

        const memoryIdOnly = memoryPathPart && !memoryPathPart.includes("/") ? memoryPathPart : "";
        const memoryMatch = memoryIdOnly ? [path, memoryIdOnly] : null;
        if (memoryMatch && method === "PATCH") {
          let memoryId;
          try { memoryId = decodeURIComponent(memoryMatch[1]); } catch (_) {
            return json({ error: "Invalid memory identifier" }, 400);
          }
          if (!memoryId || memoryId.length > 128) {
            return json({ error: "Invalid memory identifier" }, 400);
          }
          const body = await readJsonRequestLimited(request);
          const title = String(body.title || "").trim();
          const content = String(body.content || "").trim();
          if (title.length > 120 || (!content && !title) || content.length > 10000) {
            return json({ error: "Memory title or content is invalid" }, 400);
          }
          const updated = await env.DB.prepare(
            "UPDATE private_memories SET title = ?, content = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND owner_id = ?"
          ).bind(title, content, memoryId, currentUser.sub).run();
          if (Number(updated?.meta?.changes || 0) !== 1) {
            return json({ error: "Memory not found" }, 404);
          }
          const memory = await env.DB.prepare(
            "SELECT id, title, content, source_type AS sourceType, created_at AS createdAt, updated_at AS updatedAt FROM private_memories WHERE id = ? AND owner_id = ?"
          ).bind(memoryId, currentUser.sub).first();
          return json({ memory });
        }

        if (memoryMatch && method === "DELETE") {
          let memoryId;
          try { memoryId = decodeURIComponent(memoryMatch[1]); } catch (_) {
            return json({ error: "Invalid memory identifier" }, 400);
          }
          const existing = await env.DB.prepare(
            "SELECT id FROM private_memories WHERE id = ? AND owner_id = ?"
          ).bind(memoryId, currentUser.sub).first();
          if (!existing) return json({ error: "Memory not found" }, 404);
          const attachedMedia = await env.DB.prepare(
            "SELECT object_key FROM private_memory_media WHERE memory_id = ? AND owner_id = ?"
          ).bind(memoryId, currentUser.sub).all();
          const deletionStatements = [];
          if ((attachedMedia.results || []).length) {
            await env.DB.prepare(
              "CREATE TABLE IF NOT EXISTS media_expirations (object_key TEXT PRIMARY KEY, expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"
            ).run();
            const cleanupAt = new Date().toISOString();
            for (const media of attachedMedia.results) {
              deletionStatements.push(
                env.DB.prepare(
                  "INSERT INTO media_expirations (object_key, expires_at) VALUES (?, ?) ON CONFLICT(object_key) DO UPDATE SET expires_at = excluded.expires_at"
                ).bind(media.object_key, cleanupAt),
                env.DB.prepare("DELETE FROM media_access WHERE object_key = ?").bind(media.object_key),
                env.DB.prepare(
                  "DELETE FROM private_memory_media WHERE memory_id = ? AND owner_id = ? AND object_key = ?"
                ).bind(memoryId, currentUser.sub, media.object_key)
              );
            }
          }
          deletionStatements.push(
            env.DB.prepare(
              "DELETE FROM private_memories WHERE id = ? AND owner_id = ?"
            ).bind(memoryId, currentUser.sub)
          );
          const deletionResults = await env.DB.batch(deletionStatements);
          const deleted = deletionResults?.[deletionStatements.length - 1];
          if (Number(deleted?.meta?.changes || 0) !== 1) {
            return json({ error: "Memory not found" }, 404);
          }
          return json({ message: "Memory deleted" });
        }
      }

      // Explicitly requested speech transcription. Audio and transcript are never persisted.
      if (method === "POST" && path === "/api/transcribe") {
        const ai = createAiProvider(env.AI);
        if (!ai.isAvailable()) {
          return json({ error: "Speech transcription is not configured" }, 503);
        }
        const contentType = (request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
        const allowedAudioTypes = new Set(["audio/mpeg", "audio/mp4", "audio/aac", "audio/wav", "audio/ogg", "audio/webm", "audio/x-wav", "audio/3gpp", "audio/amr"]);
        if (!allowedAudioTypes.has(contentType)) {
          return json({ error: "Unsupported audio format" }, 415);
        }
        const declaredLength = Number(request.headers.get("Content-Length"));
        const maxTranscriptionBytes = 2 * 1024 * 1024;
        if (Number.isFinite(declaredLength) && declaredLength > maxTranscriptionBytes) {
          return json({ error: "Audio must not exceed 2 MB for transcription" }, 413);
        }
        const audio = await readRequestBodyLimited(request, maxTranscriptionBytes);
        if (!audio) {
          return json({ error: "Audio must not exceed 2 MB for transcription" }, 413);
        }
        if (!audio.byteLength) {
          return json({ error: "Audio must be between 1 byte and 2 MB" }, 413);
        }

        // Limit each account to 10 inference requests per rolling hour to prevent abuse.
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS transcription_rate_limits (
            user_id TEXT PRIMARY KEY,
            window_started INTEGER NOT NULL,
            attempts INTEGER NOT NULL DEFAULT 0
          )
        `).run();
        const now = Math.floor(Date.now() / 1000);
        const windowStart = now - 3600;
        await env.DB.prepare(
          `INSERT INTO transcription_rate_limits (user_id, window_started, attempts)
           VALUES (?, ?, 1)
           ON CONFLICT(user_id) DO UPDATE SET
             window_started = CASE WHEN transcription_rate_limits.window_started <= ? THEN excluded.window_started ELSE transcription_rate_limits.window_started END,
             attempts = CASE WHEN transcription_rate_limits.window_started <= ? THEN 1 ELSE transcription_rate_limits.attempts + 1 END`
        ).bind(currentUser.sub, now, windowStart, windowStart).run();
        const usage = await env.DB.prepare(
          "SELECT attempts FROM transcription_rate_limits WHERE user_id = ?"
        ).bind(currentUser.sub).first();
        if (Number(usage?.attempts || 0) > 10) {
          return json({ error: "Transcription limit reached. Try again later." }, 429);
        }

        try {
          const result = await ai.run("@cf/openai/whisper", {
            audio: Array.from(new Uint8Array(audio))
          });
          const text = String(result?.text || "").trim();
          if (!text) return json({ error: "No clear speech was detected" }, 422);
          return json({ text });
        } catch (error) {
          console.error("Speech transcription inference failed:", error?.name || "Error");
          return json({ error: "Speech transcription failed. Please try again." }, 502);
        }
      }


      // Directional user blocks; shared group membership and group messages remain unchanged.
      if (path === "/api/blocks" || path.startsWith("/api/blocks/") ||
          path === "/api/messages" || path === "/api/media" || path === "/api/ephemeral-messages" ||
          path === "/api/users/search" || path === "/api/friends" ||
          path.startsWith("/api/profile/photo/") || path === "/api/statuses") {
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS blocked_users (
            blocker_id TEXT NOT NULL,
            blocked_id TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (blocker_id, blocked_id),
            CHECK (blocker_id <> blocked_id),
            FOREIGN KEY (blocker_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (blocked_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
      }
      if (path === "/api/blocks" && method === "GET") {
        const result = await env.DB.prepare(
          "SELECT blocked_id AS userId, created_at AS blockedAt FROM blocked_users WHERE blocker_id = ? ORDER BY created_at DESC"
        ).bind(currentUser.sub).all();
        return json({ blockedUsers: result.results || [] });
      }
      if (path === "/api/blocks" && (method === "POST" || method === "DELETE")) {
        const body = method === "POST" ? await readJsonRequestLimited(request) : {};
        const targetId = String(body.userId || url.searchParams.get("userId") || "").trim();
        if (!targetId || targetId.length > 128 || targetId === currentUser.sub) {
          return json({ error: "Invalid user to block" }, 400);
        }
        const target = await env.DB.prepare("SELECT id FROM users WHERE id = ?").bind(targetId).first();
        if (!target) return json({ error: "User not found" }, 404);
        if (method === "POST") {
          await env.DB.prepare("INSERT OR IGNORE INTO blocked_users (blocker_id, blocked_id) VALUES (?, ?)")
            .bind(currentUser.sub, targetId).run();
          return json({ message: "User blocked", userId: targetId }, 201);
        }
        await env.DB.prepare("DELETE FROM blocked_users WHERE blocker_id = ? AND blocked_id = ?")
          .bind(currentUser.sub, targetId).run();
        return json({ message: "User unblocked", userId: targetId });
      }
      async function isBlockedPair(userA, userB) {
        if (!userA || !userB || userA === userB) return false;
        return Boolean(await env.DB.prepare(
          "SELECT 1 FROM blocked_users WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?) LIMIT 1"
        ).bind(userA, userB, userB, userA).first());
      }

      // Ephemeral private messages are stored only in D1 (never sent to Firebase).
      // The ten-second deletion window starts when the recipient first fetches the message.
      if (path === "/api/ephemeral-messages" && (method === "GET" || method === "POST")) {
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS ephemeral_messages (
            id TEXT PRIMARY KEY,
            sender_id TEXT NOT NULL,
            receiver_id TEXT NOT NULL,
            body TEXT NOT NULL,
            created_at INTEGER NOT NULL DEFAULT (unixepoch()),
            read_at INTEGER,
            delete_at INTEGER,
            FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (receiver_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        await env.DB.prepare(
          "CREATE INDEX IF NOT EXISTS idx_ephemeral_conversation ON ephemeral_messages(sender_id, receiver_id, created_at)"
        ).run();
        await env.DB.prepare(
          "CREATE INDEX IF NOT EXISTS idx_ephemeral_expiration ON ephemeral_messages(delete_at)"
        ).run();
        await env.DB.prepare(
          "DELETE FROM ephemeral_messages WHERE delete_at IS NOT NULL AND delete_at <= unixepoch()"
        ).run();

        if (method === "POST") {
          const body = await readJsonRequestLimited(request);
          const receiverId = String(body.receiverId || "").trim();
          const message = String(body.body || "").trim();
          if (!receiverId || !message) {
            return json({ error: "Receiver and message are required" }, 400);
          }
          if (receiverId === currentUser.sub) {
            return json({ error: "Cannot message yourself" }, 400);
          }
          if (await isBlockedPair(currentUser.sub, receiverId)) return json({ error: "Private communication is unavailable" }, 403);
          if (message.length > 5000) {
            return json({ error: "Message is too long" }, 400);
          }
          const friendship = await env.DB.prepare(
            "SELECT 1 FROM friendships WHERE user_id = ? AND friend_id = ?"
          ).bind(currentUser.sub, receiverId).first();
          if (!friendship) return json({ error: "You can only message friends" }, 403);

          const id = crypto.randomUUID();
          await env.DB.prepare(
            "INSERT INTO ephemeral_messages (id, sender_id, receiver_id, body) VALUES (?, ?, ?, ?)"
          ).bind(id, currentUser.sub, receiverId, message).run();
          // Deliberately no push notification: ephemeral content must not be copied to Firebase.
          return json({ message: "Ephemeral message sent", id }, 201);
        }

        const friendId = (url.searchParams.get("with") || "").trim();
        if (!friendId) return json({ error: "Friend ID is required" }, 400);
        if (await isBlockedPair(currentUser.sub, friendId)) return json({ error: "Private communication is unavailable" }, 403);
        const friendship = await env.DB.prepare(
          "SELECT 1 FROM friendships WHERE user_id = ? AND friend_id = ?"
        ).bind(currentUser.sub, friendId).first();
        if (!friendship) return json({ error: "You can only view chats with friends" }, 403);

        // First retrieval by the recipient is the read event; start the ten-second TTL once.
        await env.DB.prepare(
          `UPDATE ephemeral_messages
           SET read_at = unixepoch(), delete_at = unixepoch() + 10
           WHERE sender_id = ? AND receiver_id = ? AND read_at IS NULL`
        ).bind(friendId, currentUser.sub).run();

        const result = await env.DB.prepare(
          `SELECT id, sender_id, receiver_id, body, created_at, read_at, delete_at
           FROM ephemeral_messages
           WHERE ((sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?))
             AND (delete_at IS NULL OR delete_at > unixepoch())
           ORDER BY created_at ASC, id ASC
           LIMIT 200`
        ).bind(currentUser.sub, friendId, friendId, currentUser.sub).all();
        const messages = result.results || [];
        // Schedule physical D1 deletion for ten seconds after the recipient's first read.
        // Cron cleanup remains a recovery path if the request's background task is interrupted.
        const backgroundScheduler = createBackgroundTaskScheduler(ctx);
        if (ctx && typeof ctx.waitUntil === "function") {
          for (const message of messages) {
            const deleteAt = Number(message.delete_at || 0);
            if (!message.id || !Number.isFinite(deleteAt) || deleteAt <= 0) continue;
            const delay = Math.max(0, deleteAt * 1000 - Date.now());
            backgroundScheduler.schedule(() =>
              new Promise(resolve => setTimeout(resolve, delay))
                .then(() => env.DB.prepare(
                  "DELETE FROM ephemeral_messages WHERE id = ? AND delete_at IS NOT NULL AND delete_at <= unixepoch()"
                ).bind(message.id).run())
                .catch(error => console.error("Ephemeral message deletion task failed:", error?.name || "Error"))
            );
          }
        }
        return json({ messages });
      }

      // Rotate the one-time recovery code after verifying the current password.
      if (method === "POST" && path === "/api/recovery-code") {
        const body = await readJsonRequestLimited(request);
        const password = String(body.password || "");
        const user = await env.DB.prepare(
          "SELECT password_hash, password_salt FROM users WHERE id = ?"
        ).bind(currentUser.sub).first();
        if (!user || !password || await hashPassword(password, user.password_salt) !== user.password_hash) {
          return json({ error: "كلمة المرور الحالية غير صحيحة" }, 401);
        }
        const recovery = await generateRecoveryCode();
        await saveRecoveryCode(env, currentUser.sub, recovery);
        return json({
          recoveryCode: recovery.code,
          message: "احفظ رمز الاسترداد في مكان آمن؛ لن يظهر مرة أخرى."
        });
      }

      // Private profile photos use their own namespace and never enter chat-media expiry.
      const profilePhotoPrefix = "/api/profile/photo/";
      if (path.startsWith(profilePhotoPrefix) && (method === "GET" || method === "POST")) {
        if (!env.TIGRIS_ACCESS_KEY_ID || !env.TIGRIS_SECRET_ACCESS_KEY) {
          return json({ error: "Profile photo storage is not configured" }, 503);
        }
        let targetUserId;
        try {
          targetUserId = decodeURIComponent(path.slice(profilePhotoPrefix.length));
          if (targetUserId === "me") targetUserId = currentUser.sub;
        } catch (_) {
          return json({ error: "Invalid profile identifier" }, 400);
        }
        if (!targetUserId || targetUserId.length > 128) {
          return json({ error: "Invalid profile identifier" }, 400);
        }
        await ensureProfilePhotos(env);

        if (method === "POST") {
          if (targetUserId !== currentUser.sub) return json({ error: "You can only update your own photo" }, 403);
          const contentType = (request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
          if (!["image/jpeg", "image/png", "image/webp"].includes(contentType)) {
            return json({ error: "Use a JPEG, PNG, or WebP image" }, 415);
          }
          const declaredLength = Number(request.headers.get("Content-Length"));
          const maxPhotoBytes = 4 * 1024 * 1024;
          if (Number.isFinite(declaredLength) && declaredLength > maxPhotoBytes) {
            return json({ error: "Profile photo must not exceed 4 MiB" }, 413);
          }
          const bytes = await readRequestBodyLimited(request, maxPhotoBytes);
          if (!bytes || !bytes.length) {
            return json({ error: "Profile photo must be between 1 byte and 4 MiB" }, 413);
          }
          if (detectProfileImageType(bytes) !== contentType) {
            return json({ error: "Image content does not match its declared type" }, 415);
          }
          const previous = await env.DB.prepare(
            "SELECT object_key FROM profile_photos WHERE user_id = ?"
          ).bind(currentUser.sub).first();
          const objectKey = "profiles/" + currentUser.sub + "/" + crypto.randomUUID();
                  const storageUrl = createObjectStorageUrl(env, objectKey);
          const storage = createS3ObjectStorageProvider(env, AwsClient);
          const putResponse = await storage.fetch(storageUrl, {
            method: "PUT",
            headers: {
              "Content-Type": contentType,
              "x-amz-meta-ownerid": currentUser.sub,
              "x-amz-meta-contenttype": contentType
            },
            body: bytes
          });
          if (!putResponse.ok) {
            return json({ error: "Profile photo upload failed", storageStatus: putResponse.status }, 502);
          }
          try {
            await env.DB.prepare(`
              INSERT INTO profile_photos (user_id, object_key, content_type, updated_at)
              VALUES (?, ?, ?, strftime('%Y-%m-%d %H:%M:%f', 'now'))
              ON CONFLICT(user_id) DO UPDATE SET
                object_key = excluded.object_key,
                content_type = excluded.content_type,
                updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now')
            `).bind(currentUser.sub, objectKey, contentType).run();
          } catch (error) {
            try { await storage.fetch(storageUrl, { method: "DELETE" }); } catch (_) {}
            throw error;
          }
          if (previous?.object_key && previous.object_key !== objectKey) {
            try {
              await storage.delete(String(previous.object_key));
            } catch (error) {
              console.error("Previous profile photo cleanup failed:", error?.name || "Error");
            }
          }
          const saved = await env.DB.prepare(
            "SELECT updated_at FROM profile_photos WHERE user_id = ?"
          ).bind(currentUser.sub).first();
          return json({
            photoUrl: "/api/profile/photo/" + encodeURIComponent(currentUser.sub),
            updatedAt: saved?.updated_at || null
          }, 201);
        }

        if (targetUserId !== currentUser.sub) {
          if (await isBlockedPair(currentUser.sub, targetUserId)) return json({ error: "Profile photo access denied" }, 403);
          const friendship = await env.DB.prepare(
            `SELECT 1 FROM friendships
             WHERE (user_id = ? AND friend_id = ?)
                OR (user_id = ? AND friend_id = ?)
             LIMIT 1`
          ).bind(currentUser.sub, targetUserId, targetUserId, currentUser.sub).first();
          if (!friendship) {
            const sharedGroup = await env.DB.prepare(
              `SELECT 1
               FROM group_members mine
               JOIN group_members theirs ON theirs.group_id = mine.group_id
               WHERE mine.user_id = ? AND theirs.user_id = ?
               LIMIT 1`
            ).bind(currentUser.sub, targetUserId).first();
            if (!sharedGroup) {
              // A discoverable public profile may be opened from search or matched
              // phone contacts without a friendship or shared group. Keep private
              // profiles protected by the same searchable preference as discovery.
              await env.DB.prepare(`
                CREATE TABLE IF NOT EXISTS user_privacy (
                  user_id TEXT PRIMARY KEY,
                  searchable INTEGER NOT NULL DEFAULT 1,
                  read_receipts INTEGER NOT NULL DEFAULT 1,
                  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                )
              `).run();
              const privacy = await env.DB.prepare(
                "SELECT searchable FROM user_privacy WHERE user_id = ?"
              ).bind(targetUserId).first();
              if (Number(privacy?.searchable ?? 1) !== 1) {
                return json({ error: "Profile photo access denied" }, 403);
              }
            }
          }
        }
        const photo = await env.DB.prepare(
          "SELECT object_key, content_type, updated_at FROM profile_photos WHERE user_id = ?"
        ).bind(targetUserId).first();
        if (!photo?.object_key) return json({ error: "Profile photo not found" }, 404);
        const objectPath = String(photo.object_key).split("/").map(encodeURIComponent).join("/");
        const storageUrl = createObjectStorageUrl(env, photo.object_key);
        const storage = createS3ObjectStorageProvider(env, AwsClient);
        const stored = await storage.fetch(storageUrl, { method: "GET" });
        if (stored.status === 404) return json({ error: "Profile photo not found" }, 404);
        if (!stored.ok) return json({ error: "Profile photo could not be loaded" }, 502);
        return new Response(await stored.arrayBuffer(), {
          status: 200,
          headers: {
            ...corsHeaders,
            "Content-Type": photo.content_type,
            "Cache-Control": "private, max-age=300",
            "Vary": "Authorization",
            "X-Content-Type-Options": "nosniff"
          }
        });
      }

      // Phone numbers are immutable after registration. Profile edits may only
      // change the display name; ignore legacy clients that still submit body.phone.
      if (method === "POST" && path === "/api/profile") {
        await ensureProfilePhotos(env);
        const body = await readJsonRequestLimited(request);
        const displayName = String(body.displayName || "").trim();
        if (!displayName || displayName.length > 60) {
          return json({ error: "Display name must be 1-60 characters" }, 400);
        }
        const updateResult = await env.DB.prepare(
          "UPDATE users SET display_name = ? WHERE id = ?"
        ).bind(displayName, currentUser.sub).run();
        const user = await env.DB.prepare(
          `SELECT u.id, u.username, u.display_name, u.phone,
                  p.updated_at AS photo_updated_at
           FROM users u LEFT JOIN profile_photos p ON p.user_id = u.id
           WHERE u.id = ?`
        ).bind(currentUser.sub).first();
        if (!user) return json({ error: "User not found" }, 404);
        if (Number(updateResult?.meta?.changes || 0) !== 1) {
          return json({ error: "User not found" }, 404);
        }
        return json({ user: cleanUser(user), message: "Profile updated" });
      }

      // Privacy settings for the authenticated account
      if ((method === "GET" || method === "POST") && path === "/api/privacy") {
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS user_privacy (
            user_id TEXT PRIMARY KEY,
            searchable INTEGER NOT NULL DEFAULT 1,
            read_receipts INTEGER NOT NULL DEFAULT 1,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        if (method === "POST") {
          const body = await readJsonRequestLimited(request);
          const existing = await env.DB.prepare(
            "SELECT searchable, read_receipts FROM user_privacy WHERE user_id = ?"
          ).bind(currentUser.sub).first();
          // Partial updates must never silently turn a disabled privacy option back on.
          const searchable = typeof body.searchable === "boolean"
            ? Number(body.searchable) : Number(existing?.searchable ?? 1);
          const readReceipts = typeof body.readReceipts === "boolean"
            ? Number(body.readReceipts) : Number(existing?.read_receipts ?? 1);
          await env.DB.prepare(`
            INSERT INTO user_privacy (user_id, searchable, read_receipts)
            VALUES (?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET
              searchable = excluded.searchable,
              read_receipts = excluded.read_receipts,
              updated_at = CURRENT_TIMESTAMP
          `).bind(currentUser.sub, searchable, readReceipts).run();
        }
        const settings = await env.DB.prepare(
          "SELECT searchable, read_receipts FROM user_privacy WHERE user_id = ?"
        ).bind(currentUser.sub).first();
        return json({
          privacy: {
            searchable: settings ? settings.searchable === 1 : true,
            readReceipts: settings ? settings.read_receipts === 1 : true
          }
        });
      }

      // Per-account notification preferences (delivery is handled by the push service).
      if ((method === "GET" || method === "POST") && path === "/api/notification-settings") {
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS notification_preferences (
            user_id TEXT PRIMARY KEY,
            messages INTEGER NOT NULL DEFAULT 1,
            groups INTEGER NOT NULL DEFAULT 1,
            statuses INTEGER NOT NULL DEFAULT 1,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        if (method === "POST") {
          const body = await readJsonRequestLimited(request);
          const existing = await env.DB.prepare(
            "SELECT messages, groups, statuses FROM notification_preferences WHERE user_id = ?"
          ).bind(currentUser.sub).first();
          const messages = typeof body.messages === "boolean"
            ? Number(body.messages) : Number(existing?.messages ?? 1);
          const groups = typeof body.groups === "boolean"
            ? Number(body.groups) : Number(existing?.groups ?? 1);
          const statuses = typeof body.statuses === "boolean"
            ? Number(body.statuses) : Number(existing?.statuses ?? 1);
          await env.DB.prepare(`
            INSERT INTO notification_preferences (user_id, messages, groups, statuses)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET
              messages = excluded.messages,
              groups = excluded.groups,
              statuses = excluded.statuses,
              updated_at = CURRENT_TIMESTAMP
          `).bind(currentUser.sub, messages, groups, statuses).run();
        }
        const settings = await env.DB.prepare(
          "SELECT messages, groups, statuses FROM notification_preferences WHERE user_id = ?"
        ).bind(currentUser.sub).first();
        return json({ settings: {
          messages: settings ? settings.messages === 1 : true,
          groups: settings ? settings.groups === 1 : true,
          statuses: settings ? settings.statuses === 1 : true
        }});
      }

      // Register or revoke this account's Firebase device token.
      if ((method === "POST" || method === "DELETE") && path === "/api/devices/token") {
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS device_tokens (
            user_id TEXT NOT NULL,
            fcm_token TEXT PRIMARY KEY,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        const body = await readJsonRequestLimited(request);
        const fcmToken = String(body.fcmToken || "").trim();

        if (!fcmToken || fcmToken.length > 4096) {
          return json({ error: "Invalid device token" }, 400);
        }

        if (method === "DELETE") {
          const result = await env.DB.prepare(
            "DELETE FROM device_tokens WHERE user_id = ? AND fcm_token = ?"
          ).bind(currentUser.sub, fcmToken).run();
          return json({ message: "Device token unregistered", removed: Number(result?.meta?.changes || 0) });
        }

        await env.DB.prepare(
          `INSERT INTO device_tokens
           (user_id, fcm_token, updated_at)
           VALUES (?, ?, CURRENT_TIMESTAMP)
           ON CONFLICT(fcm_token)
           DO UPDATE SET
             user_id = excluded.user_id,
             updated_at = CURRENT_TIMESTAMP`
        ).bind(currentUser.sub, fcmToken).run();

        return json({ message: "Device token registered" });
      }
      // Current user
      if (method === "GET" && path === "/api/me") {
        await ensureProfilePhotos(env);
        const user = await env.DB.prepare(
          `SELECT u.id, u.username, u.display_name, u.phone,
                  p.updated_at AS photo_updated_at
           FROM users u
           LEFT JOIN profile_photos p ON p.user_id = u.id
           WHERE u.id = ?`
        ).bind(currentUser.sub).first();

        if (!user) {
          return json({ error: "User not found" }, 404);
        }

        return json({ user: cleanUser(user) });
      }

      // Publish a 24-hour SPARK image/video status using private Tigris storage.
      if (method === "POST" && path === "/api/statuses/media") {
        if (!env.TIGRIS_ACCESS_KEY_ID || !env.TIGRIS_SECRET_ACCESS_KEY) {
          return json({ error: "Media storage credentials are not configured" }, 503);
        }
        const statusAllowed = await consumeLoginAttempt(env, "status", currentUser.sub, SPARK_POSTS_PER_RATE_WINDOW);
        if (!statusAllowed) {
          return new Response(JSON.stringify({ error: "Too many status posts. Please try again in 15 minutes." }), {
            status: 429, headers: { ...corsHeaders, "Retry-After": "900" }
          });
        }
        const contentType = (request.headers.get("Content-Type") || "").split(";")[0].toLowerCase();
        if (!/^(image\/(jpeg|png|webp|gif)|video\/(mp4|webm|quicktime))$/.test(contentType)) {
          return json({ error: "SPARK supports image and video media only" }, 415);
        }
        const declaredLength = Number(request.headers.get("Content-Length"));
        const maxStatusMediaBytes = 60 * 1024 * 1024;
        if (Number.isFinite(declaredLength) && declaredLength > maxStatusMediaBytes) {
          return json({ error: "SPARK media must not exceed 60 MB" }, 413);
        }
        const bytes = await readRequestBodyLimited(request, maxStatusMediaBytes);
        if (!bytes?.byteLength) return json({ error: "SPARK media is empty or too large" }, 413);
        // Never trust a client-supplied MIME type: validate the actual file signature
        // before storing it or serving it back to other accounts.
        if (detectSparkMediaType(bytes) !== contentType) {
          return json({ error: "SPARK file content does not match its declared media type" }, 415);
        }
        const caption = String(request.headers.get("X-Status-Caption") || "").trim();
        if (caption.length > 1000) return json({ error: "SPARK caption must not exceed 1000 characters" }, 400);

        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS status_posts (
            id TEXT PRIMARY KEY, user_id TEXT NOT NULL, content TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, expires_at TEXT NOT NULL,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS status_views (
            status_id TEXT NOT NULL, viewer_id TEXT NOT NULL,
            viewed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (status_id, viewer_id),
            FOREIGN KEY (status_id) REFERENCES status_posts(id) ON DELETE CASCADE,
            FOREIGN KEY (viewer_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS status_media (
            id TEXT PRIMARY KEY, status_id TEXT NOT NULL, object_key TEXT NOT NULL UNIQUE,
            file_name TEXT NOT NULL, content_type TEXT NOT NULL,
            size INTEGER NOT NULL, caption TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (status_id) REFERENCES status_posts(id) ON DELETE CASCADE
          )
        `).run();
        // Upgrade a pre-existing Preview table in place; CREATE IF NOT EXISTS
        // cannot add columns to tables created by older deployments.
        const statusMediaColumns = await env.DB.prepare("PRAGMA table_info(status_media)").all();
        const statusMediaColumnNames = new Set((statusMediaColumns.results || []).map(column => column.name));
        if (!statusMediaColumnNames.has("caption")) {
          await env.DB.prepare("ALTER TABLE status_media ADD COLUMN caption TEXT NOT NULL DEFAULT ''").run();
        }
        await env.DB.prepare("CREATE TABLE IF NOT EXISTS media_expirations (object_key TEXT PRIMARY KEY, expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS media_access (
            object_key TEXT PRIMARY KEY, owner_id TEXT NOT NULL, recipient_id TEXT,
            group_id TEXT, file_name TEXT NOT NULL, content_type TEXT NOT NULL, expires_at TEXT NOT NULL
          )
        `).run();

        const requestedStatusId = (request.headers.get("X-Status-Id") || "").trim();
        if (requestedStatusId.length > 128) return json({ error: "Invalid SPARK status identifier" }, 400);
        if (!requestedStatusId) {
          const activeStatuses = await env.DB.prepare(
            "SELECT COUNT(*) AS count FROM status_posts WHERE user_id = ? AND expires_at > CURRENT_TIMESTAMP"
          ).bind(currentUser.sub).first();
          if (Number(activeStatuses?.count || 0) >= SPARK_MAX_ACTIVE_STATUSES) {
            return json({
              error: "يمكنك الاحتفاظ بـ 5 حالات SPARK نشطة كحد أقصى، وتنتهي كل حالة بعد 24 ساعة.",
              code: "SPARK_ACTIVE_LIMIT",
              maxActive: SPARK_MAX_ACTIVE_STATUSES,
              durationHours: 24
            }, 429);
          }
        }
        const id = requestedStatusId || crypto.randomUUID();
        let existingStatusExpiry = null;
        if (requestedStatusId) {
          const existingStatus = await env.DB.prepare(
            "SELECT user_id, expires_at FROM status_posts WHERE id = ?"
          ).bind(requestedStatusId).first();
          if (!existingStatus || existingStatus.user_id !== currentUser.sub ||
              Date.parse(existingStatus.expires_at) <= Date.now()) {
            return json({ error: "SPARK status not found or expired" }, 404);
          }
          existingStatusExpiry = existingStatus.expires_at;
          const existingMediaCount = await env.DB.prepare(
            "SELECT COUNT(*) AS count FROM status_media WHERE status_id = ?"
          ).bind(requestedStatusId).first();
          if (Number(existingMediaCount?.count || 0) >= SPARK_MEDIA_PER_STATUS) {
            return json({ error: "A SPARK status can contain at most 10 media files" }, 409);
          }
        }
        const mediaId = crypto.randomUUID();
        const objectKey = currentUser.sub + "/" + crypto.randomUUID();
        const suppliedName = safeFileName(request.headers.get("X-File-Name") || "spark-media");
        const expiresAt = existingStatusExpiry || new Date(Date.now() + SPARK_STATUS_TTL_MS).toISOString().slice(0, 19).replace("T", " ");
            const storageUrl = createObjectStorageUrl(env, objectKey);
        const storage = createS3ObjectStorageProvider(env, AwsClient);
        const putResponse = await storage.fetch(storageUrl, {
          method: "PUT",
          headers: {
            "Content-Type": contentType,
            "x-amz-meta-ownerid": currentUser.sub,
            "x-amz-meta-filename": encodeURIComponent(suppliedName),
            "x-amz-meta-contenttype": contentType,
            "x-amz-meta-expiresat": expiresAt,
            "x-amz-meta-category": "spark"
          },
          body: bytes
        });
        if (!putResponse.ok) {
          return json({ error: "SPARK media upload failed", storageStatus: putResponse.status }, 502);
        }
        try {
          const statements = [];
          if (!requestedStatusId) {
            statements.push(env.DB.prepare(
              "INSERT INTO status_posts (id, user_id, content, expires_at) VALUES (?, ?, ?, ?)"
            ).bind(id, currentUser.sub, caption, expiresAt));
          }
          const mediaInsertIndex = statements.length;
          statements.push(
            // Enforce the 10-file ceiling atomically in D1 as well as with the
            // early count check above, so concurrent uploads cannot exceed it.
            env.DB.prepare(
              `INSERT INTO status_media (id, status_id, object_key, file_name, content_type, size, caption, created_at) SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM status_media WHERE status_id = ?) < ${SPARK_MEDIA_PER_STATUS}`
            ).bind(mediaId, id, objectKey, suppliedName, contentType, bytes.byteLength, caption, new Date().toISOString(), id),
            env.DB.prepare(
              "INSERT INTO media_expirations (object_key, expires_at) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM status_media WHERE object_key = ?)"
            ).bind(objectKey, expiresAt, objectKey),
            env.DB.prepare(
              "INSERT INTO media_access (object_key, owner_id, recipient_id, group_id, file_name, content_type, expires_at) SELECT ?, ?, NULL, NULL, ?, ?, ? WHERE EXISTS (SELECT 1 FROM status_media WHERE object_key = ?)"
            ).bind(objectKey, currentUser.sub, suppliedName, contentType, expiresAt, objectKey)
          );
          const savedRows = await env.DB.batch(statements);
          if (Number(savedRows?.[mediaInsertIndex]?.meta?.changes || 0) !== 1) {
            await rollbackSparkMediaUpload(env, storage, storageUrl, objectKey);
            return json({ error: "A SPARK status can contain at most 10 media files" }, 409);
          }
        } catch (error) {
          await rollbackSparkMediaUpload(env, storage, storageUrl, objectKey);
          throw error;
        }
        if (!requestedStatusId) {
          try {
            const recipients = await env.DB.prepare(
              `SELECT f.friend_id FROM friendships f
             WHERE f.user_id = ?
               AND EXISTS (
                 SELECT 1 FROM friendships reciprocal
                 WHERE reciprocal.user_id = f.friend_id AND reciprocal.friend_id = ?
               )`
            ).bind(currentUser.sub, currentUser.sub).all();
            await Promise.all((recipients.results || []).map(item =>
              sendSirajPush(env, item.friend_id, currentUser.sub,
                currentUser.username, "لحظة جديدة في SPARK", { category: "statuses", statusId: id })
            ));
          } catch (notificationError) {
            console.error("SPARK media notification dispatch failed:", notificationError);
          }
        }
        return json({
          status: {
            id, userId: currentUser.sub, content: caption,
            createdAt: new Date().toISOString(), expiresAt,
            media: { id: mediaId, attachmentId: objectKey, fileName: suppliedName, contentType, size: bytes.byteLength, caption }
          }
        }, 201);
      }

      // Publish a 24-hour text status
      if (method === "POST" && path === "/api/statuses") {
        // Prevent authenticated accounts from flooding friends with statuses.
        const statusAllowed = await consumeLoginAttempt(env, "status", currentUser.sub, SPARK_POSTS_PER_RATE_WINDOW);
        if (!statusAllowed) {
          return new Response(JSON.stringify({ error: "Too many status posts. Please try again in 15 minutes." }), {
            status: 429,
            headers: { ...corsHeaders, "Retry-After": "900" }
          });
        }
        const body = await readJsonRequestLimited(request);
        const content = String(body.content || "").trim();
        const backgroundKey = body.backgroundKey === undefined ? "midnight" : body.backgroundKey;
        const textColorKey = body.textColorKey === undefined ? "white" : body.textColorKey;
        const fontKey = body.fontKey === undefined ? "modern" : body.fontKey;

        if (!content || content.length > 1000) {
          return json({ error: "Status text must be between 1 and 1000 characters" }, 400);
        }
        if (typeof backgroundKey !== "string" || !SPARK_STATUS_BACKGROUNDS.has(backgroundKey) ||
            typeof textColorKey !== "string" || !SPARK_STATUS_TEXT_COLORS.has(textColorKey) ||
            typeof fontKey !== "string" || !SPARK_STATUS_FONTS.has(fontKey) ||
            (backgroundKey === "gold" && textColorKey !== "black") ||
            (backgroundKey !== "gold" && textColorKey === "black")) {
          return json({ error: "Unsupported SPARK text style" }, 400);
        }

        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS status_posts (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            content TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            expires_at TEXT NOT NULL,
            background_key TEXT NOT NULL DEFAULT 'midnight',
            text_color_key TEXT NOT NULL DEFAULT 'white',
            font_key TEXT NOT NULL DEFAULT 'modern',
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        await ensureSparkStatusStyleColumns(env);

        const activeStatuses = await env.DB.prepare(
          "SELECT COUNT(*) AS count FROM status_posts WHERE user_id = ? AND expires_at > CURRENT_TIMESTAMP"
        ).bind(currentUser.sub).first();
        if (Number(activeStatuses?.count || 0) >= SPARK_MAX_ACTIVE_STATUSES) {
          return json({
            error: "You can have up to 5 active SPARKs. They expire after 24 hours.",
            code: "SPARK_ACTIVE_LIMIT",
            maxActive: SPARK_MAX_ACTIVE_STATUSES,
            durationHours: 24
          }, 429);
        }

        const id = crypto.randomUUID();
        const expiresAt = new Date(Date.now() + SPARK_STATUS_TTL_MS)
          .toISOString().slice(0, 19).replace("T", " ");
        await env.DB.prepare(
          `INSERT INTO status_posts
             (id, user_id, content, expires_at, background_key, text_color_key, font_key)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).bind(id, currentUser.sub, content, expiresAt, backgroundKey, textColorKey, fontKey).run();

        // Status persistence is authoritative; push failures must not undo it.
        try {
          const recipients = await env.DB.prepare(
            `SELECT f.friend_id FROM friendships f
             WHERE f.user_id = ?
               AND EXISTS (
                 SELECT 1 FROM friendships reciprocal
                 WHERE reciprocal.user_id = f.friend_id AND reciprocal.friend_id = ?
               )`
          ).bind(currentUser.sub, currentUser.sub).all();
          await Promise.all((recipients.results || []).map(item =>
            sendSirajPush(env, item.friend_id, currentUser.sub,
              currentUser.username, "شارك لحظة جديدة في SPARK", { category: "statuses", statusId: id })
          ));
        } catch (notificationError) {
          console.error("Status notification dispatch failed:", notificationError);
        }

        return json({
          status: { id, content, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86400000).toISOString() }
        }, 201);
      }

      // List active statuses from the current user and their friends
      if (method === "GET" && path === "/api/statuses") {
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS status_posts (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            content TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            expires_at TEXT NOT NULL,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        await ensureSparkStatusStyleColumns(env);

        await ensureProfilePhotos(env);
        // A first-ever SPARK feed request must not query status_views before
        // the table has been created by the viewer endpoint.
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS status_views (
            status_id TEXT NOT NULL,
            viewer_id TEXT NOT NULL,
            viewed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (status_id, viewer_id),
            FOREIGN KEY (status_id) REFERENCES status_posts(id) ON DELETE CASCADE,
            FOREIGN KEY (viewer_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        const result = await env.DB.prepare(
          `SELECT s.id, s.user_id AS userId, u.username,
                  u.display_name AS displayName, s.content,
                  s.background_key AS backgroundKey,
                  s.text_color_key AS textColorKey,
                  s.font_key AS fontKey,
                  s.created_at AS createdAt, s.expires_at AS expiresAt,
                  CASE WHEN pp.user_id IS NOT NULL
                    THEN '/api/profile/photo/' || u.id ELSE NULL END AS photoUrl,
                  pp.updated_at AS photoUpdatedAt,
                  CASE WHEN s.user_id = ? THEN (SELECT COUNT(*) FROM status_views sv WHERE sv.status_id = s.id) ELSE 0 END AS viewCount,
                  CASE WHEN s.user_id != ? AND EXISTS (
                    SELECT 1 FROM status_views mine
                    WHERE mine.status_id = s.id AND mine.viewer_id = ?
                  ) THEN 1 ELSE 0 END AS isViewed
           FROM status_posts s
           JOIN users u ON u.id = s.user_id
           LEFT JOIN profile_photos pp ON pp.user_id = u.id
           WHERE s.expires_at > CURRENT_TIMESTAMP
             AND NOT EXISTS (
               SELECT 1 FROM blocked_users b
               WHERE (b.blocker_id = ? AND b.blocked_id = s.user_id)
                  OR (b.blocker_id = s.user_id AND b.blocked_id = ?)
             )
             AND (
               s.user_id = ?
               OR EXISTS (
                 SELECT 1 FROM friendships f
                 WHERE f.user_id = ? AND f.friend_id = s.user_id
                   AND EXISTS (
                     SELECT 1 FROM friendships reciprocal
                     WHERE reciprocal.user_id = s.user_id AND reciprocal.friend_id = ?
                   )
               )
             )
           ORDER BY s.created_at DESC
           LIMIT 100`
        ).bind(currentUser.sub, currentUser.sub, currentUser.sub, currentUser.sub, currentUser.sub, currentUser.sub, currentUser.sub, currentUser.sub).all();

        const statuses = result.results || [];
        if (statuses.length) {
          await env.DB.prepare(`
            CREATE TABLE IF NOT EXISTS status_media (
              id TEXT PRIMARY KEY, status_id TEXT NOT NULL, object_key TEXT NOT NULL UNIQUE,
              file_name TEXT NOT NULL, content_type TEXT NOT NULL,
              size INTEGER NOT NULL, caption TEXT NOT NULL DEFAULT '',
              created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
              FOREIGN KEY (status_id) REFERENCES status_posts(id) ON DELETE CASCADE
            )
          `).run();
          const ids = statuses.map(item => item.id);
          const placeholders = ids.map(() => "?").join(",");
          const mediaResult = await env.DB.prepare(
            `SELECT status_id AS statusId, object_key AS attachmentId,
                    file_name AS fileName, content_type AS contentType,
                    size, caption, created_at AS createdAt
             FROM status_media WHERE status_id IN (${placeholders}) ORDER BY created_at ASC`
          ).bind(...ids).all();
          const mediaByStatus = new Map();
          for (const media of mediaResult.results || []) {
            const list = mediaByStatus.get(media.statusId) || [];
            list.push(media);
            mediaByStatus.set(media.statusId, list);
          }
          for (const item of statuses) item.media = mediaByStatus.get(item.id) || [];
        } else {
          for (const item of statuses) item.media = [];
        }
        return json({ statuses });
      }

      // Record unique SPARK viewers and expose the viewer list only to the status owner.
      const sparkViewerMatch = path.match(/^\/api\/statuses\/([^/]+)\/(view|viewers)$/);
      if (sparkViewerMatch) {
        let statusId;
        try { statusId = decodeURIComponent(sparkViewerMatch[1]); } catch (_) {
          return json({ error: "Invalid SPARK status identifier" }, 400);
        }
        const action = sparkViewerMatch[2];
        const status = await env.DB.prepare(
          "SELECT user_id FROM status_posts WHERE id = ? AND expires_at > CURRENT_TIMESTAMP"
        ).bind(statusId).first();
        if (!status) return json({ error: "SPARK status not found or expired" }, 404);
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS status_views (
            status_id TEXT NOT NULL, viewer_id TEXT NOT NULL,
            viewed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (status_id, viewer_id),
            FOREIGN KEY (status_id) REFERENCES status_posts(id) ON DELETE CASCADE,
            FOREIGN KEY (viewer_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        if (action === "view" && method === "POST") {
          if (status.user_id !== currentUser.sub) {
            if (await isBlockedPair(currentUser.sub, status.user_id)) {
              return json({ error: "SPARK status access denied" }, 403);
            }
            const friendship = await env.DB.prepare(
              `SELECT 1 FROM friendships f
               WHERE f.user_id = ? AND f.friend_id = ?
                 AND EXISTS (
                   SELECT 1 FROM friendships reciprocal
                   WHERE reciprocal.user_id = ? AND reciprocal.friend_id = ?
                 )`
            ).bind(currentUser.sub, status.user_id, status.user_id, currentUser.sub).first();
            if (!friendship) return json({ error: "SPARK status access denied" }, 403);
            await env.DB.prepare(
              "INSERT OR IGNORE INTO status_views (status_id, viewer_id) VALUES (?, ?)"
            ).bind(statusId, currentUser.sub).run();
          }
          if (status.user_id === currentUser.sub) {
            const count = await env.DB.prepare(
              "SELECT COUNT(*) AS count FROM status_views WHERE status_id = ?"
            ).bind(statusId).first();
            return json({ statusId, viewCount: Number(count?.count || 0) });
          }
          return json({ statusId, viewed: true });
        }
        if (action === "viewers" && method === "GET") {
          if (status.user_id !== currentUser.sub) return json({ error: "Only the status owner can view this list" }, 403);
          const viewers = await env.DB.prepare(
            `SELECT sv.viewed_at AS viewedAt, u.id, u.display_name AS displayName, u.username
             FROM status_views sv JOIN users u ON u.id = sv.viewer_id
             WHERE sv.status_id = ? ORDER BY sv.viewed_at DESC LIMIT 100`
          ).bind(statusId).all();
          return json({ viewers: viewers.results || [] });
        }
        return json({ error: "Method not allowed" }, 405);
      }


      // Private voice replies for SPARK. Audio objects inherit the parent status expiry.
      const sparkAudioReplyMatch = path.match(/^\/api\/statuses\/([^/]+)\/audio-replies(?:\/([^/]+))?$/);
      if (sparkAudioReplyMatch) {
        let statusId, audioReplyId = null;
        try {
          statusId = decodeURIComponent(sparkAudioReplyMatch[1]);
          audioReplyId = sparkAudioReplyMatch[2] ? decodeURIComponent(sparkAudioReplyMatch[2]) : null;
        } catch (_) {
          return json({ error: "Invalid SPARK audio reply identifier" }, 400);
        }
        if (!statusId || statusId.length > 128 || (audioReplyId && audioReplyId.length > 128)) {
          return json({ error: "Invalid SPARK audio reply identifier" }, 400);
        }
        const status = await env.DB.prepare(
          "SELECT user_id, expires_at FROM status_posts WHERE id = ? AND expires_at > CURRENT_TIMESTAMP"
        ).bind(statusId).first();
        if (!status) return json({ error: "SPARK status not found or expired" }, 404);
        const isOwner = status.user_id === currentUser.sub;
        if (!isOwner) {
          if (await isBlockedPair(currentUser.sub, status.user_id)) {
            return json({ error: "SPARK status access denied" }, 403);
          }
          const friendship = await env.DB.prepare(
            `SELECT 1 FROM friendships f
             WHERE f.user_id = ? AND f.friend_id = ?
               AND EXISTS (
                 SELECT 1 FROM friendships reciprocal
                 WHERE reciprocal.user_id = ? AND reciprocal.friend_id = ?
               )`
          ).bind(currentUser.sub, status.user_id, status.user_id, currentUser.sub).first();
          if (!friendship) return json({ error: "SPARK status access denied" }, 403);
        }
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS status_audio_replies (
            id TEXT PRIMARY KEY, status_id TEXT NOT NULL, user_id TEXT NOT NULL,
            object_key TEXT NOT NULL UNIQUE, content_type TEXT NOT NULL,
            size INTEGER NOT NULL, duration_ms INTEGER NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (status_id) REFERENCES status_posts(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        if (method === "POST" && !audioReplyId) {
          if (!env.TIGRIS_ACCESS_KEY_ID || !env.TIGRIS_SECRET_ACCESS_KEY) {
            return json({ error: "Media storage credentials are not configured" }, 503);
          }
          if (!(await consumeLoginAttempt(env, "spark_audio_reply", currentUser.sub, 10))) {
            return new Response(JSON.stringify({ error: "Too many SPARK voice replies. Try again later." }), {
              status: 429, headers: { ...corsHeaders, "Retry-After": "900" }
            });
          }
          const contentType = (request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
          if (contentType !== "audio/mp4") return json({ error: "SPARK voice replies must use AAC audio in an MP4 container" }, 415);
          const durationMs = Number(request.headers.get("X-Audio-Duration-Ms"));
          if (!Number.isInteger(durationMs) || durationMs < 1000 || durationMs > 60000) {
            return json({ error: "SPARK voice replies must be between 1 and 60 seconds" }, 400);
          }
          await env.DB.prepare("CREATE TABLE IF NOT EXISTS media_expirations (object_key TEXT PRIMARY KEY, expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
          const maxAudioReplyBytes = 5 * 1024 * 1024;
          const declaredLength = Number(request.headers.get("Content-Length"));
          if (Number.isFinite(declaredLength) && declaredLength > maxAudioReplyBytes) {
            return json({ error: "SPARK voice replies must not exceed 5 MB" }, 413);
          }
          const bytes = await readRequestBodyLimited(request, maxAudioReplyBytes);
          if (!bytes?.byteLength) return json({ error: "SPARK audio is empty or exceeds 5 MB" }, 413);
          const audioSignature = bytes.length >= 12
            ? String.fromCharCode(...bytes.slice(4, 8))
            : "";
          if (audioSignature !== "ftyp") return json({ error: "Invalid AAC audio file" }, 415);

          const audioReplyId = crypto.randomUUID();
          const objectKey = currentUser.sub + "/spark-audio/" + crypto.randomUUID();
          const expiresAt = status.expires_at;
                  const storageUrl = createObjectStorageUrl(env, objectKey);
          const storage = createS3ObjectStorageProvider(env, AwsClient);
          const putResponse = await storage.fetch(storageUrl, {
            method: "PUT",
            headers: {
              "Content-Type": contentType,
              "x-amz-meta-ownerid": currentUser.sub,
              "x-amz-meta-statusid": statusId,
              "x-amz-meta-expiresat": expiresAt,
              "x-amz-meta-category": "spark-audio-reply"
            },
            body: bytes
          });
          if (!putResponse.ok) return json({ error: "SPARK voice reply upload failed" }, 502);
          try {
            await env.DB.batch([
              env.DB.prepare(
                "INSERT INTO status_audio_replies (id, status_id, user_id, object_key, content_type, size, duration_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
              ).bind(audioReplyId, statusId, currentUser.sub, objectKey, contentType, bytes.byteLength, durationMs, new Date().toISOString()),
              env.DB.prepare(
                "INSERT INTO media_expirations (object_key, expires_at) VALUES (?, ?)"
              ).bind(objectKey, expiresAt)
            ]);
          } catch (error) {
            // Use the same rollback policy as SPARK image/video uploads:
            // failed deletion is queued for immediate scheduled cleanup.
            await rollbackSparkMediaUpload(env, storage, storageUrl, objectKey);
            throw error;
          }
          if (!isOwner) {
            try {
              const sender = await env.DB.prepare("SELECT display_name FROM users WHERE id = ?").bind(currentUser.sub).first();
              await sendSirajPush(env, status.user_id, currentUser.sub,
                sender?.display_name || currentUser.username || "مستخدم برق",
                "رد صوتي جديد على SPARK", { category: "statuses", statusId });
            } catch (notificationError) {
              console.error("SPARK audio reply notification failed:", notificationError);
            }
          }
          return json({ audioReply: {
            id: audioReplyId, statusId, userId: currentUser.sub,
            contentType, size: bytes.byteLength, durationMs,
            createdAt: new Date().toISOString()
          } }, 201);
        }
        if (method === "GET" && !audioReplyId) {
          const rows = await env.DB.prepare(
            `SELECT r.id, r.user_id AS userId, r.content_type AS contentType,
                    r.duration_ms AS durationMs, r.created_at AS createdAt,
                    u.display_name AS displayName, u.username
             FROM status_audio_replies r JOIN users u ON u.id = r.user_id
             WHERE r.status_id = ? ORDER BY r.created_at ASC LIMIT 100`
          ).bind(statusId).all();
          return json({ audioReplies: rows.results || [] });
        }
        if (method === "GET" && audioReplyId) {
          if (!env.TIGRIS_ACCESS_KEY_ID || !env.TIGRIS_SECRET_ACCESS_KEY) {
            return json({ error: "Media storage credentials are not configured" }, 503);
          }
          const row = await env.DB.prepare(
            `SELECT object_key AS objectKey, content_type AS contentType, expires_at AS expiresAt
             FROM status_audio_replies r JOIN status_posts s ON s.id = r.status_id
             WHERE r.id = ? AND r.status_id = ? AND s.expires_at > CURRENT_TIMESTAMP LIMIT 1`
          ).bind(audioReplyId, statusId).first();
          if (!row) return json({ error: "SPARK audio reply not found or expired" }, 404);
                  const storageUrl = createObjectStorageUrl(env, row.objectKey);
          const storage = createS3ObjectStorageProvider(env, AwsClient);
          const media = await storage.fetch(storageUrl);
          if (!media.ok) return json({ error: "SPARK audio reply media unavailable" }, media.status === 404 ? 404 : 502);
          return new Response(media.body, {
            status: 200,
            headers: {
              ...corsHeaders,
              "Content-Type": row.contentType,
              "Cache-Control": "private, no-store",
              "X-Content-Type-Options": "nosniff",
              "Content-Disposition": "inline"
            }
          });
        }
        return json({ error: "Method not allowed" }, 405);
      }

      // SPARK replies and reactions are available only while the status is active and visible.
      const sparkInteractionMatch = path.match(/^\/api\/statuses\/([^/]+)\/(reactions|replies)$/);
      if (sparkInteractionMatch) {
        let statusId;
        try { statusId = decodeURIComponent(sparkInteractionMatch[1]); } catch (_) {
          return json({ error: "Invalid SPARK status identifier" }, 400);
        }
        const action = sparkInteractionMatch[2];
        const status = await env.DB.prepare(
          "SELECT user_id, expires_at FROM status_posts WHERE id = ? AND expires_at > CURRENT_TIMESTAMP"
        ).bind(statusId).first();
        if (!status) return json({ error: "SPARK status not found or expired" }, 404);
        const isOwner = status.user_id === currentUser.sub;
        if (!isOwner) {
          if (await isBlockedPair(currentUser.sub, status.user_id)) {
            return json({ error: "SPARK status access denied" }, 403);
          }
          const friendship = await env.DB.prepare(
            `SELECT 1 FROM friendships f
             WHERE f.user_id = ? AND f.friend_id = ?
               AND EXISTS (
                 SELECT 1 FROM friendships reciprocal
                 WHERE reciprocal.user_id = ? AND reciprocal.friend_id = ?
               )`
          ).bind(currentUser.sub, status.user_id, status.user_id, currentUser.sub).first();
          if (!friendship) return json({ error: "SPARK status access denied" }, 403);
        }
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS status_reactions (
            status_id TEXT NOT NULL, user_id TEXT NOT NULL, emoji TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (status_id, user_id, emoji),
            FOREIGN KEY (status_id) REFERENCES status_posts(id) ON DELETE CASCADE
          )
        `).run();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS status_audio_replies (
            id TEXT PRIMARY KEY, status_id TEXT NOT NULL, user_id TEXT NOT NULL,
            object_key TEXT NOT NULL UNIQUE, content_type TEXT NOT NULL,
            size INTEGER NOT NULL, duration_ms INTEGER NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (status_id) REFERENCES status_posts(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS status_replies (
            id TEXT PRIMARY KEY, status_id TEXT NOT NULL, user_id TEXT NOT NULL,
            body TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (status_id) REFERENCES status_posts(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        if (action === "reactions") {
          if (method !== "POST" && method !== "DELETE") return json({ error: "Method not allowed" }, 405);
          const allowed = ["👍", "❤️", "😂", "😮", "😢", "😡", "🎉", "🔥"];
          const body = method === "POST" ? await readJsonRequestLimited(request) : null;
          const emoji = method === "POST" ? String(body.emoji || "") : (url.searchParams.get("emoji") || "");
          if (!allowed.includes(emoji)) return json({ error: "Unsupported reaction" }, 400);
          if (method === "POST") {
            await env.DB.prepare(
              "INSERT OR IGNORE INTO status_reactions (status_id, user_id, emoji) VALUES (?, ?, ?)"
            ).bind(statusId, currentUser.sub, emoji).run();
          } else {
            await env.DB.prepare(
              "DELETE FROM status_reactions WHERE status_id = ? AND user_id = ? AND emoji = ?"
            ).bind(statusId, currentUser.sub, emoji).run();
          }
          return json({ message: "SPARK reaction updated", statusId, emoji, active: method === "POST" });
        }
        if (method === "GET") {
          const replies = await env.DB.prepare(
            `SELECT r.id, r.body, r.created_at AS createdAt, r.user_id AS userId,
                    u.display_name AS displayName, u.username
             FROM status_replies r JOIN users u ON u.id = r.user_id
             WHERE r.status_id = ? ORDER BY r.created_at ASC LIMIT 100`
          ).bind(statusId).all();
          const audioReplies = await env.DB.prepare(
            `SELECT r.id, r.user_id AS userId, r.content_type AS contentType,
                    r.duration_ms AS durationMs, r.created_at AS createdAt,
                    u.display_name AS displayName, u.username
             FROM status_audio_replies r JOIN users u ON u.id = r.user_id
             WHERE r.status_id = ? ORDER BY r.created_at ASC LIMIT 100`
          ).bind(statusId).all();
          return json({ replies: replies.results || [], audioReplies: audioReplies.results || [] });
        }
        if (method === "POST") {
          const replyAllowed = await consumeLoginAttempt(env, "spark_reply", currentUser.sub, 20);
          if (!replyAllowed) return json({ error: "Too many SPARK replies. Try again later." }, 429);
          const body = await readJsonRequestLimited(request);
          const reply = String(body.body || "").trim();
          if (!reply || reply.length > 1000) return json({ error: "SPARK reply must be between 1 and 1000 characters" }, 400);
          const replyId = crypto.randomUUID();
          await env.DB.prepare(
            "INSERT INTO status_replies (id, status_id, user_id, body) VALUES (?, ?, ?, ?)"
          ).bind(replyId, statusId, currentUser.sub, reply).run();
          if (!isOwner) {
            try {
              const sender = await env.DB.prepare(
                "SELECT display_name FROM users WHERE id = ?"
              ).bind(currentUser.sub).first();
              await sendSirajPush(env, status.user_id, currentUser.sub,
                sender?.display_name || currentUser.username || "مستخدم برق",
                "رد جديد على SPARK", { category: "statuses", statusId });
            } catch (notificationError) {
              console.error("SPARK reply notification failed:", notificationError);
            }
          }
          return json({ reply: { id: replyId, statusId, userId: currentUser.sub, body: reply } }, 201);
        }
        return json({ error: "Method not allowed" }, 405);
      }

      // Ensure privacy preferences table exists for all authenticated accounts.
      if (path === "/api/users/search" || path === "/api/messages") {
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS user_privacy (
            user_id TEXT PRIMARY KEY,
            searchable INTEGER NOT NULL DEFAULT 1,
            read_receipts INTEGER NOT NULL DEFAULT 1,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
      }

      // Search users
      if (method === "GET" && path === "/api/users/search") {
        const q = (url.searchParams.get("q") || "").trim();

        if (q.length < 2) {
          return json({ users: [] });
        }
        // Bound authenticated directory enumeration and repeated expensive LIKE queries.
        if (!(await consumeLoginAttempt(env, "user-search", currentUser.sub, 120))) {
          return new Response(JSON.stringify({ error: "Too many searches. Please try again in 15 minutes." }), {
            status: 429,
            headers: { ...corsHeaders, "Retry-After": "900" }
          });
        }

        const byId = new Map();
        const usernameMatches = await env.DB.prepare(
          `SELECT id, username, display_name, phone
           FROM users
           WHERE id != ?
             AND username LIKE ?
             AND COALESCE((SELECT searchable FROM user_privacy WHERE user_id = users.id), 1) = 1
             AND NOT EXISTS (
               SELECT 1 FROM blocked_users b
               WHERE (b.blocker_id = ? AND b.blocked_id = users.id)
                  OR (b.blocker_id = users.id AND b.blocked_id = ?)
             )
           LIMIT 30`
        ).bind(currentUser.sub, "%" + q + "%", currentUser.sub, currentUser.sub).all();
        for (const candidate of usernameMatches.results || []) byId.set(candidate.id, candidate);

        // Phone lookup uses normalized digits so a Yemen local number can find
        // the same account saved with +967 / 00967, including Arabic/Persian digits.
        const normalizedQuery = q.replace(/[٠-٩۰-۹]/g, digit => {
          const code = digit.charCodeAt(0);
          return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660);
        }).replace(/\D/g, "");
        if (normalizedQuery.length >= 2) {
          const variants = phoneVariants(q);
          const suffixes = [...new Set(variants.filter(value => value.length >= 9).map(value => value.slice(-9)))];
          const exactClause = variants.length ? ` OR ${normalizedPhoneSql("phone")} IN (${variants.map(() => "?").join(", ")})` : "";
          const suffixClause = suffixes.length ? ` OR substr(${normalizedPhoneSql("phone")}, -9) IN (${suffixes.map(() => "?").join(", ")})` : "";
          const phoneMatches = await env.DB.prepare(
            `SELECT id, username, display_name, phone
             FROM users
             WHERE id != ?
               AND (${normalizedPhoneSql("phone")} LIKE ?${exactClause}${suffixClause})
               AND COALESCE((SELECT searchable FROM user_privacy WHERE user_id = users.id), 1) = 1
               AND NOT EXISTS (
                 SELECT 1 FROM blocked_users b
                 WHERE (b.blocker_id = ? AND b.blocked_id = users.id)
                    OR (b.blocker_id = users.id AND b.blocked_id = ?)
               )
             LIMIT 100`
          ).bind(currentUser.sub, "%" + normalizedQuery + "%", ...variants, ...suffixes, currentUser.sub, currentUser.sub).all();
          const localSearchDigits = normalizedQuery.startsWith("0")
            ? normalizedQuery.slice(1) : normalizedQuery;
          for (const candidate of phoneMatches.results || []) {
            const candidateDigits = String(candidate.phone || "").replace(/\D/g, "");
            if (phoneVariants(candidate.phone).some(value => variants.includes(value)) ||
                (localSearchDigits.length >= 2 && candidateDigits.includes(localSearchDigits))) {
              byId.set(candidate.id, candidate);
            }
          }
        }

        return json({ users: [...byId.values()].slice(0, 30).map(cleanUser) });
      }


      // Match phone contacts only after the client has obtained explicit permission.
      // Submitted phone numbers are processed in memory and are never persisted.
      if (method === "POST" && path === "/api/contacts/match") {
        const body = await readJsonRequestLimited(request);
        if (!Array.isArray(body.phones) || body.phones.length > 500) {
          return json({ error: "قائمة جهات الاتصال غير صالحة" }, 400);
        }
        // Contact matching performs several bounded database lookups; cap repeated bulk requests.
        if (!(await consumeLoginAttempt(env, "contact-match", currentUser.sub, 30))) {
          return new Response(JSON.stringify({ error: "Too many contact matching requests. Please try again in 15 minutes." }), {
            status: 429,
            headers: { ...corsHeaders, "Retry-After": "900" }
          });
        }
        const requested = new Set(
          body.phones.filter(value => typeof value === "string" && value.length <= 32)
            .flatMap(phoneVariants)
        );
        if (requested.size === 0) return json({ users: [] });
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS user_privacy (
            user_id TEXT PRIMARY KEY,
            searchable INTEGER NOT NULL DEFAULT 1,
            read_receipts INTEGER NOT NULL DEFAULT 1,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        // Query only submitted phone variants in bounded batches. This avoids scanning
        // the first 10,000 accounts and keeps matching reliable as the user base grows.
        const variants = [...requested];
        const matchedById = new Map();
        for (let offset = 0; offset < variants.length; offset += 40) {
          const chunk = variants.slice(offset, offset + 40);
          const placeholders = chunk.map(() => "?").join(", ");
          const normalizedPhone = normalizedPhoneSql("phone");
          const suffixes = chunk.map(value => value.slice(-9)).filter(value => value.length === 9);
          const suffixPlaceholders = suffixes.map(() => "?").join(", ");
          const result = await env.DB.prepare(
            `SELECT id, username, display_name, phone
             FROM users
             WHERE id != ? AND (
               ${normalizedPhone} IN (${placeholders})
               OR substr(${normalizedPhone}, -9) IN (${suffixPlaceholders || "''"})
             )
               AND COALESCE((SELECT searchable FROM user_privacy WHERE user_id = users.id), 1) = 1`
          ).bind(currentUser.sub, ...chunk, ...suffixes).all();
          for (const candidate of result.results || []) {
            if (phoneVariants(candidate.phone).some(phone => requested.has(phone))) {
              matchedById.set(candidate.id, candidate);
            }
          }
        }
        return json({ users: [...matchedById.values()].map(cleanUser) });
      }

      // Add a contact directly (no friend-request workflow).
      if (method === "POST" && path === "/api/contacts") {
        const body = await readJsonRequestLimited(request);
        const userId = String(body.userId || "").trim();
        if (!userId || userId === currentUser.sub) {
          return json({ error: "Invalid contact" }, 400);
        }
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS user_privacy (
            user_id TEXT PRIMARY KEY,
            searchable INTEGER NOT NULL DEFAULT 1,
            read_receipts INTEGER NOT NULL DEFAULT 1,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        const target = await env.DB.prepare(
          `SELECT u.id,
                  COALESCE((SELECT searchable FROM user_privacy WHERE user_id = u.id), 1) AS searchable
           FROM users u WHERE u.id = ?`
        ).bind(userId).first();
        if (!target || target.searchable !== 1) {
          return json({ error: "User not found" }, 404);
        }
        await env.DB.batch([
          env.DB.prepare(
            "INSERT OR IGNORE INTO friendships (user_id, friend_id) VALUES (?, ?)"
          ).bind(currentUser.sub, userId),
          env.DB.prepare(
            "INSERT OR IGNORE INTO friendships (user_id, friend_id) VALUES (?, ?)"
          ).bind(userId, currentUser.sub)
        ]);
        return json({ message: "Contact added", userId }, 201);
      }

      // Friend requests are intentionally disabled in BARQ.
      // Users add contacts directly through POST /api/contacts.
      if (method === "POST" && path === "/api/friends/requests") {
        return json({ error: "Friend requests are not supported. Add the contact directly." }, 410);
      }

      if (method === "GET" && path === "/api/friends/requests") {
        return json({ incoming: [], outgoing: [] });
      }

      if (method === "POST" && path.startsWith("/api/friends/requests/")) {
        return json({ error: "Friend requests are not supported. Add the contact directly." }, 410);
      }

      // Get friends and keep deleted chats separate from the underlying contacts.
      if (method === "GET" && path === "/api/friends") {
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS private_conversation_state (
            user_id TEXT NOT NULL,
            peer_id TEXT NOT NULL,
            hidden_at TEXT,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (user_id, peer_id),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (peer_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        await ensureProfilePhotos(env);
        const friends = await env.DB.prepare(
          `SELECT u.id, u.username, u.display_name, u.phone,
                  p.updated_at AS photo_updated_at,
                  CASE WHEN EXISTS (
                    SELECT 1 FROM private_conversation_state cs
                    WHERE cs.user_id = f.user_id AND cs.peer_id = f.friend_id
                      AND cs.hidden_at IS NOT NULL
                  ) THEN 1 ELSE 0 END AS chat_hidden
           FROM friendships f
           JOIN users u ON u.id = f.friend_id
           LEFT JOIN profile_photos p ON p.user_id = u.id
           WHERE f.user_id = ?
             AND NOT EXISTS (
               SELECT 1 FROM blocked_users b
               WHERE (b.blocker_id = f.user_id AND b.blocked_id = f.friend_id)
                  OR (b.blocker_id = f.friend_id AND b.blocked_id = f.user_id)
             )
           ORDER BY u.display_name`
        ).bind(currentUser.sub).all();

        return json({
          friends: (friends.results || []).map(cleanUser)
        });
      }

      // Preview-safe message interaction tables; production is never migrated here.
      if (path === "/api/messages" || path.startsWith("/api/messages/") ||
          path.startsWith("/api/conversations/") || path.startsWith("/api/groups/")) {
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS message_reactions (
            scope_type TEXT NOT NULL CHECK (scope_type IN ('private', 'group')),
            scope_id TEXT NOT NULL,
            message_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            emoji TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (scope_type, scope_id, message_id, user_id, emoji)
          )
        `).run();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS pinned_messages (
            scope_type TEXT NOT NULL CHECK (scope_type IN ('private', 'group')),
            scope_id TEXT NOT NULL,
            message_id TEXT NOT NULL,
            pinned_by TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (scope_type, scope_id, message_id, pinned_by)
          )
        `).run();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS hidden_private_messages (
            user_id TEXT NOT NULL,
            message_id TEXT NOT NULL,
            hidden_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (user_id, message_id),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE
          )
        `).run();
        // Distinguish a single-message "hide for me" from clearing the whole
        // conversation. Legacy rows default to message-level hiding.
        const hiddenMessageColumns = await env.DB.prepare("PRAGMA table_info(hidden_private_messages)").all();
        const hiddenMessageColumnNames = new Set((hiddenMessageColumns.results || []).map(column => column.name));
        if (!hiddenMessageColumnNames.has("hide_reason")) {
          await env.DB.prepare("ALTER TABLE hidden_private_messages ADD COLUMN hide_reason TEXT NOT NULL DEFAULT 'message'").run();
        }
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS private_conversation_state (
            user_id TEXT NOT NULL,
            peer_id TEXT NOT NULL,
            hidden_at TEXT,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (user_id, peer_id),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (peer_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
      }

      // Group chat tables and membership helpers.
      if (path === "/api/groups" || path.startsWith("/api/groups/")) {
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS chat_groups (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            owner_id TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS group_members (
            group_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            joined_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (group_id, user_id),
            FOREIGN KEY (group_id) REFERENCES chat_groups(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        // Optional admin assignments are stored separately so existing member
        // rows remain valid and default to the least-privileged "member" role.
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS group_member_roles (
            group_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (group_id, user_id),
            FOREIGN KEY (group_id, user_id)
              REFERENCES group_members(group_id, user_id) ON DELETE CASCADE
          )
        `).run();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS group_invites (
            token TEXT PRIMARY KEY,
            group_id TEXT NOT NULL,
            created_by TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            expires_at TEXT NOT NULL,
            revoked_at TEXT,
            FOREIGN KEY (group_id) REFERENCES chat_groups(id) ON DELETE CASCADE,
            FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS group_messages (
            id TEXT PRIMARY KEY,
            group_id TEXT NOT NULL,
            sender_id TEXT NOT NULL,
            body TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            reply_to_id TEXT,
            reply_to_body TEXT,
            reply_to_sender_id TEXT,
            edited_at TEXT,
            FOREIGN KEY (group_id) REFERENCES chat_groups(id) ON DELETE CASCADE,
            FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
      }

      if (method === "GET" && path === "/api/groups") {
        const result = await env.DB.prepare(`
          SELECT g.id, g.name, g.description, g.owner_id,
                 g.created_at,
                 (SELECT COUNT(*) FROM group_members m WHERE m.group_id = g.id) AS member_count,
                 CASE WHEN g.owner_id = ? THEN 'owner'
                      ELSE COALESCE(my_role.role, 'member') END AS current_role
          FROM chat_groups g
          JOIN group_members mine ON mine.group_id = g.id
          LEFT JOIN group_member_roles my_role
            ON my_role.group_id = g.id AND my_role.user_id = mine.user_id
          WHERE mine.user_id = ?
          ORDER BY g.created_at DESC
        `).bind(currentUser.sub, currentUser.sub).all();
        return json({ groups: result.results || [] });
      }

      if (method === "POST" && path === "/api/groups") {
        const body = await readJsonRequestLimited(request);
        const name = String(body.name || "").trim();
        const description = String(body.description || "").trim();
        if (!name || name.length > 80 || description.length > 300) {
          return json({ error: "Invalid group name or description" }, 400);
        }
        const id = crypto.randomUUID();
        await env.DB.batch([
          env.DB.prepare(
            "INSERT INTO chat_groups (id, name, description, owner_id) VALUES (?, ?, ?, ?)"
          ).bind(id, name, description, currentUser.sub),
          env.DB.prepare(
            "INSERT INTO group_members (group_id, user_id) VALUES (?, ?)"
          ).bind(id, currentUser.sub)
        ]);
        return json({ group: { id, name, description, owner_id: currentUser.sub, member_count: 1 } }, 201);
      }

      const groupInviteCreateMatch = path.match(new RegExp("^/api/groups/([^/]+)/invites$"));
      if (method === "POST" && groupInviteCreateMatch) {
        const groupId = groupInviteCreateMatch[1];
        const group = await env.DB.prepare(
          "SELECT owner_id FROM chat_groups WHERE id = ?"
        ).bind(groupId).first();
        if (!group) return json({ error: "Group not found" }, 404);
        const actorRole = group.owner_id === currentUser.sub ? "owner" :
          (await env.DB.prepare(
            "SELECT role FROM group_member_roles WHERE group_id = ? AND user_id = ?"
          ).bind(groupId, currentUser.sub).first())?.role || "member";
        if (actorRole !== "owner" && actorRole !== "admin") {
          return json({ error: "Only group owners and admins can create invite links" }, 403);
        }
        const token = crypto.randomUUID();
        const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
        await env.DB.prepare(
          "INSERT INTO group_invites (token, group_id, created_by, expires_at) VALUES (?, ?, ?, ?)"
        ).bind(token, groupId, currentUser.sub, expiresAt).run();
        return json({
          inviteCode: token,
          inviteUrl: "barq://group/join?code=" + encodeURIComponent(token),
          expiresAt,
        }, 201);
      }

      const groupInviteAcceptMatch = path.match(new RegExp("^/api/groups/invites/([^/]+)/accept$"));
      if (method === "POST" && groupInviteAcceptMatch) {
        const token = groupInviteAcceptMatch[1];
        const invite = await env.DB.prepare(
          `SELECT i.group_id AS groupId, g.name
           FROM group_invites i JOIN chat_groups g ON g.id = i.group_id
           WHERE i.token = ? AND i.revoked_at IS NULL AND i.expires_at > ?`
        ).bind(token, new Date().toISOString()).first();
        if (!invite) return json({ error: "Invite link is invalid or expired" }, 404);
        await env.DB.prepare(
          "INSERT OR IGNORE INTO group_members (group_id, user_id) VALUES (?, ?)"
        ).bind(invite.groupId, currentUser.sub).run();
        return json({ message: "Joined group", groupId: invite.groupId, groupName: invite.name });
      }

      const groupMemberMatch = path.match(/^\/api\/groups\/([^/]+)\/members$/);
      if (method === "GET" && groupMemberMatch) {
        const groupId = groupMemberMatch[1];
        const member = await env.DB.prepare(
          "SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?"
        ).bind(groupId, currentUser.sub).first();
        if (!member) return json({ error: "Group not found" }, 404);
        await ensureProfilePhotos(env);
        const result = await env.DB.prepare(`
          SELECT u.id, u.username, u.display_name, u.phone, m.joined_at,
                 p.updated_at AS photo_updated_at,
                 CASE WHEN g.owner_id = u.id THEN 1 ELSE 0 END AS is_owner,
                 CASE WHEN g.owner_id = u.id THEN 'owner'
                      ELSE COALESCE(r.role, 'member') END AS role
          FROM group_members m
          JOIN users u ON u.id = m.user_id
          JOIN chat_groups g ON g.id = m.group_id
          LEFT JOIN profile_photos p ON p.user_id = u.id
          LEFT JOIN group_member_roles r
            ON r.group_id = m.group_id AND r.user_id = m.user_id
          WHERE m.group_id = ?
          ORDER BY is_owner DESC, role ASC, u.display_name ASC
        `).bind(groupId).all();
        return json({ members: result.results || [] });
      }

      if (method === "POST" && groupMemberMatch) {
        const groupId = groupMemberMatch[1];
        const body = await readJsonRequestLimited(request);
        const userId = String(body.userId || "").trim();
        // Owners and explicitly assigned admins may invite members. Ordinary
        // members cannot expand group access or invite arbitrary accounts.
        const group = await env.DB.prepare(
          "SELECT owner_id FROM chat_groups WHERE id = ?"
        ).bind(groupId).first();
        if (!group) return json({ error: "Group not found" }, 404);
        const actorRole = group.owner_id === currentUser.sub ? "owner" :
          (await env.DB.prepare(
            "SELECT role FROM group_member_roles WHERE group_id = ? AND user_id = ?"
          ).bind(groupId, currentUser.sub).first())?.role || "member";
        if (actorRole !== "owner" && actorRole !== "admin") {
          return json({ error: "Only group owners and admins can add members" }, 403);
        }
        if (!userId || userId.length > 128) return json({ error: "Invalid user id" }, 400);
        const target = await env.DB.prepare("SELECT id FROM users WHERE id = ?").bind(userId).first();
        if (!target) return json({ error: "User not found" }, 404);
        await env.DB.prepare(
          "INSERT OR IGNORE INTO group_members (group_id, user_id) VALUES (?, ?)"
        ).bind(groupId, userId).run();
        return json({ message: "Member added", role: "member" }, 201);
      }

      // Only the owner can promote/demote admins. The owner role is implicit
      // and cannot be assigned or removed through this endpoint.
      const groupRoleMatch = path.match(/^\/api\/groups\/([^/]+)\/members\/([^/]+)\/role$/);
      if (method === "POST" && groupRoleMatch) {
        const groupId = groupRoleMatch[1];
        const targetUserId = groupRoleMatch[2];
        const body = await readJsonRequestLimited(request);
        const role = String(body.role || "").trim().toLowerCase();
        if (role !== "admin" && role !== "member") {
          return json({ error: "Role must be admin or member" }, 400);
        }
        const group = await env.DB.prepare(
          "SELECT owner_id FROM chat_groups WHERE id = ?"
        ).bind(groupId).first();
        if (!group) return json({ error: "Group not found" }, 404);
        if (group.owner_id !== currentUser.sub) {
          return json({ error: "Only the group owner can manage admin roles" }, 403);
        }
        if (targetUserId === group.owner_id) {
          return json({ error: "The group owner role cannot be changed" }, 400);
        }
        const targetMember = await env.DB.prepare(
          "SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?"
        ).bind(groupId, targetUserId).first();
        if (!targetMember) return json({ error: "Group member not found" }, 404);
        if (role === "admin") {
          await env.DB.prepare(`
            INSERT INTO group_member_roles (group_id, user_id, role, updated_at)
            VALUES (?, ?, 'admin', CURRENT_TIMESTAMP)
            ON CONFLICT(group_id, user_id)
            DO UPDATE SET role = 'admin', updated_at = CURRENT_TIMESTAMP
          `).bind(groupId, targetUserId).run();
        } else {
          await env.DB.prepare(
            "DELETE FROM group_member_roles WHERE group_id = ? AND user_id = ?"
          ).bind(groupId, targetUserId).run();
        }
        return json({ message: "Member role updated", userId: targetUserId, role });
      }

      // Only the current owner can transfer ownership to an existing group member.
      const groupOwnershipMatch = path.match(/^\/api\/groups\/([^/]+)\/owner$/);
      if (method === "POST" && groupOwnershipMatch) {
        const groupId = groupOwnershipMatch[1];
        const body = await readJsonRequestLimited(request);
        const targetUserId = String(body.userId || "").trim();
        if (!targetUserId || targetUserId.length > 128 || targetUserId === currentUser.sub) {
          return json({ error: "Choose another valid group member as the new owner" }, 400);
        }
        // A production compatibility VIEW may route this UPDATE through an
        // INSTEAD OF trigger. SQLite changes() reports zero for view-triggered
        // writes even when the underlying groups row was updated, so verify
        // the authoritative owner value instead of relying on meta.changes.
        await env.DB.batch([
          env.DB.prepare(
            `UPDATE chat_groups
             SET owner_id = ?
             WHERE id = ? AND owner_id = ?
               AND EXISTS (
                 SELECT 1 FROM group_members
                 WHERE group_id = ? AND user_id = ?
               )`
          ).bind(targetUserId, groupId, currentUser.sub, groupId, targetUserId),
          env.DB.prepare(
            `DELETE FROM group_member_roles
             WHERE group_id = ? AND user_id IN (?, ?)
               AND EXISTS (
                 SELECT 1 FROM chat_groups
                 WHERE id = ? AND owner_id = ?
               )`
          ).bind(groupId, currentUser.sub, targetUserId, groupId, targetUserId)
        ]);
        const transferredGroup = await env.DB.prepare(
          "SELECT owner_id FROM chat_groups WHERE id = ?"
        ).bind(groupId).first();
        if (transferredGroup?.owner_id !== targetUserId) {
          return json({ error: "Group not found, ownership changed, or target is not a member" }, 409);
        }
        return json({ message: "Group ownership transferred", ownerId: targetUserId });
      }

      // Members may leave themselves; owners can remove any non-owner member,
      // while admins can remove ordinary members but not fellow admins.
      const groupMemberActionMatch = path.match(/^\/api\/groups\/([^/]+)\/members\/([^/]+)$/);
      if (method === "DELETE" && groupMemberActionMatch) {
        const groupId = groupMemberActionMatch[1];
        const targetUserId = groupMemberActionMatch[2];
        const group = await env.DB.prepare(
          "SELECT owner_id FROM chat_groups WHERE id = ?"
        ).bind(groupId).first();
        if (!group) return json({ error: "Group not found" }, 404);
        if (targetUserId === group.owner_id) {
          return json({ error: "The group owner cannot leave or be removed before ownership is transferred" }, 403);
        }
        const target = await env.DB.prepare(
          "SELECT role FROM group_member_roles WHERE group_id = ? AND user_id = ?"
        ).bind(groupId, targetUserId).first();
        const targetExists = await env.DB.prepare(
          "SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?"
        ).bind(groupId, targetUserId).first();
        if (!targetExists) return json({ error: "Group member not found" }, 404);
        const actorRole = group.owner_id === currentUser.sub ? "owner" :
          (await env.DB.prepare(
            "SELECT role FROM group_member_roles WHERE group_id = ? AND user_id = ?"
          ).bind(groupId, currentUser.sub).first())?.role || "member";
        const selfLeave = targetUserId === currentUser.sub;
        if (!selfLeave && actorRole !== "owner" &&
            !(actorRole === "admin" && (target?.role || "member") === "member")) {
          return json({ error: "You do not have permission to remove this member" }, 403);
        }
        await env.DB.batch([
          env.DB.prepare(
            "DELETE FROM group_member_roles WHERE group_id = ? AND user_id = ?"
          ).bind(groupId, targetUserId),
          env.DB.prepare(
            "DELETE FROM group_members WHERE group_id = ? AND user_id = ?"
          ).bind(groupId, targetUserId)
        ]);
        return json({ message: selfLeave ? "You left the group" : "Member removed", userId: targetUserId });
      }

            // Group reactions and personal pins are available only to current group members.
      const groupInteractionMatch = path.match(/^\/api\/groups\/([^/]+)\/messages\/([^/]+)\/(reactions|pin)$/);
      if (groupInteractionMatch && (method === "POST" || method === "DELETE")) {
        const groupId = groupInteractionMatch[1];
        const messageId = groupInteractionMatch[2];
        const action = groupInteractionMatch[3];
        const member = await env.DB.prepare(
          "SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?"
        ).bind(groupId, currentUser.sub).first();
        if (!member) return json({ error: "Group not found" }, 404);
        const target = await env.DB.prepare(
          "SELECT id FROM group_messages WHERE id = ? AND group_id = ?"
        ).bind(messageId, groupId).first();
        if (!target) return json({ error: "Message not found" }, 404);
        if (action === "reactions") {
          const allowed = ["👍", "❤️", "😂", "😮", "😢", "😡", "🎉", "🔥"];
          let emoji = "";
          if (method === "POST") {
            const body = await readJsonRequestLimited(request);
            emoji = String(body.emoji || "");
          } else {
            emoji = url.searchParams.get("emoji") || "";
          }
          if (!allowed.includes(emoji)) return json({ error: "Unsupported reaction" }, 400);
          if (method === "POST") {
            await env.DB.prepare(
              "INSERT OR IGNORE INTO message_reactions (scope_type, scope_id, message_id, user_id, emoji) VALUES ('group', ?, ?, ?, ?)"
            ).bind(groupId, messageId, currentUser.sub, emoji).run();
          } else {
            await env.DB.prepare(
              "DELETE FROM message_reactions WHERE scope_type = 'group' AND scope_id = ? AND message_id = ? AND user_id = ? AND emoji = ?"
            ).bind(groupId, messageId, currentUser.sub, emoji).run();
          }
          return json({ message: "Reaction updated", messageId, emoji, active: method === "POST" });
        }
        if (method === "POST") {
          await env.DB.prepare(
            "INSERT OR IGNORE INTO pinned_messages (scope_type, scope_id, message_id, pinned_by) VALUES ('group', ?, ?, ?)"
          ).bind(groupId, messageId, currentUser.sub).run();
        } else {
          await env.DB.prepare(
            "DELETE FROM pinned_messages WHERE scope_type = 'group' AND scope_id = ? AND message_id = ? AND pinned_by = ?"
          ).bind(groupId, messageId, currentUser.sub).run();
        }
        return json({ message: method === "POST" ? "Message pinned" : "Pin removed", messageId, pinned: method === "POST" });
      }

      // Group members may delete only messages they authored.
      const groupMessageActionMatch = path.match(/^\/api\/groups\/([^/]+)\/messages\/([^/]+)$/);
      if ((method === "DELETE" || method === "PATCH") && groupMessageActionMatch) {
        const groupId = groupMessageActionMatch[1];
        const messageId = groupMessageActionMatch[2];
        const member = await env.DB.prepare(
          "SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?"
        ).bind(groupId, currentUser.sub).first();
        if (!member) return json({ error: "Group not found" }, 404);
        if (method === "DELETE" && url.searchParams.get("scope") === "me") {
          await env.DB.prepare(`
            CREATE TABLE IF NOT EXISTS group_hidden_messages (
              group_id TEXT NOT NULL,
              message_id TEXT NOT NULL,
              user_id TEXT NOT NULL,
              hidden_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
              PRIMARY KEY (group_id, message_id, user_id)
            )
          `).run();
          const target = await env.DB.prepare(
            "SELECT id FROM group_messages WHERE id = ? AND group_id = ?"
          ).bind(messageId, groupId).first();
          if (!target) return json({ error: "Message not found" }, 404);
          await env.DB.prepare(
            "INSERT OR IGNORE INTO group_hidden_messages (group_id, message_id, user_id) VALUES (?, ?, ?)"
          ).bind(groupId, messageId, currentUser.sub).run();
          return json({ message: "Message hidden for this account", id: messageId, scope: "me" });
        }
        const owned = await env.DB.prepare(
          "SELECT id, body FROM group_messages WHERE id = ? AND group_id = ? AND sender_id = ?"
        ).bind(messageId, groupId, currentUser.sub).first();
        if (!owned) return json({ error: "Message not found or cannot be changed" }, 404);
        if (method === "PATCH") {
          const body = await readJsonRequestLimited(request);
          const message = String(body.body || "").trim();
          if (!message || message.length > 5000) return json({ error: "Invalid message" }, 400);
          const attachment = parseMessageAttachment(owned.body);
          if (attachment) {
            const expiresAt = new Date().toISOString();
            await env.DB.prepare("CREATE TABLE IF NOT EXISTS media_expirations (object_key TEXT PRIMARY KEY, expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
            await env.DB.prepare("CREATE TABLE IF NOT EXISTS media_access (object_key TEXT PRIMARY KEY, owner_id TEXT NOT NULL, recipient_id TEXT, group_id TEXT, file_name TEXT NOT NULL, content_type TEXT NOT NULL, expires_at TEXT NOT NULL)").run();
            await env.DB.batch([
              env.DB.prepare("INSERT INTO media_expirations (object_key, expires_at) VALUES (?, ?) ON CONFLICT(object_key) DO UPDATE SET expires_at = excluded.expires_at").bind(attachment.attachmentId, expiresAt),
              env.DB.prepare(
                `INSERT INTO media_access (object_key, owner_id, recipient_id, group_id, file_name, content_type, expires_at)
                 VALUES (?, ?, NULL, ?, ?, ?, ?)
                 ON CONFLICT(object_key) DO UPDATE SET owner_id = excluded.owner_id,
                   recipient_id = NULL, group_id = excluded.group_id, file_name = excluded.file_name,
                   content_type = excluded.content_type, expires_at = excluded.expires_at`
              ).bind(attachment.attachmentId, currentUser.sub, groupId, attachment.fileName, attachment.contentType, expiresAt),
              env.DB.prepare("UPDATE group_messages SET body = ?, edited_at = CURRENT_TIMESTAMP WHERE id = ? AND group_id = ? AND sender_id = ?").bind(message, messageId, groupId, currentUser.sub)
            ]);
          } else {
            await env.DB.prepare(
              "UPDATE group_messages SET body = ?, edited_at = CURRENT_TIMESTAMP WHERE id = ? AND group_id = ? AND sender_id = ?"
            ).bind(message, messageId, groupId, currentUser.sub).run();
          }
          return json({ message: "Message updated", id: messageId, body: message, editedAt: true });
        }
        // Remove per-message interaction metadata in the same D1 batch as the
        // owned message deletion; these tables intentionally have no message FK.
        const attachment = parseMessageAttachment(owned.body);
        const deletionStatements = [];
        if (attachment) {
          const expiresAt = new Date().toISOString();
          await env.DB.prepare("CREATE TABLE IF NOT EXISTS media_expirations (object_key TEXT PRIMARY KEY, expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
          await env.DB.prepare("CREATE TABLE IF NOT EXISTS media_access (object_key TEXT PRIMARY KEY, owner_id TEXT NOT NULL, recipient_id TEXT, group_id TEXT, file_name TEXT NOT NULL, content_type TEXT NOT NULL, expires_at TEXT NOT NULL)").run();
          deletionStatements.push(
            env.DB.prepare("INSERT INTO media_expirations (object_key, expires_at) VALUES (?, ?) ON CONFLICT(object_key) DO UPDATE SET expires_at = excluded.expires_at").bind(attachment.attachmentId, expiresAt),
            env.DB.prepare(
              `INSERT INTO media_access (object_key, owner_id, recipient_id, group_id, file_name, content_type, expires_at)
               VALUES (?, ?, NULL, ?, ?, ?, ?)
               ON CONFLICT(object_key) DO UPDATE SET owner_id = excluded.owner_id,
                 recipient_id = NULL, group_id = excluded.group_id, file_name = excluded.file_name,
                 content_type = excluded.content_type, expires_at = excluded.expires_at`
            ).bind(attachment.attachmentId, currentUser.sub, groupId, attachment.fileName, attachment.contentType, expiresAt)
          );
        }
        deletionStatements.push(
          env.DB.prepare("DELETE FROM message_reactions WHERE scope_type = 'group' AND scope_id = ? AND message_id = ?").bind(groupId, messageId),
          env.DB.prepare("DELETE FROM pinned_messages WHERE scope_type = 'group' AND scope_id = ? AND message_id = ?").bind(groupId, messageId),
          env.DB.prepare("DELETE FROM group_messages WHERE id = ? AND group_id = ? AND sender_id = ?").bind(messageId, groupId, currentUser.sub)
        );
        const deletion = await env.DB.batch(deletionStatements);
        if (Number(deletion?.[deletion.length - 1]?.meta?.changes || 0) !== 1) {
          return json({ error: "Message not found or cannot be changed" }, 404);
        }
        return json({ message: "Message deleted", id: messageId });
      }

const groupMessageSearchMatch = path.match(/^\/api\/groups\/([^/]+)\/messages\/search$/);
      if (method === "GET" && groupMessageSearchMatch) {
        const groupId = groupMessageSearchMatch[1];
        const query = (url.searchParams.get("q") || "").trim();
        if (query.length < 2 || query.length > 100) {
          return json({ error: "Search query must be between 2 and 100 characters" }, 400);
        }
        const before = url.searchParams.get("before");
        const beforeId = url.searchParams.get("beforeId");
        if ((before && (!beforeId || before.length > 64 || beforeId.length > 128)) ||
            (!before && beforeId)) return json({ error: "Invalid search cursor" }, 400);
        const member = await env.DB.prepare(
          "SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?"
        ).bind(groupId, currentUser.sub).first();
        if (!member) return json({ error: "Group not found" }, 404);
        if (!(await consumeLoginAttempt(env, "message-search-group", currentUser.sub + ":" + groupId, 40))) {
          return new Response(JSON.stringify({ error: "Too many message searches. Please try again in 15 minutes." }), {
            status: 429, headers: { ...corsHeaders, "Retry-After": "900" }
          });
        }
        const requestedLimit = Number(url.searchParams.get("limit") || 30);
        const limit = Number.isInteger(requestedLimit) ? Math.min(50, Math.max(1, requestedLimit)) : 30;
        const cursorClause = before ? "AND (gm.created_at < ? OR (gm.created_at = ? AND gm.id < ?))" : "";
        await ensureProfilePhotos(env);
        const statement = env.DB.prepare(`
          SELECT gm.id, gm.group_id, gm.sender_id, gm.body, gm.created_at,
                 gm.reply_to_id, gm.reply_to_body, gm.reply_to_sender_id, gm.edited_at,
                 u.username, u.display_name, p.updated_at AS photo_updated_at
          FROM group_messages gm
          JOIN users u ON u.id = gm.sender_id
          LEFT JOIN profile_photos p ON p.user_id = gm.sender_id
          WHERE gm.group_id = ? AND instr(lower(gm.body), lower(?)) > 0 ${cursorClause}
          ORDER BY gm.created_at DESC, gm.id DESC
          LIMIT ?
        `);
        const result = before
          ? await statement.bind(groupId, query, before, before, beforeId, limit + 1).all()
          : await statement.bind(groupId, query, limit + 1).all();
        const rows = result.results || [];
        const hasMore = rows.length > limit;
        const messages = hasMore ? rows.slice(0, limit) : rows;
        const oldest = messages[messages.length - 1];
        return json({
          messages, query, hasMore,
          nextCursor: hasMore && oldest ? { before: oldest.created_at, beforeId: oldest.id } : null
        });
      }


      // On-demand group summary. Membership is checked before reading any message.
      const groupSummaryMatch = path.match(/^\/api\/groups\/([^/]+)\/summary$/);
      if (method === "POST" && groupSummaryMatch) {
        const groupId = groupSummaryMatch[1];
        const member = await env.DB.prepare(
          "SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?"
        ).bind(groupId, currentUser.sub).first();
        if (!member) return json({ error: "Group not found" }, 404);
        if (!(await consumeLoginAttempt(env, "conversation-summary", currentUser.sub, 5))) {
          return json({ error: "تم بلوغ حد الملخصات؛ حاول بعد 15 دقيقة." }, 429);
        }
        const result = await env.DB.prepare(`
          SELECT gm.sender_id, u.display_name, gm.body, gm.created_at
          FROM group_messages gm
          JOIN users u ON u.id = gm.sender_id
          WHERE gm.group_id = ?
          ORDER BY gm.created_at DESC, gm.id DESC
          LIMIT 60
        `).bind(groupId).all();
        return createConversationSummary(env, result.results || [], "محادثة جماعية");
      }

      const groupMessagesMatch = path.match(/^\/api\/groups\/([^/]+)\/messages$/);
      if (groupMessagesMatch) {
        const groupId = groupMessagesMatch[1];
        const member = await env.DB.prepare(
          "SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?"
        ).bind(groupId, currentUser.sub).first();
        if (!member) return json({ error: "Group not found" }, 404);
        if (method === "GET") {
          await env.DB.prepare(`
            CREATE TABLE IF NOT EXISTS group_hidden_messages (
              group_id TEXT NOT NULL,
              message_id TEXT NOT NULL,
              user_id TEXT NOT NULL,
              hidden_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
              PRIMARY KEY (group_id, message_id, user_id)
            )
          `).run();
          await env.DB.prepare(`
            CREATE TABLE IF NOT EXISTS group_message_reads (
              message_id TEXT NOT NULL,
              user_id TEXT NOT NULL,
              read_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
              PRIMARY KEY (message_id, user_id),
              FOREIGN KEY (message_id) REFERENCES group_messages(id) ON DELETE CASCADE,
              FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )
          `).run();
          const requestedLimit = Number(url.searchParams.get("limit") || 100);
          const limit = Number.isInteger(requestedLimit)
            ? Math.min(100, Math.max(1, requestedLimit)) : 100;
          const before = url.searchParams.get("before");
          const beforeId = url.searchParams.get("beforeId");
          if ((before && (!beforeId || before.length > 64 || beforeId.length > 128)) ||
              (!before && beforeId)) {
            return json({ error: "Invalid message cursor" }, 400);
          }
          const cursorClause = before ? "AND (gm.created_at < ? OR (gm.created_at = ? AND gm.id < ?))" : "";
          await ensureProfilePhotos(env);
          const statement = env.DB.prepare(`
            SELECT * FROM (
              SELECT gm.id, gm.group_id, gm.sender_id, gm.body, gm.created_at,
                     gm.reply_to_id, gm.reply_to_body, gm.reply_to_sender_id, gm.edited_at,
                     u.username, u.display_name, p.updated_at AS photo_updated_at
              FROM group_messages gm
              JOIN users u ON u.id = gm.sender_id
              LEFT JOIN profile_photos p ON p.user_id = u.id
              WHERE gm.group_id = ?
                AND NOT EXISTS (
                  SELECT 1 FROM group_hidden_messages ghm
                  WHERE ghm.group_id = gm.group_id
                    AND ghm.message_id = gm.id
                    AND ghm.user_id = ?
                ) ${cursorClause}
              ORDER BY gm.created_at DESC, gm.id DESC
              LIMIT ?
            )
            ORDER BY created_at ASC, id ASC
          `);
          const result = before
            ? await statement.bind(groupId, currentUser.sub, before, before, beforeId, limit + 1).all()
            : await statement.bind(groupId, currentUser.sub, limit + 1).all();
          const rows = result.results || [];
          const hasMore = rows.length > limit;
          const messages = hasMore ? rows.slice(1) : rows;
          if (messages.length) {
            const ids = messages.map(item => item.id);
            const placeholders = ids.map(() => "?").join(",");
            await env.DB.prepare(`
              INSERT OR IGNORE INTO group_message_reads (message_id, user_id)
              SELECT id, ? FROM group_messages
              WHERE group_id = ? AND sender_id != ? AND id IN (${placeholders})
            `).bind(currentUser.sub, groupId, currentUser.sub, ...ids).run();
            const [reactionRows, pinRows, readRows] = await Promise.all([
              env.DB.prepare(`SELECT mr.message_id, mr.emoji, mr.user_id, u.display_name
                FROM message_reactions mr JOIN users u ON u.id = mr.user_id
                WHERE mr.scope_type = 'group' AND scope_id = ? AND message_id IN (${placeholders})`)
                .bind(groupId, ...ids).all(),
              env.DB.prepare(`SELECT message_id FROM pinned_messages
                WHERE scope_type = 'group' AND scope_id = ? AND pinned_by = ? AND message_id IN (${placeholders})`)
                .bind(groupId, currentUser.sub, ...ids).all(),
              env.DB.prepare(`SELECT message_id, COUNT(*) AS seen_count FROM group_message_reads
                WHERE message_id IN (${placeholders}) GROUP BY message_id`)
                .bind(...ids).all()
            ]);
            const reactionMap = new Map();
            for (const reaction of reactionRows.results || []) {
              if (!reactionMap.has(reaction.message_id)) reactionMap.set(reaction.message_id, []);
              reactionMap.get(reaction.message_id).push({ emoji: reaction.emoji, user_id: reaction.user_id, display_name: reaction.display_name });
            }
            const pinnedIds = new Set((pinRows.results || []).map(item => item.message_id));
            const seenCounts = new Map((readRows.results || []).map(item => [item.message_id, Number(item.seen_count || 0)]));
            for (const item of messages) {
              item.reactions = reactionMap.get(item.id) || [];
              item.is_pinned = pinnedIds.has(item.id);
              item.seen_count = seenCounts.get(item.id) || 0;
            }
          }
          const oldest = messages[0];
          return json({
            messages,
            hasMore,
            nextCursor: hasMore && oldest
              ? { before: oldest.created_at, beforeId: oldest.id } : null
          });
        }
        if (method === "POST") {
          const body = await readJsonRequestLimited(request);
          const message = String(body.body || "").trim();
          if (!message || message.length > 5000) return json({ error: "Invalid message" }, 400);
          const replyToId = body.replyToId == null ? "" : String(body.replyToId).trim();
          let reply = { id: null, body: null, sender_id: null };
          if (replyToId) {
            if (replyToId.length > 128) return json({ error: "Invalid reply target" }, 400);
            const target = await env.DB.prepare(
              "SELECT id, body, sender_id FROM group_messages WHERE id = ? AND group_id = ?"
            ).bind(replyToId, groupId).first();
            if (!target) return json({ error: "Reply target not found in this group" }, 404);
            reply = { id: target.id, body: String(target.body || "").slice(0, 500), sender_id: target.sender_id };
          }
          const id = crypto.randomUUID();
          await env.DB.prepare(
            `INSERT INTO group_messages
             (id, group_id, sender_id, body, reply_to_id, reply_to_body, reply_to_sender_id)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          ).bind(id, groupId, currentUser.sub, message, reply.id, reply.body, reply.sender_id).run();
          const pushTask = (async () => {
            try {
              const [group, recipients, sender] = await Promise.all([
                env.DB.prepare("SELECT name FROM chat_groups WHERE id = ?").bind(groupId).first(),
                env.DB.prepare("SELECT user_id FROM group_members WHERE group_id = ? AND user_id != ?")
                  .bind(groupId, currentUser.sub).all(),
                env.DB.prepare("SELECT display_name FROM users WHERE id = ?").bind(currentUser.sub).first()
              ]);
              await Promise.all((recipients.results || []).map(item =>
                sendSirajPush(
                  env, item.user_id, currentUser.sub,
                  sender?.display_name || "مستخدم برق", message,
                  { category: "groups", groupId, groupName: group?.name || "مجموعة برق" }
                )
              ));
            } catch (notificationError) {
              console.error("Group message notification dispatch failed:", notificationError);
            }
          })();
          if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(pushTask);
          else await pushTask;
          return json({ message: "Message sent", id }, 201);
        }
      }

      // Send message
      if (method === "POST" && path === "/api/messages") {
        const body = await readJsonRequestLimited(request);

        const receiverId = String(body.receiverId || "").trim();
        const message = String(body.body || "").trim();

        if (!receiverId || !message) {
          return json({
            error: "Receiver and message are required"
          }, 400);
        }

        if (message.length > 5000) {
          return json({ error: "Message is too long" }, 400);
        }

        if (receiverId === currentUser.sub) {
          return json({ error: "Cannot message yourself" }, 400);
        }

        const friendship = await env.DB.prepare(
          `SELECT 1 FROM friendships
           WHERE user_id = ? AND friend_id = ?`
        ).bind(currentUser.sub, receiverId).first();

        if (!friendship) {
          return json({
            error: "You can only message friends"
          }, 403);
        }
        if (await isBlockedPair(currentUser.sub, receiverId)) return json({ error: "Private communication is unavailable" }, 403);

        // The Android offline outbox retries with the same 128-bit client ID.
        // Persist that ID as the message primary key so a lost HTTP response
        // cannot create duplicate messages when the outbox retries.
        const clientMessageId = body.clientMessageId == null
          ? "" : String(body.clientMessageId).trim().toLowerCase();
        if (clientMessageId && !/^[a-f0-9]{32}$/.test(clientMessageId)) {
          return json({ error: "Invalid client message ID" }, 400);
        }
        const id = clientMessageId || crypto.randomUUID();

        const replyToId = body.replyToId == null ? "" : String(body.replyToId).trim();
        let reply = { id: null, body: null, sender_id: null };
        if (replyToId) {
          if (replyToId.length > 128) return json({ error: "Invalid reply target" }, 400);
          const target = await env.DB.prepare(
            `SELECT id, body, sender_id FROM messages
             WHERE id = ? AND (
               (sender_id = ? AND receiver_id = ?) OR
               (sender_id = ? AND receiver_id = ?)
             )
               AND NOT EXISTS (
                 SELECT 1 FROM hidden_private_messages hm
                 WHERE hm.user_id = ? AND hm.message_id = messages.id
               )`
          ).bind(replyToId, currentUser.sub, receiverId, receiverId, currentUser.sub, currentUser.sub).first();
          if (!target) return json({ error: "Reply target not found in this conversation" }, 404);
          reply = { id: target.id, body: String(target.body || "").slice(0, 500), sender_id: target.sender_id };
        }

        const inserted = await env.DB.prepare(
          `INSERT INTO messages
           (id, sender_id, receiver_id, body, reply_to_id, reply_to_body, reply_to_sender_id)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO NOTHING`
        ).bind(id, currentUser.sub, receiverId, message, reply.id, reply.body, reply.sender_id).run();

        if (Number(inserted?.meta?.changes || 0) === 0) {
          const existing = await env.DB.prepare(
            "SELECT sender_id, receiver_id, body, reply_to_id FROM messages WHERE id = ?"
          ).bind(id).first();
          if (!existing || existing.sender_id !== currentUser.sub ||
              existing.receiver_id !== receiverId || existing.body !== message ||
              (existing.reply_to_id || "") !== (reply.id || "")) {
            return json({ error: "Client message ID conflict" }, 409);
          }
          // An idempotent retry is not a new message. In particular, it must
          // not restore a conversation that the user hid after the original
          // request was accepted but before its response reached the device.
          return json({ message: "Message already accepted", id, duplicate: true });
        }

        // A new message restores the chat row for both participants without
        // restoring any messages they previously cleared or deleted locally.
        await env.DB.batch([
          env.DB.prepare(`
            INSERT INTO private_conversation_state (user_id, peer_id, hidden_at, updated_at)
            VALUES (?, ?, NULL, CURRENT_TIMESTAMP)
            ON CONFLICT(user_id, peer_id) DO UPDATE SET hidden_at = NULL, updated_at = CURRENT_TIMESTAMP
          `).bind(currentUser.sub, receiverId),
          env.DB.prepare(`
            INSERT INTO private_conversation_state (user_id, peer_id, hidden_at, updated_at)
            VALUES (?, ?, NULL, CURRENT_TIMESTAMP)
            ON CONFLICT(user_id, peer_id) DO UPDATE SET hidden_at = NULL, updated_at = CURRENT_TIMESTAMP
          `).bind(receiverId, currentUser.sub)
        ]);

        // Persisted messages are acknowledged immediately. Push delivery runs
        // after the response so FCM latency never delays the sender's chat UI.
        const pushTask = (async () => {
          try {
            const sender = await env.DB.prepare(
              "SELECT display_name FROM users WHERE id = ?"
            ).bind(currentUser.sub).first();
            await sendSirajPush(
              env, receiverId, currentUser.sub,
              sender?.display_name || currentUser.username, message
            );
          } catch (notificationError) {
            console.error("Private message notification dispatch failed:", notificationError);
          }
        })();
        if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(pushTask);
        else await pushTask;

        return json({
          message: "Message sent",
          id
        }, 201);
      }


      // On-demand private conversation summary. Only the two current contacts may request it.
      const privateSummaryMatch = path.match(/^\/api\/messages\/([^/]+)\/summary$/);
      if (method === "POST" && privateSummaryMatch) {
        let friendId;
        try { friendId = decodeURIComponent(privateSummaryMatch[1]); } catch (_) {
          return json({ error: "Invalid conversation identifier" }, 400);
        }
        if (!friendId || friendId.length > 128 || friendId === currentUser.sub) {
          return json({ error: "Invalid conversation identifier" }, 400);
        }
        const friendship = await env.DB.prepare(
          "SELECT 1 FROM friendships WHERE user_id = ? AND friend_id = ?"
        ).bind(currentUser.sub, friendId).first();
        if (!friendship || await isBlockedPair(currentUser.sub, friendId)) return json({ error: "Conversation access denied" }, 403);
        if (!(await consumeLoginAttempt(env, "conversation-summary", currentUser.sub, 5))) {
          return json({ error: "تم بلوغ حد الملخصات؛ حاول بعد 15 دقيقة." }, 429);
        }
        const result = await env.DB.prepare(`
          SELECT m.sender_id, u.display_name, m.body, m.created_at
          FROM messages m
          JOIN users u ON u.id = m.sender_id
          WHERE ((m.sender_id = ? AND m.receiver_id = ?)
             OR (m.sender_id = ? AND m.receiver_id = ?))
            AND NOT EXISTS (
              SELECT 1 FROM hidden_private_messages hm
              WHERE hm.user_id = ? AND hm.message_id = m.id
            )
          ORDER BY m.created_at DESC, m.id DESC
          LIMIT 60
        `).bind(currentUser.sub, friendId, friendId, currentUser.sub, currentUser.sub).all();
        return createConversationSummary(env, result.results || [], "محادثة فردية");
      }

      // Private reactions and pins are scoped to the two participants only.
      const privateInteractionMatch = path.match(/^\/api\/messages\/([^/]+)\/(reactions|pin)$/);
      if (privateInteractionMatch && (method === "POST" || method === "DELETE")) {
        const messageId = privateInteractionMatch[1];
        const action = privateInteractionMatch[2];
        const target = await env.DB.prepare(
          `SELECT sender_id, receiver_id FROM messages
           WHERE id = ? AND (sender_id = ? OR receiver_id = ?)
             AND NOT EXISTS (
               SELECT 1 FROM hidden_private_messages hm
               WHERE hm.user_id = ? AND hm.message_id = messages.id
             )`
        ).bind(messageId, currentUser.sub, currentUser.sub, currentUser.sub).first();
        if (!target) return json({ error: "Message not found" }, 404);
        const peerId = target.sender_id === currentUser.sub ? target.receiver_id : target.sender_id;
        const friendship = await env.DB.prepare(
          "SELECT 1 FROM friendships WHERE user_id = ? AND friend_id = ?"
        ).bind(currentUser.sub, peerId).first();
        if (!friendship) return json({ error: "Conversation access denied" }, 403);
        if (await isBlockedPair(currentUser.sub, peerId)) {
          return json({ error: "Private communication is unavailable" }, 403);
        }
        const scopeId = [target.sender_id, target.receiver_id].sort().join(":");
        if (action === "reactions") {
          const allowed = ["👍", "❤️", "😂", "😮", "😢", "😡", "🎉", "🔥"];
          const body = method === "POST" ? await readJsonRequestLimited(request) : null;
          const emoji = method === "POST" ? String(body.emoji || "") : (url.searchParams.get("emoji") || "");
          if (!allowed.includes(emoji)) return json({ error: "Unsupported reaction" }, 400);
          if (method === "POST") {
            await env.DB.prepare(
              "INSERT OR IGNORE INTO message_reactions (scope_type, scope_id, message_id, user_id, emoji) VALUES ('private', ?, ?, ?, ?)"
            ).bind(scopeId, messageId, currentUser.sub, emoji).run();
          } else {
            await env.DB.prepare(
              "DELETE FROM message_reactions WHERE scope_type = 'private' AND scope_id = ? AND message_id = ? AND user_id = ? AND emoji = ?"
            ).bind(scopeId, messageId, currentUser.sub, emoji).run();
          }
          return json({ message: "Reaction updated", messageId, emoji, active: method === "POST" });
        }
        if (method === "POST") {
          await env.DB.prepare(
            "INSERT OR IGNORE INTO pinned_messages (scope_type, scope_id, message_id, pinned_by) VALUES ('private', ?, ?, ?)"
          ).bind(scopeId, messageId, currentUser.sub).run();
        } else {
          await env.DB.prepare(
            "DELETE FROM pinned_messages WHERE scope_type = 'private' AND scope_id = ? AND message_id = ? AND pinned_by = ?"
          ).bind(scopeId, messageId, currentUser.sub).run();
        }
        return json({ message: method === "POST" ? "Message pinned" : "Pin removed", messageId, pinned: method === "POST" });
      }

      // Clear or delete a private conversation only for the authenticated account.
      // Individual message rows stay intact for the other participant.
      const privateConversationActionMatch = path.match(/^\/api\/conversations\/([^/]+)(\/clear)?$/);
      if (privateConversationActionMatch && (
        (method === "DELETE" && !privateConversationActionMatch[2]) ||
        (method === "POST" && privateConversationActionMatch[2] === "/clear")
      )) {
        let friendId;
        try { friendId = decodeURIComponent(privateConversationActionMatch[1]); } catch (_) {
          return json({ error: "Invalid conversation identifier" }, 400);
        }
        if (!friendId || friendId === currentUser.sub || friendId.length > 128) {
          return json({ error: "Invalid conversation identifier" }, 400);
        }
        const friendship = await env.DB.prepare(
          "SELECT 1 FROM friendships WHERE user_id = ? AND friend_id = ?"
        ).bind(currentUser.sub, friendId).first();
        if (!friendship) return json({ error: "Conversation not found" }, 404);
        const statements = [
          env.DB.prepare(`
            INSERT INTO hidden_private_messages (user_id, message_id, hide_reason)
            SELECT ?, id, 'clear' FROM messages
            WHERE (sender_id = ? AND receiver_id = ?)
               OR (sender_id = ? AND receiver_id = ?)
            ON CONFLICT(user_id, message_id) DO UPDATE SET hide_reason = 'clear'
          `).bind(currentUser.sub, currentUser.sub, friendId, friendId, currentUser.sub),
          env.DB.prepare(`
            INSERT INTO private_conversation_state (user_id, peer_id, hidden_at, updated_at)
            VALUES (?, ?, ${privateConversationActionMatch[2] ? "NULL" : "CURRENT_TIMESTAMP"}, CURRENT_TIMESTAMP)
            ON CONFLICT(user_id, peer_id) DO UPDATE SET
              hidden_at = excluded.hidden_at,
              updated_at = CURRENT_TIMESTAMP
          `).bind(currentUser.sub, friendId)
        ];
        await env.DB.batch(statements);
        return json({
          message: privateConversationActionMatch[2] ? "Conversation history cleared" : "Conversation deleted",
          peerId: friendId,
          hidden: !privateConversationActionMatch[2]
        });
      }

      // A sender may delete only their own private message.
      const privateMessageActionMatch = path.match(/^\/api\/messages\/([^/]+)$/);
      if ((method === "DELETE" || method === "PATCH") && privateMessageActionMatch) {
        const messageId = privateMessageActionMatch[1];
        // Per-user deletion hides this message only for the authenticated participant.
        if (method === "DELETE" && url.searchParams.get("scope") === "me") {
          const participantMessage = await env.DB.prepare(
            "SELECT id FROM messages WHERE id = ? AND (sender_id = ? OR receiver_id = ?)"
          ).bind(messageId, currentUser.sub, currentUser.sub).first();
          if (!participantMessage) return json({ error: "Message not found" }, 404);
          await env.DB.prepare(
            "INSERT INTO hidden_private_messages (user_id, message_id, hide_reason) VALUES (?, ?, 'message') ON CONFLICT(user_id, message_id) DO NOTHING"
          ).bind(currentUser.sub, messageId).run();
          return json({ message: "Message hidden for this account", id: messageId, scope: "me" });
        }
        const owned = await env.DB.prepare(
          `SELECT id, sender_id, receiver_id, body FROM messages
           WHERE id = ? AND sender_id = ?`
        ).bind(messageId, currentUser.sub).first();
        if (!owned) return json({ error: "Message not found or cannot be changed" }, 404);
        // Clearing a conversation hides its historical messages from this account:
        // stale edit/delete actions must not mutate those cleared records. A single
        // "hide for me" remains distinct and does not revoke sender-side deletion.
        const clearedMessage = await env.DB.prepare(
          "SELECT 1 FROM hidden_private_messages WHERE user_id = ? AND message_id = ? AND hide_reason = 'clear'"
        ).bind(currentUser.sub, messageId).first();
        if (clearedMessage) return json({ error: "Message not found or cannot be changed" }, 404);
        if (method === "PATCH") {
          const body = await readJsonRequestLimited(request);
          const message = String(body.body || "").trim();
          if (!message || message.length > 5000) return json({ error: "Invalid message" }, 400);
          const attachment = parseMessageAttachment(owned.body);
          if (attachment) {
            const expiresAt = new Date().toISOString();
            await env.DB.prepare("CREATE TABLE IF NOT EXISTS media_expirations (object_key TEXT PRIMARY KEY, expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
            await env.DB.prepare("CREATE TABLE IF NOT EXISTS media_access (object_key TEXT PRIMARY KEY, owner_id TEXT NOT NULL, recipient_id TEXT, group_id TEXT, file_name TEXT NOT NULL, content_type TEXT NOT NULL, expires_at TEXT NOT NULL)").run();
            await env.DB.batch([
              env.DB.prepare("INSERT INTO media_expirations (object_key, expires_at) VALUES (?, ?) ON CONFLICT(object_key) DO UPDATE SET expires_at = excluded.expires_at").bind(attachment.attachmentId, expiresAt),
              env.DB.prepare(
                `INSERT INTO media_access (object_key, owner_id, recipient_id, group_id, file_name, content_type, expires_at)
                 VALUES (?, ?, ?, NULL, ?, ?, ?)
                 ON CONFLICT(object_key) DO UPDATE SET owner_id = excluded.owner_id,
                   recipient_id = excluded.recipient_id, group_id = NULL, file_name = excluded.file_name,
                   content_type = excluded.content_type, expires_at = excluded.expires_at`
              ).bind(attachment.attachmentId, currentUser.sub, owned.receiver_id, attachment.fileName, attachment.contentType, expiresAt),
              env.DB.prepare("UPDATE messages SET body = ?, edited_at = CURRENT_TIMESTAMP WHERE id = ? AND sender_id = ?").bind(message, messageId, currentUser.sub)
            ]);
          } else {
            await env.DB.prepare(
              "UPDATE messages SET body = ?, edited_at = CURRENT_TIMESTAMP WHERE id = ? AND sender_id = ?"
            ).bind(message, messageId, currentUser.sub).run();
          }
          return json({ message: "Message updated", id: messageId, body: message, editedAt: true });
        }
        const scopeId = [owned.sender_id, owned.receiver_id].sort().join(":");
        // Keep deleted content from leaving orphan reactions or personal pins.
        const attachment = parseMessageAttachment(owned.body);
        const deletionStatements = [];
        if (attachment) {
          const expiresAt = new Date().toISOString();
          await env.DB.prepare("CREATE TABLE IF NOT EXISTS media_expirations (object_key TEXT PRIMARY KEY, expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
          await env.DB.prepare("CREATE TABLE IF NOT EXISTS media_access (object_key TEXT PRIMARY KEY, owner_id TEXT NOT NULL, recipient_id TEXT, group_id TEXT, file_name TEXT NOT NULL, content_type TEXT NOT NULL, expires_at TEXT NOT NULL)").run();
          deletionStatements.push(
            env.DB.prepare("INSERT INTO media_expirations (object_key, expires_at) VALUES (?, ?) ON CONFLICT(object_key) DO UPDATE SET expires_at = excluded.expires_at").bind(attachment.attachmentId, expiresAt),
            env.DB.prepare(
              `INSERT INTO media_access (object_key, owner_id, recipient_id, group_id, file_name, content_type, expires_at)
               VALUES (?, ?, ?, NULL, ?, ?, ?)
               ON CONFLICT(object_key) DO UPDATE SET owner_id = excluded.owner_id,
                 recipient_id = excluded.recipient_id, group_id = NULL, file_name = excluded.file_name,
                 content_type = excluded.content_type, expires_at = excluded.expires_at`
            ).bind(attachment.attachmentId, currentUser.sub, owned.receiver_id, attachment.fileName, attachment.contentType, expiresAt)
          );
        }
        deletionStatements.push(
          env.DB.prepare("DELETE FROM message_reactions WHERE scope_type = 'private' AND scope_id = ? AND message_id = ?").bind(scopeId, messageId),
          env.DB.prepare("DELETE FROM pinned_messages WHERE scope_type = 'private' AND scope_id = ? AND message_id = ?").bind(scopeId, messageId)
        );
        if (deletionStatements.length) await env.DB.batch(deletionStatements);
        // Execute the ownership-scoped message deletion as its own D1 statement.
        // This avoids relying on the final result metadata of a multi-statement batch.
        const deletedMessage = await env.DB.prepare(
          "DELETE FROM messages WHERE id = ? AND sender_id = ? RETURNING id"
        ).bind(messageId, currentUser.sub).first();
        if (!deletedMessage) {
          return json({ error: "Message not found or cannot be changed" }, 404);
        }
        return json({ message: "Message deleted", id: messageId });
      }

      // Search only within the authenticated private conversation.
      if (method === "GET" && path === "/api/messages/search") {
        const friendId = (url.searchParams.get("with") || "").trim();
        const query = (url.searchParams.get("q") || "").trim();
        if (!friendId) return json({ error: "Friend ID is required" }, 400);
        if (query.length < 2 || query.length > 100) {
          return json({ error: "Search query must be between 2 and 100 characters" }, 400);
        }
        const before = url.searchParams.get("before");
        const beforeId = url.searchParams.get("beforeId");
        if ((before && (!beforeId || before.length > 64 || beforeId.length > 128)) ||
            (!before && beforeId)) return json({ error: "Invalid search cursor" }, 400);
        const friendship = await env.DB.prepare(
          "SELECT 1 FROM friendships WHERE user_id = ? AND friend_id = ?"
        ).bind(currentUser.sub, friendId).first();
        if (!friendship) return json({ error: "You can only search chats with friends" }, 403);
        if (!(await consumeLoginAttempt(env, "message-search-private", currentUser.sub + ":" + friendId, 40))) {
          return new Response(JSON.stringify({ error: "Too many message searches. Please try again in 15 minutes." }), {
            status: 429, headers: { ...corsHeaders, "Retry-After": "900" }
          });
        }
        const requestedLimit = Number(url.searchParams.get("limit") || 30);
        const limit = Number.isInteger(requestedLimit) ? Math.min(50, Math.max(1, requestedLimit)) : 30;
        const cursorClause = before ? "AND (m.created_at < ? OR (m.created_at = ? AND m.id < ?))" : "";
        const statement = env.DB.prepare(`
          SELECT m.id, m.sender_id, m.receiver_id, m.body, m.created_at, m.read_at,
                 m.reply_to_id, m.reply_to_body, m.reply_to_sender_id, m.edited_at,
                 u.display_name, u.username
          FROM messages m
          JOIN users u ON u.id = m.sender_id
          WHERE ((m.sender_id = ? AND m.receiver_id = ?)
              OR (m.sender_id = ? AND m.receiver_id = ?))
            AND NOT EXISTS (
              SELECT 1 FROM hidden_private_messages hm
              WHERE hm.user_id = ? AND hm.message_id = m.id
            )
            AND instr(lower(m.body), lower(?)) > 0 ${cursorClause}
          ORDER BY m.created_at DESC, m.id DESC
          LIMIT ?
        `);
        const result = before
          ? await statement.bind(currentUser.sub, friendId, friendId, currentUser.sub, currentUser.sub, query, before, before, beforeId, limit + 1).all()
          : await statement.bind(currentUser.sub, friendId, friendId, currentUser.sub, currentUser.sub, query, limit + 1).all();
        const rows = result.results || [];
        const hasMore = rows.length > limit;
        const messages = hasMore ? rows.slice(0, limit) : rows;
        const oldest = messages[messages.length - 1];
        return json({
          messages, query, hasMore,
          nextCursor: hasMore && oldest ? { before: oldest.created_at, beforeId: oldest.id } : null
        });
      }

      // Get conversation messages
      if (method === "GET" && path === "/api/messages") {
        const friendId = (
          url.searchParams.get("with") || ""
        ).trim();

        if (!friendId) {
          return json({
            error: "Friend ID is required"
          }, 400);
        }

        const friendship = await env.DB.prepare(
          `SELECT 1 FROM friendships
           WHERE user_id = ? AND friend_id = ?`
        ).bind(currentUser.sub, friendId).first();

        if (!friendship) {
          return json({
            error: "You can only view chats with friends"
          }, 403);
        }
        if (await isBlockedPair(currentUser.sub, friendId)) return json({ error: "Private communication is unavailable" }, 403);

        const requestedLimit = Number(url.searchParams.get("limit") || 100);
        const limit = Number.isInteger(requestedLimit)
          ? Math.min(100, Math.max(1, requestedLimit)) : 100;
        const before = url.searchParams.get("before");
        const beforeId = url.searchParams.get("beforeId");
        if ((before && (!beforeId || before.length > 64 || beforeId.length > 128)) ||
            (!before && beforeId)) {
          return json({ error: "Invalid message cursor" }, 400);
        }
        const cursorClause = before
          ? "AND (created_at < ? OR (created_at = ? AND id < ?))" : "";
        const result = before
          ? await env.DB.prepare(
              `SELECT * FROM (
                 SELECT id, sender_id, receiver_id, body, created_at, read_at,
                        reply_to_id, reply_to_body, reply_to_sender_id, edited_at
                 FROM messages
                 WHERE ((sender_id = ? AND receiver_id = ?)
                    OR (sender_id = ? AND receiver_id = ?))
                   AND NOT EXISTS (
                     SELECT 1 FROM hidden_private_messages hm
                     WHERE hm.user_id = ? AND hm.message_id = messages.id
                   )
                   ${cursorClause}
                 ORDER BY created_at DESC, id DESC
                 LIMIT ?
               )
               ORDER BY created_at ASC, id ASC`
            ).bind(currentUser.sub, friendId, friendId, currentUser.sub, currentUser.sub,
              before, before, beforeId, limit + 1).all()
          : await env.DB.prepare(
              `SELECT * FROM (
                 SELECT id, sender_id, receiver_id, body, created_at, read_at,
                        reply_to_id, reply_to_body, reply_to_sender_id, edited_at
                 FROM messages
                 WHERE ((sender_id = ? AND receiver_id = ?)
                    OR (sender_id = ? AND receiver_id = ?))
                   AND NOT EXISTS (
                     SELECT 1 FROM hidden_private_messages hm
                     WHERE hm.user_id = ? AND hm.message_id = messages.id
                   )
                 ORDER BY created_at DESC, id DESC
                 LIMIT ?
               )
               ORDER BY created_at ASC, id ASC`
            ).bind(currentUser.sub, friendId, friendId, currentUser.sub, currentUser.sub, limit + 1).all();

        const rows = result.results || [];
        const hasMore = rows.length > limit;
        const messages = hasMore ? rows.slice(1) : rows;

        // Only mark messages in the page actually returned to this reader.
        // Older pages are marked when they are fetched, not prematurely.
        const privacy = await env.DB.prepare(
          "SELECT read_receipts FROM user_privacy WHERE user_id = ?"
        ).bind(currentUser.sub).first();
        if ((!privacy || privacy.read_receipts === 1) && messages.length) {
          const ids = messages.filter(item =>
            item.sender_id === friendId && item.receiver_id === currentUser.sub && !item.read_at
          ).map(item => item.id);
          if (ids.length) {
            await env.DB.prepare(
              `UPDATE messages SET read_at = CURRENT_TIMESTAMP
               WHERE sender_id = ? AND receiver_id = ? AND read_at IS NULL
                 AND id IN (${ids.map(() => "?").join(", ")})`
            ).bind(friendId, currentUser.sub, ...ids).run();
          }
        }

        if (messages.length) {
          const ids = messages.map(item => item.id);
          const placeholders = ids.map(() => "?").join(",");
          const scopeId = [currentUser.sub, friendId].sort().join(":");
          const [reactionRows, pinRows] = await Promise.all([
            env.DB.prepare(`SELECT mr.message_id, mr.emoji, mr.user_id, u.display_name
              FROM message_reactions mr JOIN users u ON u.id = mr.user_id
              WHERE mr.scope_type = 'private' AND scope_id = ? AND message_id IN (${placeholders})`)
              .bind(scopeId, ...ids).all(),
            env.DB.prepare(`SELECT message_id FROM pinned_messages
              WHERE scope_type = 'private' AND scope_id = ? AND pinned_by = ? AND message_id IN (${placeholders})`)
              .bind(scopeId, currentUser.sub, ...ids).all()
          ]);
          const reactionMap = new Map();
          for (const reaction of reactionRows.results || []) {
            if (!reactionMap.has(reaction.message_id)) reactionMap.set(reaction.message_id, []);
            reactionMap.get(reaction.message_id).push({ emoji: reaction.emoji, user_id: reaction.user_id, display_name: reaction.display_name });
          }
          const pinnedIds = new Set((pinRows.results || []).map(item => item.message_id));
          for (const item of messages) {
            item.reactions = reactionMap.get(item.id) || [];
            item.is_pinned = pinnedIds.has(item.id);
          }
        }
        const oldest = messages[0];
        return json({
          messages,
          hasMore,
          nextCursor: hasMore && oldest
            ? { before: oldest.created_at, beforeId: oldest.id } : null
        });
      }

      // Private media storage backed by the existing Tigris bucket (S3-compatible).
      if (path === "/api/media" && method === "POST") {
        if (!env.TIGRIS_ACCESS_KEY_ID || !env.TIGRIS_SECRET_ACCESS_KEY) {
          return json({ error: "Media storage credentials are not configured" }, 503);
        }
        const recipientId = (request.headers.get("X-Recipient-Id") || "").trim();
        const groupId = (request.headers.get("X-Group-Id") || "").trim();
        if ((recipientId ? 1 : 0) + (groupId ? 1 : 0) !== 1) {
          return json({ error: "Choose one conversation destination" }, 400);
        }
        if (recipientId) {
          if (await isBlockedPair(currentUser.sub, recipientId)) {
            return json({ error: "Private media sharing is unavailable" }, 403);
          }
          const friendship = await env.DB.prepare(
            "SELECT 1 FROM friendships WHERE user_id = ? AND friend_id = ?"
          ).bind(currentUser.sub, recipientId).first();
          if (!friendship) return json({ error: "Contact not found" }, 403);
        } else {
          const member = await env.DB.prepare(
            "SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?"
          ).bind(groupId, currentUser.sub).first();
          if (!member) return json({ error: "Group not found" }, 404);
        }
        const contentType = (request.headers.get("Content-Type") || "application/octet-stream").split(";")[0].toLowerCase();
        const allowedTypes = /^(image\/(jpeg|png|webp|gif)|video\/(mp4|webm|quicktime)|audio\/(mpeg|mp4|aac|wav|ogg|webm)|application\/(octet-stream|pdf|zip|msword|vnd\.ms-excel|vnd\.ms-powerpoint|vnd\.openxmlformats-officedocument\.[a-z0-9.]+)|text\/plain)$/;
        if (!allowedTypes.test(contentType)) return json({ error: "Unsupported media type" }, 415);
        const maxMediaBytes = 60 * 1024 * 1024;
        const declaredLength = Number(request.headers.get("Content-Length"));
        // Reject oversized uploads before buffering their body in Worker memory.
        if (Number.isFinite(declaredLength) && declaredLength > maxMediaBytes) {
          return json({ error: "File must be between 1 byte and 60 MB" }, 413);
        }
        const bytes = await readRequestBodyLimited(request, maxMediaBytes);
        if (!bytes || !bytes.byteLength) {
          return json({ error: "File must be between 1 byte and 60 MB" }, 413);
        }
        const suppliedName = safeFileName(request.headers.get("X-File-Name") || "attachment");
        const id = crypto.randomUUID();
        const key = currentUser.sub + "/" + id;
        // Chat attachments are retained until the user explicitly deletes them.
        // Keep the far-future sentinel consistent with resumable uploads.
        const expiresAt = "9999-12-31T23:59:59.999Z";
        await env.DB.prepare("CREATE TABLE IF NOT EXISTS media_expirations (object_key TEXT PRIMARY KEY, expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS media_access (
            object_key TEXT PRIMARY KEY,
            owner_id TEXT NOT NULL,
            recipient_id TEXT,
            group_id TEXT,
            file_name TEXT NOT NULL,
            content_type TEXT NOT NULL,
            expires_at TEXT NOT NULL
          )
        `).run();
                    const storageUrl = createObjectStorageUrl(env, key);
        const storage = createS3ObjectStorageProvider(env, AwsClient);
        const putResponse = await storage.fetch(storageUrl, {
          method: "PUT",
          headers: {
            "Content-Type": contentType,
            "x-amz-meta-ownerid": currentUser.sub,
            "x-amz-meta-recipientid": recipientId,
            "x-amz-meta-groupid": groupId,
            "x-amz-meta-filename": encodeURIComponent(suppliedName),
            "x-amz-meta-contenttype": contentType,
            "x-amz-meta-expiresat": expiresAt
          },
          body: bytes
        });
        if (!putResponse.ok) {
          return json({ error: "Media storage upload failed", storageStatus: putResponse.status }, 502);
        }
        let caption = "";
        try { caption = decodeURIComponent(request.headers.get("X-Caption") || "").trim(); }
        catch (_) { return json({ error: "Invalid media caption encoding" }, 400); }
        if (caption.length > 2000) return json({ error: "Media caption must not exceed 2000 characters" }, 400);
        const attachmentBody = JSON.stringify({
          type: "attachment",
          attachmentId: key,
          fileName: suppliedName,
          contentType,
          size: bytes.byteLength,
          caption
        });
        const messageId = crypto.randomUUID();
        try {
          await env.DB.prepare(
            "INSERT INTO media_access (object_key, owner_id, recipient_id, group_id, file_name, content_type, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
          ).bind(key, currentUser.sub, recipientId || null, groupId || null, suppliedName, contentType, expiresAt).run();
          if (recipientId) {
            await env.DB.prepare(
              "INSERT INTO messages (id, sender_id, receiver_id, body) VALUES (?, ?, ?, ?)"
            ).bind(messageId, currentUser.sub, recipientId, attachmentBody).run();
          } else {
            await env.DB.prepare(
              "INSERT INTO group_messages (id, group_id, sender_id, body) VALUES (?, ?, ?, ?)"
            ).bind(messageId, groupId, currentUser.sub, attachmentBody).run();
          }
          if (recipientId) {
            // A newly delivered private attachment is new conversation activity:
            // restore the chat row for both participants, but leave old locally
            // hidden messages hidden.
            await env.DB.batch([
              env.DB.prepare(`
                INSERT INTO private_conversation_state (user_id, peer_id, hidden_at, updated_at)
                VALUES (?, ?, NULL, CURRENT_TIMESTAMP)
                ON CONFLICT(user_id, peer_id) DO UPDATE SET hidden_at = NULL, updated_at = CURRENT_TIMESTAMP
              `).bind(currentUser.sub, recipientId),
              env.DB.prepare(`
                INSERT INTO private_conversation_state (user_id, peer_id, hidden_at, updated_at)
                VALUES (?, ?, NULL, CURRENT_TIMESTAMP)
                ON CONFLICT(user_id, peer_id) DO UPDATE SET hidden_at = NULL, updated_at = CURRENT_TIMESTAMP
              `).bind(recipientId, currentUser.sub)
            ]);
          }
        } catch (error) {
          // Roll back any chat row created before a later metadata/state failure.
          // The generated message ID and sender scope prevent touching other rows.
          try {
            if (recipientId) {
              await env.DB.prepare(
                "DELETE FROM messages WHERE id = ? AND sender_id = ?"
              ).bind(messageId, currentUser.sub).run();
            } else {
              await env.DB.prepare(
                "DELETE FROM group_messages WHERE id = ? AND sender_id = ?"
              ).bind(messageId, currentUser.sub).run();
            }
          } catch (_) {}
          // Revoke access immediately. If storage deletion fails, schedule a near-immediate
          // retry; successful chat attachments never enter the automatic expiry queue.
          let objectDeleted = false;
          try {
            const deleteResponse = await storage.fetch(storageUrl, { method: "DELETE" });
            objectDeleted = deleteResponse.ok || deleteResponse.status === 404;
          } catch (_) {}
          try {
            await env.DB.prepare("DELETE FROM media_access WHERE object_key = ?").bind(key).run();
            if (objectDeleted) {
              await env.DB.prepare("DELETE FROM media_expirations WHERE object_key = ?").bind(key).run();
            } else {
              await env.DB.prepare(
                "INSERT INTO media_expirations (object_key, expires_at) VALUES (?, ?) ON CONFLICT(object_key) DO UPDATE SET expires_at = excluded.expires_at"
              ).bind(key, new Date().toISOString()).run();
            }
          } catch (_) {}
          throw error;
        }

        // Deliver the same push notification behavior for attachment messages as for text.
        // Notification failures must never undo a successfully stored attachment message.
        try {
          const sender = await env.DB.prepare(
            "SELECT display_name FROM users WHERE id = ?"
          ).bind(currentUser.sub).first();
          const senderName = sender?.display_name || currentUser.username || "مستخدم برق";
          if (recipientId) {
            await sendSirajPush(env, recipientId, currentUser.sub, senderName, "أرسل مرفقًا");
          } else {
            const [group, recipients] = await Promise.all([
              env.DB.prepare("SELECT name FROM chat_groups WHERE id = ?").bind(groupId).first(),
              env.DB.prepare("SELECT user_id FROM group_members WHERE group_id = ? AND user_id != ?")
                .bind(groupId, currentUser.sub).all()
            ]);
            await Promise.all((recipients.results || []).map(item =>
              sendSirajPush(env, item.user_id, currentUser.sub, senderName, "أرسل مرفقًا", {
                category: "groups",
                groupId,
                groupName: group?.name || "مجموعة برق"
              })
            ));
          }
        } catch (notificationError) {
          console.error("Attachment notification dispatch failed:", notificationError);
        }

        return json({ attachment: { id: key, fileName: suppliedName, contentType, size: bytes.byteLength }, messageId }, 201);
      }

      const mediaMatch = path.match(/^\/api\/media\/(.+)$/);
      if (mediaMatch && method === "GET") {
        if (!env.TIGRIS_ACCESS_KEY_ID || !env.TIGRIS_SECRET_ACCESS_KEY) {
          return json({ error: "Media storage credentials are not configured" }, 503);
        }
        let key;
        try { key = decodeURIComponent(mediaMatch[1]); } catch (_) {
          return json({ error: "Invalid attachment identifier" }, 400);
        }
        if (!key || key.length > 512 || key.startsWith("/") || key.includes("\\\\") ||
            key.split("/").some(part => !part || part === "." || part === "..")) {
          return json({ error: "Invalid attachment identifier" }, 400);
        }
                    const storageUrl = createObjectStorageUrl(env, key);
        const storage = createS3ObjectStorageProvider(env, AwsClient);
        // New uploads have an authorization record in D1, allowing access checks
        // before any request is made to object storage. Legacy objects fall back
        // to their existing signed metadata until they naturally expire.
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS media_access (
            object_key TEXT PRIMARY KEY,
            owner_id TEXT NOT NULL,
            recipient_id TEXT,
            group_id TEXT,
            file_name TEXT NOT NULL,
            content_type TEXT NOT NULL,
            expires_at TEXT NOT NULL
          )
        `).run();
        const accessRow = await env.DB.prepare(
          "SELECT owner_id, recipient_id, group_id, file_name, content_type, expires_at FROM media_access WHERE object_key = ?"
        ).bind(key).first();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS blocked_users (
            blocker_id TEXT NOT NULL, blocked_id TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (blocker_id, blocked_id), CHECK (blocker_id <> blocked_id),
            FOREIGN KEY (blocker_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (blocked_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS status_posts (
            id TEXT PRIMARY KEY, user_id TEXT NOT NULL, content TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, expires_at TEXT NOT NULL,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS status_media (
            id TEXT PRIMARY KEY, status_id TEXT NOT NULL, object_key TEXT NOT NULL UNIQUE,
            file_name TEXT NOT NULL, content_type TEXT NOT NULL,
            size INTEGER NOT NULL, caption TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (status_id) REFERENCES status_posts(id) ON DELETE CASCADE
          )
        `).run();
        const sparkMedia = await env.DB.prepare(
          `SELECT sm.status_id AS statusId, sp.user_id AS ownerId, sp.expires_at AS expiresAt
           FROM status_media sm JOIN status_posts sp ON sp.id = sm.status_id
           WHERE sm.object_key = ? LIMIT 1`
        ).bind(key).first();
        // Private memory photos must remain linked to a live owner-owned memory.
        // This also blocks reads immediately after deletion while Tigris cleanup is pending.
        if (key.split("/").length === 3 && key.split("/")[1] === "private-memories") {
          await env.DB.prepare(`
            CREATE TABLE IF NOT EXISTS private_memory_media (
              id TEXT PRIMARY KEY,
              memory_id TEXT NOT NULL,
              owner_id TEXT NOT NULL,
              object_key TEXT NOT NULL UNIQUE,
              file_name TEXT NOT NULL,
              content_type TEXT NOT NULL,
              size INTEGER NOT NULL,
              created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
              FOREIGN KEY (memory_id) REFERENCES private_memories(id) ON DELETE CASCADE,
              FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
            )
          `).run();
          const privateMemoryMedia = await env.DB.prepare(
            "SELECT id FROM private_memory_media WHERE object_key = ? AND owner_id = ?"
          ).bind(key, currentUser.sub).first();
          if (!privateMemoryMedia) return json({ error: "Private memory photo not found" }, 404);
        }
        let permitted = false;
        if (sparkMedia) {
          // Expiry applies to the owner too: possession of the original status
          // must never keep its media readable after the 24-hour lifetime.
          const sparkExpiry = Date.parse(sparkMedia.expiresAt);
          if (!Number.isFinite(sparkExpiry) || sparkExpiry <= Date.now()) {
            return json({ error: "SPARK media not found or expired" }, 410);
          }
          permitted = sparkMedia.ownerId === currentUser.sub;
          if (!permitted) {
            const blocked = await env.DB.prepare(
              "SELECT 1 FROM blocked_users WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?) LIMIT 1"
            ).bind(currentUser.sub, sparkMedia.ownerId, sparkMedia.ownerId, currentUser.sub).first();
            if (blocked) return json({ error: "SPARK media access denied" }, 403);
            const friendship = await env.DB.prepare(
              `SELECT 1 FROM friendships f
               WHERE f.user_id = ? AND f.friend_id = ?
                 AND EXISTS (
                   SELECT 1 FROM friendships reciprocal
                   WHERE reciprocal.user_id = ? AND reciprocal.friend_id = ?
                 )`
            ).bind(currentUser.sub, sparkMedia.ownerId, sparkMedia.ownerId, currentUser.sub).first();
            permitted = !!friendship;
          }
          if (!permitted) return json({ error: "SPARK media access denied" }, 403);
        }
        if (accessRow && !sparkMedia) {
          permitted = accessRow.owner_id === currentUser.sub;
          if (!permitted && accessRow.recipient_id === currentUser.sub && accessRow.owner_id) {
            const blocked = await env.DB.prepare(
              "SELECT 1 FROM blocked_users WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?) LIMIT 1"
            ).bind(currentUser.sub, accessRow.owner_id, accessRow.owner_id, currentUser.sub).first();
            if (blocked) return json({ error: "Attachment access denied" }, 403);
            const friendship = await env.DB.prepare(
              "SELECT 1 FROM friendships WHERE user_id = ? AND friend_id = ?"
            ).bind(currentUser.sub, accessRow.owner_id).first();
            permitted = !!friendship;
          }
          if (!permitted && accessRow.group_id) {
            const member = await env.DB.prepare(
              "SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?"
            ).bind(accessRow.group_id, currentUser.sub).first();
            permitted = !!member;
          }
          if (!permitted) return json({ error: "Attachment access denied" }, 403);
        }
        const headResponse = await storage.fetch(storageUrl, { method: "HEAD" });
        if (headResponse.status === 404) return json({ error: "Attachment not found" }, 404);
        if (!headResponse.ok) return json({ error: "Media storage lookup failed", storageStatus: headResponse.status }, 502);
        if (!accessRow && !sparkMedia) {
          const ownerId = headResponse.headers.get("x-amz-meta-ownerid") || "";
          const recipientId = headResponse.headers.get("x-amz-meta-recipientid") || "";
          const groupId = headResponse.headers.get("x-amz-meta-groupid") || "";
          permitted = ownerId === currentUser.sub;
          if (!permitted && recipientId === currentUser.sub && ownerId) {
            const blocked = await env.DB.prepare(
              "SELECT 1 FROM blocked_users WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?) LIMIT 1"
            ).bind(currentUser.sub, ownerId, ownerId, currentUser.sub).first();
            if (blocked) return json({ error: "Attachment access denied" }, 403);
            const friendship = await env.DB.prepare(
              "SELECT 1 FROM friendships WHERE user_id = ? AND friend_id = ?"
            ).bind(currentUser.sub, ownerId).first();
            permitted = !!friendship;
          }
          if (!permitted && groupId) {
            const member = await env.DB.prepare(
              "SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?"
            ).bind(groupId, currentUser.sub).first();
            permitted = !!member;
          }
          if (!permitted) return json({ error: "Attachment access denied" }, 403);
        }
        // Check expiry only after authorization so an unrelated account cannot
        // trigger deletion of another user's object by guessing its identifier.
        const expiresAt = sparkMedia?.expiresAt || accessRow?.expires_at || headResponse.headers.get("x-amz-meta-expiresat");
        if (expiresAt && Number.isFinite(Date.parse(expiresAt)) && Date.parse(expiresAt) <= Date.now()) {
          try {
            const deletion = await storage.fetch(storageUrl, { method: "DELETE" });
            // Keep the expiration row when storage deletion fails so the scheduled
            // cleanup can retry instead of permanently orphaning the object.
            if (deletion.ok || deletion.status === 404) {
              await env.DB.prepare("DELETE FROM media_access WHERE object_key = ?").bind(key).run();
              await env.DB.prepare("DELETE FROM media_expirations WHERE object_key = ? AND expires_at <= ?")
                .bind(key, new Date().toISOString()).run();
            } else {
              console.error("Expired attachment deletion failed:", deletion.status);
            }
          } catch (deletionError) {
            console.error("Expired attachment deletion request failed:", deletionError);
          }
          return json({ error: "Attachment has expired" }, 410);
        }
        const range = request.headers.get("Range");
        const ifRange = request.headers.get("If-Range");
        const downloadHeaders = {};
        if (range) downloadHeaders.Range = range;
        if (ifRange) downloadHeaders["If-Range"] = ifRange;
        const storageResponse = await storage.fetch(storageUrl, {
          method: "GET",
          headers: downloadHeaders
        });
        if (storageResponse.status === 404) return json({ error: "Attachment not found" }, 404);
        if (storageResponse.status !== 200 && storageResponse.status !== 206 && storageResponse.status !== 416) {
          return json({ error: "Media storage download failed", storageStatus: storageResponse.status }, 502);
        }
        const headers = new Headers(corsHeaders);
        headers.set("Content-Type", headResponse.headers.get("content-type") || accessRow?.content_type || "application/octet-stream");
        const encodedName = headResponse.headers.get("x-amz-meta-filename") ||
          (accessRow?.file_name ? encodeURIComponent(accessRow.file_name) : "attachment");
        let fileName = "attachment";
        try { fileName = decodeURIComponent(encodedName); } catch (_) { fileName = encodedName; }
        headers.set("Content-Disposition", "attachment; filename*=UTF-8''" + encodeURIComponent(safeFileName(fileName)));
        headers.set("Cache-Control", "private, no-store");
        headers.set("Accept-Ranges", storageResponse.headers.get("accept-ranges") || "bytes");
        for (const name of ["content-range", "content-length", "etag", "last-modified"]) {
          const value = storageResponse.headers.get(name);
          if (value) headers.set(name === "content-range" ? "Content-Range" : name === "content-length" ? "Content-Length" : name === "etag" ? "ETag" : "Last-Modified", value);
        }
        return new Response(storageResponse.body, { status: storageResponse.status, headers });
      }

      return json({ error: "Route not found" }, 404);

    } catch (error) {
      if (error?.status === 413) {
        return json({ error: "JSON request body is too large" }, 413);
      }
      // Malformed client JSON is a request error, not an internal server failure.
      if (error instanceof SyntaxError) {
        return json({ error: "Invalid JSON body" }, 400);
      }

      if (
        error &&
        /UNIQUE constraint failed/i.test(error.message || "")
      ) {
        return json({
          error: "Username or phone number is already registered"
        }, 409);
      }

      // Log only method, route, and error class; never log secrets or request data.
      console.error("Unhandled API request failure:", {
        method,
        path,
        error: error?.name || "Error"
      });
      return json({
        error: "Internal server error"
      }, 500);
    }
  }
};
 cleanupExpiredRateLimits, cleanupExpiredEphemeralMessages, cleanupExpiredRevokedSessions, signToken, verifyToken, authenticate, hashPassword, sendSirajPush, detectProfileImageType, readRequestBodyLimited, rollbackSparkMediaUpload };


async function createConversationSummary(env, messages, conversationType) {
  const ai = createAiProvider(env.AI);
  if (!ai.isAvailable()) {
    return json({ error: "Conversation summaries are not configured" }, 503);
  }
  const transcript = prepareConversationSummaryTranscript(messages);
  if (!transcript.length) {
    return json({ error: "لا توجد رسائل نصية كافية لتلخيصها." }, 422);
  }
  try {
    const result = await ai.run("@cf/qwen/qwen3.8-27b", {
      messages: buildConversationSummaryMessages(transcript, conversationType),
      max_tokens: 380,
      temperature: 0.2
    });
    const summary = extractConversationSummaryText(result);
    if (!summary) return json({ error: "تعذر إنشاء ملخص واضح. حاول مرة أخرى." }, 502);
    return json({
      summary,
      messageCount: transcript.length,
      generatedAt: new Date().toISOString(),
      scope: "latest_available_messages"
    });
  } catch (error) {
    console.error("Conversation summary inference failed:", error?.name || "Error");
    return json({ error: "تعذر إنشاء ملخص المحادثة حاليًا. حاول مرة أخرى." }, 502);
  }
}

export default {
  async scheduled(_controller, env) {
    env = { ...env, DB: createDatabaseProvider(env.DB) };
    // Each cleanup is isolated: a transient failure must not block other jobs.
    await runScheduledTasks([
      {
        name: "Revoked session cleanup",
        successMessage: "Revoked session cleanup:",
        failureMessage: "Revoked session cleanup failed:",
        run: () => cleanupExpiredRevokedSessions(env)
      },
      {
        name: "Rate limit cleanup",
        successMessage: "Rate limit cleanup:",
        failureMessage: "Rate limit cleanup failed:",
        run: () => cleanupExpiredRateLimits(env)
      },
      {
        name: "Media expiration cleanup",
        successMessage: "Media expiration cleanup:",
        failureMessage: "Media expiration cleanup failed:",
        run: () => cleanupExpiredMedia(env)
      },
      {
        name: "Expired multipart session cleanup",
        successMessage: "Expired multipart session cleanup:",
        failureMessage: "Expired multipart session cleanup failed:",
        run: () => cleanupExpiredUploadSessions(env)
      },
      {
        name: "Ephemeral message cleanup",
        successMessage: "Ephemeral message cleanup:",
        failureMessage: "Ephemeral message cleanup failed:",
        run: () => cleanupExpiredEphemeralMessages(env)
      },
      {
        name: "BARQ Admin background monitoring",
        successMessage: "BARQ Admin background monitoring:",
        failureMessage: "BARQ Admin background monitoring failed:",
        run: async () => {
          const { runSharedAdminScheduled } = await import("../../admin/shared_runtime.js");
          await runSharedAdminScheduled(_controller, env);
        }
      }
    ]);
  },
  async queue(batch, env) {
    try {
      const { handleSharedAdminQueue } = await import("../../admin/shared_runtime.js");
      const handled = await handleSharedAdminQueue(batch, env);
      if (!handled) throw new Error("unrecognized_queue");
    } catch (error) {
      console.error("BARQ Admin queue handler failed:", error?.name || "Error");
      throw error;
    }
  },
  async fetch(request, env, ctx) {
    env = { ...env, DB: createDatabaseProvider(env.DB) };
    const requestPath = new URL(request.url).pathname;
    if (requestPath === "/admin" || requestPath.startsWith("/admin/")) {
      try {
        const { handleSharedAdminRequest } = await import("../../admin/shared_runtime.js");
        const adminResponse = await handleSharedAdminRequest(request, env);
        if (adminResponse) return adminResponse;
      } catch (error) {
        console.error("BARQ Admin shared route failed:", error?.name || "Error");
        return json({ error: "Admin service unavailable" }, 503);
      }
    }
    if (request.method === "OPTIONS") {
      return new Response(null, {
        headers: { ...corsHeaders, "X-Request-Id": crypto.randomUUID() }
      });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = request.method;

    // Reject oversized request targets and unsupported HTTP verbs before
    // database access or route processing.
    if (url.href.length > 8192) {
      return json({ error: "Request URL is too long" }, 414);
    }
    if (!["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].includes(method)) {
      return new Response(JSON.stringify({ error: "Method not allowed" }), {
        status: 405,
        headers: { ...corsHeaders, "Allow": "GET, HEAD, POST, PUT, PATCH, DELETE", "X-Request-Id": crypto.randomUUID() }
      });
    }

    try {
      // Liveness is intentionally independent of D1 and secrets so platform
      // probes can distinguish a running Worker from a ready API instance.
      if (method === "GET" && path === "/health/live") {
        return json({ status: "alive", service: "barq-api" });
      }

      // Readiness performs a read-only D1 probe. It never creates tables,
      // applies migrations, or mutates production data.
      if (method === "GET" && path === "/health/ready") {
        if (!env.DB || !env.JWT_SECRET) {
          return json({ status: "not_ready" }, 503);
        }
        try {
          const probe = await env.DB.prepare("SELECT 1 AS ok").first();
          if (Number(probe?.ok) !== 1) {
            return json({ status: "not_ready" }, 503);
          }
        } catch { 
          console.error("Readiness database probe failed");
          return json({ status: "not_ready" }, 503);
        }
        return json({ status: "ready", service: "barq-api" });
      }

      if (!env.DB || !env.JWT_SECRET) {
        return json(
          { error: "Server configuration is incomplete" },
          500
        );
      }

      // API status
      if (method === "GET" && path === "/") {
        return json({ name: "Siraj API", status: "ready" });
      }

      // Register
      if (method === "POST" && path === "/api/register") {
        const body = await readJsonRequestLimited(request);

        const displayName = String(body.displayName || body.name || body.display_name || "").trim();
        let username = String(body.username || body.userName || "").trim().toLowerCase();
        const password = String(body.password || "");
        let phone = normalizeInternationalPhone(body.phone);
        if (!displayName || !phone || !password) {
          return json({
            error: "Display name, international phone number and password are required"
          }, 400);
        }

        if (username && !/^[a-zA-Z0-9_.]{3,30}$/.test(username)) {
          return json({
            error: "Username must be 3-30 characters: letters, numbers, _ or ."
          }, 400);
        }

        if (password.length < 8 || password.length > 128) {
          return json({
            error: "Password must be 8-128 characters"
          }, 400);
        }

        // Registration uses an international E.164 phone as the primary account
        // identifier. National/local formatting must be normalized by the client
        // using the selected country code before reaching this endpoint.
        if (!/^\+[1-9][0-9]{7,14}$/.test(phone)) {
          return json({ error: "Enter a valid international phone number including its country code" }, 400);
        }
        if (await phoneAlreadyInUse(env, phone)) {
          return json({ error: "Phone number is already registered" }, 409);
        }
        // Apply independent, privacy-preserving registration limits before password hashing.
        // The phone identifier is hashed inside consumeLoginAttempt; the raw number is not stored
        // in the rate-limit table. A per-phone bucket also protects deployments where the
        // trusted Cloudflare client-IP header is unavailable.
        if (!(await consumeLoginAttempt(env, "register-phone", phone, 5))) {
          return new Response(JSON.stringify({
            error: "Too many registration attempts for this number. Please try again in 15 minutes."
          }), {
            status: 429,
            headers: { ...corsHeaders, "Retry-After": "900" }
          });
        }

        // Cloudflare's connecting-IP header is trusted at the Worker edge. Never put all
        // users into one shared "unknown" bucket when the header is absent. Keep this network
        // ceiling generous for carrier-grade NAT and shared household/mobile connections.
        const registrationIp = request.headers.get("CF-Connecting-IP");
        if (registrationIp && registrationIp.trim() &&
            !(await consumeLoginAttempt(env, "register-client", registrationIp, 20))) {
          return new Response(JSON.stringify({
            error: "Too many registration attempts from this network. Please try again in 15 minutes."
          }), {
            status: 429,
            headers: { ...corsHeaders, "Retry-After": "900" }
          });
        }

        // Usernames are optional and secondary. Generate a private handle when
        // the user chooses not to create one; phone remains the login identifier.
        if (!username) username = "barq" + randomHex(6).toLowerCase();

        const id = crypto.randomUUID();
        const salt = base64url(
          crypto.getRandomValues(new Uint8Array(16))
        );

        const passwordHash = await hashPassword(password, salt);

        const deviceId = String(body.deviceId || "");
        const deviceName = String(body.deviceName || "جهاز غير معروف").slice(0, 80);
        if (deviceId && !/^[a-f0-9-]{36}$/i.test(deviceId)) {
          return json({ error: "معرّف الجهاز غير صالح. حدّث التطبيق وحاول مجددًا." }, 400);
        }
        const recovery = await generateRecoveryCode();
        const createdAt = Math.floor(Date.now() / 1000);
        const registrationStatements = [
          (() => {
            const phoneConflict = phone ? phoneConflictCondition("phone", phone) : { sql: "0", bindings: [] };
            return env.DB.prepare(`INSERT INTO users
              (id, username, display_name, password_hash, password_salt, phone)
              SELECT ?, ?, ?, ?, ?, ?
              WHERE NOT EXISTS (
                SELECT 1 FROM users WHERE ${phoneConflict.sql}
              )`).bind(id, username, displayName, passwordHash, salt, phone || null,
                ...phoneConflict.bindings);
          })(),
          env.DB.prepare(`INSERT INTO recovery_codes
            (user_id, code_hash, code_salt, expires_at, consumed_at, created_at)
            SELECT ?, ?, ?, ?, NULL, ?
            WHERE EXISTS (SELECT 1 FROM users WHERE id = ?)`)
            .bind(id, recovery.codeHash, recovery.salt, createdAt + RECOVERY_CODE_TTL_SECONDS, createdAt, id)
        ];
        const registrationResults = await env.DB.batch(registrationStatements);
        if (Number(registrationResults?.[0]?.meta?.changes || 0) !== 1) {
          return json({ error: phone ? "Phone number is already registered" : "Unable to create account" }, 409);
        }

        const user = {
          id,
          username,
          display_name: displayName,
          phone
        };

        const recoveryCode = recovery.code;
        const sessionVersion = await getSessionVersion(env, id);
        if (deviceId) await registerDeviceSession(env, id, deviceId, deviceName);
        const token = await signToken(user, env.JWT_SECRET, sessionVersion, deviceId || null);

        return json({
          user: cleanUser(user),
          token,
          recoveryCode
        }, 201);
      }


      // Recover an account with its one-time recovery code (no SMS/email dependency).
      if (method === "POST" && path === "/api/password/recover") {
        const body = await readJsonRequestLimited(request);
        const identifier = String(body.identifier || body.username || body.phone || "").trim();
        const recoveryCode = String(body.recoveryCode || "").replace(/[\s-]/g, "").toUpperCase();
        const newPassword = String(body.newPassword || "");
        if (!identifier || !/^[A-F0-9]{40}$/.test(recoveryCode)) {
          return json({ error: "تعذر استرداد الحساب. تحقق من البيانات وحاول مجددًا." }, 400);
        }
        if (newPassword.length < 8 || newPassword.length > 128) {
          return json({ error: "كلمة المرور يجب أن تكون بين 8 و128 حرفًا" }, 400);
        }
        // Recovery codes are the additional proof for high-risk account recovery.
        // Keep per-identifier throttling even without edge metadata, but never place
        // every user into one shared "unknown" network bucket.
        const clientIp = request.headers.get("CF-Connecting-IP");
        const [identifierAllowed, clientAllowed] = await Promise.all([
          consumeRecoveryAttempt(env, "identifier", identifier, 5),
          clientIp && clientIp.trim()
            ? consumeRecoveryAttempt(env, "client", clientIp, 20)
            : Promise.resolve(true)
        ]);
        if (!identifierAllowed || !clientAllowed) {
          return json({ error: "محاولات كثيرة. انتظر 15 دقيقة ثم حاول مجددًا." }, 429);
        }

        const variants = phoneVariants(identifier);
        const suffixes = [...new Set(variants.filter(value => value.length >= 9).map(value => value.slice(-9)))];
        const normalizedPhone = normalizedPhoneSql("phone");
        const phoneClauses = [];
        const bindings = [identifier.toLowerCase(), identifier];
        if (variants.length) {
          phoneClauses.push(`${normalizedPhone} IN (${variants.map(() => "?").join(", ")})`);
          bindings.push(...variants);
        }
        if (suffixes.length) {
          phoneClauses.push(`substr(${normalizedPhone}, -9) IN (${suffixes.map(() => "?").join(", ")})`);
          bindings.push(...suffixes);
        }
        const phoneLookup = phoneClauses.length ? " OR " + phoneClauses.join(" OR ") : "";
        const user = await env.DB.prepare(
          `SELECT id FROM users WHERE username = ? OR phone = ?${phoneLookup} LIMIT 1`
        ).bind(...bindings).first();
        if (!user) {
          return json({ error: "تعذر استرداد الحساب. تحقق من البيانات وحاول مجددًا." }, 400);
        }

        if (!(await consumeRecoveryAttempt(env, "account", user.id))) {
          return json({ error: "محاولات كثيرة. انتظر 15 دقيقة ثم حاول مجددًا." }, 429);
        }
        const stored = await env.DB.prepare(
          "SELECT code_hash, code_salt, consumed_at, expires_at FROM recovery_codes WHERE user_id = ?"
        ).bind(user.id).first();
        if (!stored || (stored.consumed_at !== null && stored.consumed_at !== undefined)) {
          return json({ error: "تعذر استرداد الحساب. تحقق من البيانات وحاول مجددًا." }, 400);
        }

        const suppliedHash = await sha256Hex(stored.code_salt + ":" + recoveryCode);
        const now = Math.floor(Date.now() / 1000);
        if (!constantTimeHexEqual(suppliedHash, stored.code_hash) ||
            stored.expires_at === null || stored.expires_at === undefined ||
            Number(stored.expires_at) <= now) {
          return json({ error: "تعذر استرداد الحساب. تحقق من البيانات وحاول مجددًا." }, 400);
        }

        const newSalt = base64url(crypto.getRandomValues(new Uint8Array(16)));
        const newHash = await hashPassword(newPassword, newSalt);
        await ensureAccountSecurity(env);
        await env.DB.prepare(
          "INSERT OR IGNORE INTO account_security (user_id, session_version) VALUES (?, 0)"
        ).bind(user.id).run();

        const results = await env.DB.batch([
          env.DB.prepare(
            "UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ? AND EXISTS (SELECT 1 FROM recovery_codes WHERE user_id = ? AND code_hash = ? AND consumed_at IS NULL AND expires_at > ?)"
          ).bind(newHash, newSalt, user.id, user.id, stored.code_hash, now),
          env.DB.prepare(
            "UPDATE recovery_codes SET consumed_at = ? WHERE user_id = ? AND code_hash = ? AND consumed_at IS NULL AND expires_at > ?"
          ).bind(now, user.id, stored.code_hash, now),
          env.DB.prepare(
            "UPDATE account_security SET session_version = session_version + 1, updated_at = CURRENT_TIMESTAMP WHERE user_id = ? AND EXISTS (SELECT 1 FROM recovery_codes WHERE user_id = ? AND code_hash = ? AND consumed_at = ?)"
          ).bind(user.id, user.id, stored.code_hash, now)
        ]);
        if (Number(results?.[0]?.meta?.changes || 0) !== 1 ||
            Number(results?.[1]?.meta?.changes || 0) !== 1 ||
            Number(results?.[2]?.meta?.changes || 0) !== 1) {
          return json({ error: "تعذر استرداد الحساب. تحقق من البيانات وحاول مجددًا." }, 400);
        }
        return json({ message: "تم تحديث كلمة المرور وإبطال الجلسات السابقة. سجّل الدخول من جديد." });
      }

      // Login
      if (method === "POST" && path === "/api/login") {
        const body = await readJsonRequestLimited(request);

        const username = String(body.username || "").trim().toLowerCase();
        const password = String(body.password || "");
        const deviceId = String(body.deviceId || "");
        const deviceName = String(body.deviceName || "جهاز غير معروف").slice(0, 80);
        if (deviceId && !/^[a-f0-9-]{36}$/i.test(deviceId)) {
          return json({ error: "معرّف الجهاز غير صالح. حدّث التطبيق وحاول مجددًا." }, 400);
        }

        // Apply independent per-identifier and per-client limits. The identifier
        // bucket prevents IP rotation from bypassing protection; the IP bucket
        // limits bursts across many account names from one client.
        // Limit attempts against each account identifier to slow password guessing.
        // Network limits are applied only when the trusted edge IP exists; a shared
        // "unknown" bucket would otherwise block unrelated users globally.
        const clientIp = request.headers.get("CF-Connecting-IP");
        // Canonicalize phone identifiers so local, international, and formatted
        // versions of the same number share one account-level rate-limit bucket.
        const phoneIdentifierVariants = phoneVariants(username);
        const rateLimitIdentifier = phoneIdentifierVariants.length
          ? phoneIdentifierVariants.sort((a, b) => a.length - b.length)[0]
          : username;
        const [identifierAllowed, clientAllowed] = await Promise.all([
          consumeLoginAttempt(env, "identifier", rateLimitIdentifier, 10),
          clientIp && clientIp.trim()
            ? consumeLoginAttempt(env, "client", clientIp, 40)
            : Promise.resolve(true)
        ]);
        if (!identifierAllowed || !clientAllowed) {
          return new Response(JSON.stringify({
            error: "Too many login attempts. Please try again in 15 minutes."
          }), {
            status: 429,
            headers: { ...corsHeaders, "Retry-After": "900" }
          });
        }

        // Match phone identifiers across Yemen local/international formats,
        // while retaining exact username lookup.
        const phoneConflict = phoneConflictCondition("phone", username);
        const user = await env.DB.prepare(
          `SELECT * FROM users
           WHERE username = ? OR phone = ? OR ${phoneConflict.sql}
           LIMIT 1`
        ).bind(username, username, ...phoneConflict.bindings).first();

        if (
          !user ||
          await hashPassword(password, user.password_salt) !== user.password_hash
        ) {
          return json({
            error: "Incorrect username or password"
          }, 401);
        }

        const sessionVersion = await getSessionVersion(env, user.id);
        const isNewDevice = deviceId
          ? await registerDeviceSession(env, user.id, deviceId, deviceName)
          : false;
        const token = await signToken(user, env.JWT_SECRET, sessionVersion, deviceId || null);

        return json({
          user: cleanUser(user),
          token,
          isNewDevice
        });
      }

      // Authentication required below this point
      const currentUser = await authenticate(request, env);

      if (!currentUser) {
        return json({ error: "Unauthorized" }, 401);
      }

      if (method === "POST" && path === "/api/diagnostics/mobile") {
        let payload;
        try {
          payload = await readJsonRequestLimited(request, 16 * 1024);
        } catch {
          return json({ error: "Invalid diagnostic payload" }, 400);
        }
        const validated = validateMobileDiagnosticBatch(payload);
        if (!validated.ok) return json({ error: "Invalid diagnostic payload" }, 400);
        const recent = await env.DB.prepare(
          "SELECT COUNT(*) AS total FROM barq_mobile_diagnostics WHERE user_id = ? AND received_at >= datetime('now', '-1 minute')"
        ).bind(currentUser.sub).first();
        if (Number(recent?.total || 0) >= 100) return json({ error: "Diagnostic upload rate limit reached" }, 429);
        let stored = 0;
        for (const event of validated.events) {
          const result = await env.DB.prepare(`
            INSERT OR IGNORE INTO barq_mobile_diagnostics
              (user_id, event_id, category, area, error_type, app_version, occurred_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
          `).bind(currentUser.sub, event.eventId, event.category, event.area, event.errorType, event.appVersion, event.occurredAt).run();
          stored += Number(result?.meta?.changes || 0);
        }
        return json({ accepted: stored });
      }

      // Optional visual identity packages are small, versioned JSON bundles.
      // They are delivered only to authenticated accounts and do not touch production assets.
      if (method === "GET" && path.startsWith("/api/identity-packages/")) {
        const identity = path.slice("/api/identity-packages/".length);
        const packages = {
          purpleShadow: {
            identity: "purpleShadow",
            version: "1.0.0",
            palette: {
              primary: "#9B75F5", secondary: "#D0B7FF", background: "#0B0812",
              surface: "#191326", text: "#F8F4FF", mutedText: "#BDB3CC",
              onPrimary: "#160D25", onSecondary: "#21152C", border: "#7A55C7",
              glow: "#9B35FF", tagline: "قوة في التفاصيل", motif: "diamond_outlined"
            }
          },
          skyJewel: {
            identity: "skyJewel",
            version: "1.0.0",
            palette: {
              primary: "#A9E8FF", secondary: "#398DFF", background: "#06111D",
              surface: "#10243B", text: "#F2FBFF", mutedText: "#B7D0DD",
              onPrimary: "#06202B", onSecondary: "#FFFFFF", border: "#58C8E8",
              glow: "#6ECFFF", tagline: "صفاء يلامس النجوم", motif: "diamond"
            }
          }
        };
        const bundle = packages[identity];
        if (!bundle) return json({ error: "Identity package not found" }, 404);
        return json(bundle);
      }

      // Media recipient authorization also observes user blocks before upload sessions are created.
      if (path === "/api/media/uploads" || path.startsWith("/api/media/uploads/")) {
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS blocked_users (
            blocker_id TEXT NOT NULL, blocked_id TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (blocker_id, blocked_id), CHECK (blocker_id <> blocked_id),
            FOREIGN KEY (blocker_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (blocked_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
      }
      // Resumable chat media uploads are isolated behind authenticated session routes.
      const resumableMediaResponse = await handleResumableMediaUpload(request, env, currentUser, url, path, method, sendSirajPush);
      if (resumableMediaResponse) return resumableMediaResponse;

      // Permanently delete the authenticated account only after an explicit username confirmation.
      // Media objects are first queued for the existing storage-cleanup worker; access rows are
      // removed in the same D1 batch so the deleted account cannot continue reading them.
      if (method === "DELETE" && path === "/api/account") {
        const body = await readJsonRequestLimited(request);
        const account = await env.DB.prepare(
          "SELECT id, username FROM users WHERE id = ?"
        ).bind(currentUser.sub).first();
        if (!account) return json({ error: "Account not found" }, 404);
        const confirmation = String(body?.confirmUsername || "").trim();
        if (!confirmation || confirmation.toLowerCase() !== String(account.username || "").toLowerCase()) {
          return json({ error: "Username confirmation does not match this account" }, 403);
        }

        const tableRows = await env.DB.prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table'"
        ).all();
        const tables = new Set((tableRows.results || []).map(row => row.name));
        const has = name => tables.has(name);
        const objectKeys = new Set();
        const collectKeys = async (sql, ...values) => {
          const rows = await env.DB.prepare(sql).bind(...values).all();
          for (const row of rows.results || []) {
            const key = String(row.object_key || "").trim();
            if (key && key.length <= 512 && !key.startsWith("/") &&
                !key.split("/").some(part => !part || part === "." || part === "..")) {
              objectKeys.add(key);
            }
          }
        };

        if (has("media_access")) {
          await collectKeys("SELECT object_key FROM media_access WHERE owner_id = ?", currentUser.sub);
        }
        if (has("profile_photos")) {
          await collectKeys("SELECT object_key FROM profile_photos WHERE user_id = ?", currentUser.sub);
        }
        if (has("private_memory_media")) {
          await collectKeys("SELECT object_key FROM private_memory_media WHERE owner_id = ?", currentUser.sub);
        }
        if (has("status_media") && has("status_posts")) {
          await collectKeys(
            "SELECT sm.object_key FROM status_media sm JOIN status_posts sp ON sp.id = sm.status_id WHERE sp.user_id = ?",
            currentUser.sub
          );
        }
        if (has("status_audio_replies")) {
          await collectKeys("SELECT object_key FROM status_audio_replies WHERE user_id = ?", currentUser.sub);
        }

        // Abort any unfinished multipart uploads before deleting their owning session rows.
        if (has("media_upload_sessions")) {
          await env.DB.prepare(
            "UPDATE media_upload_sessions SET expires_at = ? WHERE owner_id = ? AND state IN ('uploading', 'completing', 'failed')"
          ).bind(new Date(Date.now() - 1000).toISOString(), currentUser.sub).run();
          try {
            for (let attempt = 0; attempt < 4; attempt++) {
              const cleaned = await cleanupExpiredUploadSessions(env);
              if (!cleaned.checked || cleaned.checked < 50) break;
            }
          } catch (error) {
            console.error("Account deletion could not safely abort pending media uploads:", error?.name || "Error");
            return json({ error: "Pending media uploads could not be safely closed. Please retry account deletion." }, 503);
          }
        }

        if (!has("media_expirations")) {
          await env.DB.prepare(
            "CREATE TABLE IF NOT EXISTS media_expirations (object_key TEXT PRIMARY KEY, expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"
          ).run();
        }
        const statements = [];
        const add = (table, sql, ...values) => {
          if (has(table)) statements.push(env.DB.prepare(sql).bind(...values));
        };
        const cleanupAt = new Date(Date.now() - 1000).toISOString();
        for (const key of objectKeys) {
          statements.push(env.DB.prepare(
            "INSERT INTO media_expirations (object_key, expires_at) VALUES (?, ?) ON CONFLICT(object_key) DO UPDATE SET expires_at = excluded.expires_at"
          ).bind(key, cleanupAt));
        }

        // Preserve groups that still have members by transferring ownership before the account is removed.
        if (has("chat_groups") && has("group_members")) {
          statements.push(env.DB.prepare(
            "UPDATE chat_groups SET owner_id = (SELECT gm.user_id FROM group_members gm WHERE gm.group_id = chat_groups.id AND gm.user_id <> ? ORDER BY gm.joined_at ASC LIMIT 1) WHERE owner_id = ? AND EXISTS (SELECT 1 FROM group_members gm WHERE gm.group_id = chat_groups.id AND gm.user_id <> ?)"
          ).bind(currentUser.sub, currentUser.sub, currentUser.sub));
        }

        // Remove user-authored and user-received content before deleting the user row.
        add("group_hidden_messages", "DELETE FROM group_hidden_messages WHERE user_id = ?", currentUser.sub);
        add("hidden_private_messages", "DELETE FROM hidden_private_messages WHERE user_id = ?", currentUser.sub);
        add("hidden_ephemeral_messages", "DELETE FROM hidden_ephemeral_messages WHERE user_id = ?", currentUser.sub);
        add("message_reactions", "DELETE FROM message_reactions WHERE user_id = ?", currentUser.sub);
        add("pinned_messages", "DELETE FROM pinned_messages WHERE pinned_by = ?", currentUser.sub);
        add("status_reactions", "DELETE FROM status_reactions WHERE user_id = ?", currentUser.sub);
        add("status_replies", "DELETE FROM status_replies WHERE user_id = ?", currentUser.sub);
        add("status_views", "DELETE FROM status_views WHERE viewer_id = ?", currentUser.sub);
        add("status_audio_replies", "DELETE FROM status_audio_replies WHERE user_id = ?", currentUser.sub);
        add("private_memory_media", "DELETE FROM private_memory_media WHERE owner_id = ?", currentUser.sub);
        add("messages", "DELETE FROM messages WHERE sender_id = ? OR receiver_id = ?", currentUser.sub, currentUser.sub);
        add("ephemeral_messages", "DELETE FROM ephemeral_messages WHERE sender_id = ? OR receiver_id = ?", currentUser.sub, currentUser.sub);
        add("group_messages", "DELETE FROM group_messages WHERE sender_id = ?", currentUser.sub);
        add("group_message_reads", "DELETE FROM group_message_reads WHERE user_id = ?", currentUser.sub);
        add("group_invites", "DELETE FROM group_invites WHERE created_by = ?", currentUser.sub);
        add("group_member_roles", "DELETE FROM group_member_roles WHERE user_id = ?", currentUser.sub);
        add("group_members", "DELETE FROM group_members WHERE user_id = ?", currentUser.sub);
        add("chat_groups", "DELETE FROM chat_groups WHERE owner_id = ?", currentUser.sub);
        add("friendships", "DELETE FROM friendships WHERE user_id = ? OR friend_id = ?", currentUser.sub, currentUser.sub);
        add("private_conversation_state", "DELETE FROM private_conversation_state WHERE user_id = ? OR peer_id = ?", currentUser.sub, currentUser.sub);
        add("blocked_users", "DELETE FROM blocked_users WHERE blocker_id = ? OR blocked_id = ?", currentUser.sub, currentUser.sub);
        add("status_posts", "DELETE FROM status_posts WHERE user_id = ?", currentUser.sub);
        add("private_memories", "DELETE FROM private_memories WHERE owner_id = ?", currentUser.sub);
        add("profile_photos", "DELETE FROM profile_photos WHERE user_id = ?", currentUser.sub);
        add("device_tokens", "DELETE FROM device_tokens WHERE user_id = ?", currentUser.sub);
        add("notification_preferences", "DELETE FROM notification_preferences WHERE user_id = ?", currentUser.sub);
        add("transcription_rate_limits", "DELETE FROM transcription_rate_limits WHERE user_id = ?", currentUser.sub);
        add("user_privacy", "DELETE FROM user_privacy WHERE user_id = ?", currentUser.sub);
        add("account_security", "DELETE FROM account_security WHERE user_id = ?", currentUser.sub);
        add("recovery_codes", "DELETE FROM recovery_codes WHERE user_id = ?", currentUser.sub);
        add("revoked_sessions", "DELETE FROM revoked_sessions WHERE user_id = ?", currentUser.sub);
        add("media_upload_sessions", "DELETE FROM media_upload_sessions WHERE owner_id = ?", currentUser.sub);
        add("media_access", "UPDATE media_access SET recipient_id = NULL WHERE recipient_id = ? AND owner_id <> ?", currentUser.sub, currentUser.sub);
        add("media_access", "DELETE FROM media_access WHERE owner_id = ?", currentUser.sub);
        add("users", "DELETE FROM users WHERE id = ?", currentUser.sub);

        try {
          if (statements.length) await env.DB.batch(statements);
        } catch (error) {
          console.error("Account deletion D1 transaction failed:", error?.name || "Error");
          return json({ error: "Account data could not be deleted safely. No success was reported; please retry." }, 503);
        }
        return json({ message: "Account deleted", mediaCleanupQueued: objectKeys.size });
      }

      // Revoke only this bearer token; other device sessions remain valid.
      if (method === "POST" && path === "/api/logout") {
        const authHeader = request.headers.get("Authorization") || "";
        const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
        if (!bearerToken) return json({ error: "Unauthorized" }, 401);
        await ensureAccountSecurity(env);
        await env.DB.prepare(
          "INSERT OR IGNORE INTO revoked_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)"
        ).bind(await sha256Hex(bearerToken), currentUser.sub, currentUser.exp).run();
        return json({ message: "تم تسجيل الخروج من هذا الجهاز." });
      }

      // Revoke every active session after password re-authentication.
      // This protects an account if a device is lost or the user suspects takeover.
      if (method === "POST" && path === "/api/security/logout-all") {
        const body = await readJsonRequestLimited(request);
        const password = String(body.password || "");
        if (password.length < 8 || password.length > 128) {
          return json({ error: "أدخل كلمة المرور الحالية لتأكيد تسجيل الخروج من جميع الأجهزة." }, 400);
        }
        const clientIp = request.headers.get("CF-Connecting-IP");
        const [accountAllowed, networkAllowed] = await Promise.all([
          consumeLoginAttempt(env, "security-logout-all", currentUser.sub, 5),
          clientIp && clientIp.trim()
            ? consumeLoginAttempt(env, "security-logout-all-network", clientIp, 20)
            : Promise.resolve(true)
        ]);
        if (!accountAllowed || !networkAllowed) {
          return new Response(JSON.stringify({
            error: "محاولات كثيرة. انتظر 15 دقيقة ثم حاول مجددًا."
          }), {
            status: 429,
            headers: { ...corsHeaders, "Retry-After": "900" }
          });
        }
        const credentials = await env.DB.prepare(
          "SELECT password_hash, password_salt FROM users WHERE id = ?"
        ).bind(currentUser.sub).first();
        if (!credentials ||
            await hashPassword(password, credentials.password_salt) !== credentials.password_hash) {
          return json({ error: "كلمة المرور غير صحيحة." }, 401);
        }
        await ensureAccountSecurity(env);
        const result = await env.DB.prepare(
          "UPDATE account_security SET session_version = session_version + 1, updated_at = CURRENT_TIMESTAMP WHERE user_id = ?"
        ).bind(currentUser.sub).run();
        if (Number(result?.meta?.changes || 0) !== 1) {
          return json({ error: "تعذر إنهاء الجلسات بأمان. حاول مجددًا." }, 503);
        }
        return json({ message: "تم تسجيل الخروج من جميع الأجهزة. سجّل الدخول مجددًا على هذا الجهاز." });
      }

      // List active device sessions without exposing installation identifiers.
      if (method === "GET" && path === "/api/security/devices") {
        await ensureDeviceSessions(env);
        const result = await env.DB.prepare(
          "SELECT device_id AS deviceId, device_name AS deviceName, first_seen_at AS firstSeenAt, last_seen_at AS lastSeenAt, device_id = ? AS isCurrent FROM device_sessions WHERE user_id = ? AND revoked_at IS NULL ORDER BY last_seen_at DESC LIMIT 20"
        ).bind(String(currentUser.did || ""), currentUser.sub).all();
        return json({ devices: result?.results || [] });
      }

      // Revoke one device session. The current device may also revoke itself.
      if (method === "DELETE" && path.startsWith("/api/security/devices/")) {
        const targetDeviceId = decodeURIComponent(path.slice("/api/security/devices/".length));
        if (!/^[a-f0-9-]{36}$/i.test(targetDeviceId)) {
          return json({ error: "معرّف الجهاز غير صالح." }, 400);
        }
        await ensureDeviceSessions(env);
        const result = await env.DB.prepare(
          "UPDATE device_sessions SET revoked_at = CURRENT_TIMESTAMP WHERE user_id = ? AND device_id = ? AND revoked_at IS NULL"
        ).bind(currentUser.sub, targetDeviceId).run();
        if (Number(result?.meta?.changes || 0) !== 1) {
          return json({ error: "الجهاز غير موجود أو تم إنهاء جلسته." }, 404);
        }
        return json({ message: "تم إنهاء جلسة الجهاز." });
      }

      // Private memories are isolated by owner_id; saved message text is copied
      // into the private vault and does not depend on the source chat remaining.
      if (path === "/api/private-memories" || path.startsWith("/api/private-memories/")) {
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS private_memories (
            id TEXT PRIMARY KEY,
            owner_id TEXT NOT NULL,
            title TEXT NOT NULL DEFAULT '',
            content TEXT NOT NULL,
            source_type TEXT NOT NULL DEFAULT 'text' CHECK (source_type IN ('text', 'message')),
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        await env.DB.prepare(
          "CREATE INDEX IF NOT EXISTS idx_private_memories_owner_updated ON private_memories(owner_id, updated_at DESC)"
        ).run();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS private_memory_media (
            id TEXT PRIMARY KEY,
            memory_id TEXT NOT NULL,
            owner_id TEXT NOT NULL,
            object_key TEXT NOT NULL UNIQUE,
            file_name TEXT NOT NULL,
            content_type TEXT NOT NULL,
            size INTEGER NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (memory_id) REFERENCES private_memories(id) ON DELETE CASCADE,
            FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();

        if (method === "GET" && path === "/api/private-memories") {
          const result = await env.DB.prepare(
            "SELECT id, title, content, source_type AS sourceType, created_at AS createdAt, updated_at AS updatedAt FROM private_memories WHERE owner_id = ? ORDER BY updated_at DESC, created_at DESC LIMIT 200"
          ).bind(currentUser.sub).all();
          const memories = result.results || [];
          const mediaResult = await env.DB.prepare(
            "SELECT id, memory_id AS memoryId, object_key AS attachmentId, file_name AS fileName, content_type AS contentType, size, created_at AS createdAt FROM private_memory_media WHERE owner_id = ? ORDER BY created_at DESC"
          ).bind(currentUser.sub).all();
          const mediaByMemory = new Map();
          for (const media of mediaResult.results || []) {
            const list = mediaByMemory.get(media.memoryId) || [];
            list.push(media);
            mediaByMemory.set(media.memoryId, list);
          }
          for (const memory of memories) memory.media = mediaByMemory.get(memory.id) || [];
          return json({ memories });
        }

        if (method === "POST" && path === "/api/private-memories") {
          const body = await readJsonRequestLimited(request);
          const title = String(body.title || "").trim();
          const content = String(body.content || "").trim();
          const sourceType = body.sourceType === undefined ? "text" : String(body.sourceType);
          if (title.length > 120 || (!content && !title) || content.length > 10000 ||
              !["text", "message"].includes(sourceType)) {
            return json({ error: "Memory title, content, or type is invalid" }, 400);
          }
          const id = crypto.randomUUID();
          await env.DB.prepare(
            "INSERT INTO private_memories (id, owner_id, title, content, source_type) VALUES (?, ?, ?, ?, ?)"
          ).bind(id, currentUser.sub, title, content, sourceType).run();
          const memory = await env.DB.prepare(
            "SELECT id, title, content, source_type AS sourceType, created_at AS createdAt, updated_at AS updatedAt FROM private_memories WHERE id = ? AND owner_id = ?"
          ).bind(id, currentUser.sub).first();
          return json({ memory }, 201);
        }

        const memoryPathPrefix = "/api/private-memories/";
        const memoryPathPart = path.startsWith(memoryPathPrefix) ? path.slice(memoryPathPrefix.length) : "";
        const memoryMediaId = memoryPathPart.endsWith("/media") ? memoryPathPart.slice(0, -6) : "";
        if (memoryMediaId && method === "POST") {
          let memoryId;
          try { memoryId = decodeURIComponent(memoryMediaId); } catch (_) {
            return json({ error: "Invalid memory identifier" }, 400);
          }
          const memory = await env.DB.prepare(
            "SELECT id FROM private_memories WHERE id = ? AND owner_id = ?"
          ).bind(memoryId, currentUser.sub).first();
          if (!memory) return json({ error: "Memory not found" }, 404);
          if (!env.TIGRIS_ACCESS_KEY_ID || !env.TIGRIS_SECRET_ACCESS_KEY) {
            return json({ error: "Media storage credentials are not configured" }, 503);
          }
          const contentType = (request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
          if (!["image/jpeg", "image/png", "image/webp"].includes(contentType)) {
            return json({ error: "Private memory photos must be JPEG, PNG, or WebP" }, 415);
          }
          const maxPhotoBytes = 4 * 1024 * 1024;
          const declaredLength = Number(request.headers.get("Content-Length"));
          if (Number.isFinite(declaredLength) && declaredLength > maxPhotoBytes) {
            return json({ error: "Private memory photo must not exceed 4 MB" }, 413);
          }
          const bytes = await readRequestBodyLimited(request, maxPhotoBytes);
          if (!bytes || !bytes.byteLength) return json({ error: "Photo is empty or exceeds 4 MB" }, 413);
          if (detectProfileImageType(bytes) !== contentType) {
            return json({ error: "Photo content does not match its declared image type" }, 415);
          }
          let suppliedName = "memory-photo";
          try {
            suppliedName = safeFileName(decodeURIComponent(request.headers.get("X-File-Name") || "memory-photo"));
          } catch (_) {
            return json({ error: "Invalid photo filename" }, 400);
          }
          await env.DB.prepare(
            "CREATE TABLE IF NOT EXISTS media_expirations (object_key TEXT PRIMARY KEY, expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"
          ).run();
          const objectKey = currentUser.sub + "/private-memories/" + crypto.randomUUID();
                  const storageUrl = createObjectStorageUrl(env, objectKey);
          const storage = createS3ObjectStorageProvider(env, AwsClient);
          const expiresAt = "9999-12-31T23:59:59.999Z";
          const putResponse = await storage.fetch(storageUrl, {
            method: "PUT",
            headers: {
              "Content-Type": contentType,
              "x-amz-meta-ownerid": currentUser.sub,
              "x-amz-meta-category": "private-memory",
              "x-amz-meta-expiresat": expiresAt
            },
            body: bytes
          });
          if (!putResponse.ok) return json({ error: "Private memory photo upload failed" }, 502);
          const mediaId = crypto.randomUUID();
          try {
            await env.DB.prepare(`
              CREATE TABLE IF NOT EXISTS media_access (
                object_key TEXT PRIMARY KEY,
                owner_id TEXT NOT NULL,
                recipient_id TEXT,
                group_id TEXT,
                file_name TEXT NOT NULL,
                content_type TEXT NOT NULL,
                expires_at TEXT NOT NULL
              )
            `).run();
            const savedRows = await env.DB.batch([
              env.DB.prepare(
                "INSERT INTO private_memory_media (id, memory_id, owner_id, object_key, file_name, content_type, size) VALUES (?, ?, ?, ?, ?, ?, ?)"
              ).bind(mediaId, memoryId, currentUser.sub, objectKey, suppliedName, contentType, bytes.byteLength),
              env.DB.prepare(
                "INSERT INTO media_access (object_key, owner_id, recipient_id, group_id, file_name, content_type, expires_at) VALUES (?, ?, NULL, NULL, ?, ?, ?)"
              ).bind(objectKey, currentUser.sub, suppliedName, contentType, expiresAt)
            ]);
            if (Number(savedRows?.[0]?.meta?.changes || 0) !== 1 ||
                Number(savedRows?.[1]?.meta?.changes || 0) !== 1) {
              await rollbackSparkMediaUpload(env, storage, storageUrl, objectKey);
              return json({ error: "Could not save private memory photo metadata" }, 500);
            }
          } catch (error) {
            await rollbackSparkMediaUpload(env, storage, storageUrl, objectKey);
            throw error;
          }
          return json({
            media: { id: mediaId, memoryId, attachmentId: objectKey, fileName: suppliedName, contentType, size: bytes.byteLength }
          }, 201);
        }

        const memoryIdOnly = memoryPathPart && !memoryPathPart.includes("/") ? memoryPathPart : "";
        const memoryMatch = memoryIdOnly ? [path, memoryIdOnly] : null;
        if (memoryMatch && method === "PATCH") {
          let memoryId;
          try { memoryId = decodeURIComponent(memoryMatch[1]); } catch (_) {
            return json({ error: "Invalid memory identifier" }, 400);
          }
          if (!memoryId || memoryId.length > 128) {
            return json({ error: "Invalid memory identifier" }, 400);
          }
          const body = await readJsonRequestLimited(request);
          const title = String(body.title || "").trim();
          const content = String(body.content || "").trim();
          if (title.length > 120 || (!content && !title) || content.length > 10000) {
            return json({ error: "Memory title or content is invalid" }, 400);
          }
          const updated = await env.DB.prepare(
            "UPDATE private_memories SET title = ?, content = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND owner_id = ?"
          ).bind(title, content, memoryId, currentUser.sub).run();
          if (Number(updated?.meta?.changes || 0) !== 1) {
            return json({ error: "Memory not found" }, 404);
          }
          const memory = await env.DB.prepare(
            "SELECT id, title, content, source_type AS sourceType, created_at AS createdAt, updated_at AS updatedAt FROM private_memories WHERE id = ? AND owner_id = ?"
          ).bind(memoryId, currentUser.sub).first();
          return json({ memory });
        }

        if (memoryMatch && method === "DELETE") {
          let memoryId;
          try { memoryId = decodeURIComponent(memoryMatch[1]); } catch (_) {
            return json({ error: "Invalid memory identifier" }, 400);
          }
          const existing = await env.DB.prepare(
            "SELECT id FROM private_memories WHERE id = ? AND owner_id = ?"
          ).bind(memoryId, currentUser.sub).first();
          if (!existing) return json({ error: "Memory not found" }, 404);
          const attachedMedia = await env.DB.prepare(
            "SELECT object_key FROM private_memory_media WHERE memory_id = ? AND owner_id = ?"
          ).bind(memoryId, currentUser.sub).all();
          const deletionStatements = [];
          if ((attachedMedia.results || []).length) {
            await env.DB.prepare(
              "CREATE TABLE IF NOT EXISTS media_expirations (object_key TEXT PRIMARY KEY, expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"
            ).run();
            const cleanupAt = new Date().toISOString();
            for (const media of attachedMedia.results) {
              deletionStatements.push(
                env.DB.prepare(
                  "INSERT INTO media_expirations (object_key, expires_at) VALUES (?, ?) ON CONFLICT(object_key) DO UPDATE SET expires_at = excluded.expires_at"
                ).bind(media.object_key, cleanupAt),
                env.DB.prepare("DELETE FROM media_access WHERE object_key = ?").bind(media.object_key),
                env.DB.prepare(
                  "DELETE FROM private_memory_media WHERE memory_id = ? AND owner_id = ? AND object_key = ?"
                ).bind(memoryId, currentUser.sub, media.object_key)
              );
            }
          }
          deletionStatements.push(
            env.DB.prepare(
              "DELETE FROM private_memories WHERE id = ? AND owner_id = ?"
            ).bind(memoryId, currentUser.sub)
          );
          const deletionResults = await env.DB.batch(deletionStatements);
          const deleted = deletionResults?.[deletionStatements.length - 1];
          if (Number(deleted?.meta?.changes || 0) !== 1) {
            return json({ error: "Memory not found" }, 404);
          }
          return json({ message: "Memory deleted" });
        }
      }

      // Explicitly requested speech transcription. Audio and transcript are never persisted.
      if (method === "POST" && path === "/api/transcribe") {
        const ai = createAiProvider(env.AI);
        if (!ai.isAvailable()) {
          return json({ error: "Speech transcription is not configured" }, 503);
        }
        const contentType = (request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
        const allowedAudioTypes = new Set(["audio/mpeg", "audio/mp4", "audio/aac", "audio/wav", "audio/ogg", "audio/webm", "audio/x-wav", "audio/3gpp", "audio/amr"]);
        if (!allowedAudioTypes.has(contentType)) {
          return json({ error: "Unsupported audio format" }, 415);
        }
        const declaredLength = Number(request.headers.get("Content-Length"));
        const maxTranscriptionBytes = 2 * 1024 * 1024;
        if (Number.isFinite(declaredLength) && declaredLength > maxTranscriptionBytes) {
          return json({ error: "Audio must not exceed 2 MB for transcription" }, 413);
        }
        const audio = await readRequestBodyLimited(request, maxTranscriptionBytes);
        if (!audio) {
          return json({ error: "Audio must not exceed 2 MB for transcription" }, 413);
        }
        if (!audio.byteLength) {
          return json({ error: "Audio must be between 1 byte and 2 MB" }, 413);
        }

        // Limit each account to 10 inference requests per rolling hour to prevent abuse.
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS transcription_rate_limits (
            user_id TEXT PRIMARY KEY,
            window_started INTEGER NOT NULL,
            attempts INTEGER NOT NULL DEFAULT 0
          )
        `).run();
        const now = Math.floor(Date.now() / 1000);
        const windowStart = now - 3600;
        await env.DB.prepare(
          `INSERT INTO transcription_rate_limits (user_id, window_started, attempts)
           VALUES (?, ?, 1)
           ON CONFLICT(user_id) DO UPDATE SET
             window_started = CASE WHEN transcription_rate_limits.window_started <= ? THEN excluded.window_started ELSE transcription_rate_limits.window_started END,
             attempts = CASE WHEN transcription_rate_limits.window_started <= ? THEN 1 ELSE transcription_rate_limits.attempts + 1 END`
        ).bind(currentUser.sub, now, windowStart, windowStart).run();
        const usage = await env.DB.prepare(
          "SELECT attempts FROM transcription_rate_limits WHERE user_id = ?"
        ).bind(currentUser.sub).first();
        if (Number(usage?.attempts || 0) > 10) {
          return json({ error: "Transcription limit reached. Try again later." }, 429);
        }

        try {
          const result = await ai.run("@cf/openai/whisper", {
            audio: Array.from(new Uint8Array(audio))
          });
          const text = String(result?.text || "").trim();
          if (!text) return json({ error: "No clear speech was detected" }, 422);
          return json({ text });
        } catch (error) {
          console.error("Speech transcription inference failed:", error?.name || "Error");
          return json({ error: "Speech transcription failed. Please try again." }, 502);
        }
      }


      // Directional user blocks; shared group membership and group messages remain unchanged.
      if (path === "/api/blocks" || path.startsWith("/api/blocks/") ||
          path === "/api/messages" || path === "/api/media" || path === "/api/ephemeral-messages" ||
          path === "/api/users/search" || path === "/api/friends" ||
          path.startsWith("/api/profile/photo/") || path === "/api/statuses") {
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS blocked_users (
            blocker_id TEXT NOT NULL,
            blocked_id TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (blocker_id, blocked_id),
            CHECK (blocker_id <> blocked_id),
            FOREIGN KEY (blocker_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (blocked_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
      }
      if (path === "/api/blocks" && method === "GET") {
        const result = await env.DB.prepare(
          "SELECT blocked_id AS userId, created_at AS blockedAt FROM blocked_users WHERE blocker_id = ? ORDER BY created_at DESC"
        ).bind(currentUser.sub).all();
        return json({ blockedUsers: result.results || [] });
      }
      if (path === "/api/blocks" && (method === "POST" || method === "DELETE")) {
        const body = method === "POST" ? await readJsonRequestLimited(request) : {};
        const targetId = String(body.userId || url.searchParams.get("userId") || "").trim();
        if (!targetId || targetId.length > 128 || targetId === currentUser.sub) {
          return json({ error: "Invalid user to block" }, 400);
        }
        const target = await env.DB.prepare("SELECT id FROM users WHERE id = ?").bind(targetId).first();
        if (!target) return json({ error: "User not found" }, 404);
        if (method === "POST") {
          await env.DB.prepare("INSERT OR IGNORE INTO blocked_users (blocker_id, blocked_id) VALUES (?, ?)")
            .bind(currentUser.sub, targetId).run();
          return json({ message: "User blocked", userId: targetId }, 201);
        }
        await env.DB.prepare("DELETE FROM blocked_users WHERE blocker_id = ? AND blocked_id = ?")
          .bind(currentUser.sub, targetId).run();
        return json({ message: "User unblocked", userId: targetId });
      }
      async function isBlockedPair(userA, userB) {
        if (!userA || !userB || userA === userB) return false;
        return Boolean(await env.DB.prepare(
          "SELECT 1 FROM blocked_users WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?) LIMIT 1"
        ).bind(userA, userB, userB, userA).first());
      }

      // Ephemeral private messages are stored only in D1 (never sent to Firebase).
      // The ten-second deletion window starts when the recipient first fetches the message.
      if (path === "/api/ephemeral-messages" && (method === "GET" || method === "POST")) {
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS ephemeral_messages (
            id TEXT PRIMARY KEY,
            sender_id TEXT NOT NULL,
            receiver_id TEXT NOT NULL,
            body TEXT NOT NULL,
            created_at INTEGER NOT NULL DEFAULT (unixepoch()),
            read_at INTEGER,
            delete_at INTEGER,
            FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (receiver_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        await env.DB.prepare(
          "CREATE INDEX IF NOT EXISTS idx_ephemeral_conversation ON ephemeral_messages(sender_id, receiver_id, created_at)"
        ).run();
        await env.DB.prepare(
          "CREATE INDEX IF NOT EXISTS idx_ephemeral_expiration ON ephemeral_messages(delete_at)"
        ).run();
        await env.DB.prepare(
          "DELETE FROM ephemeral_messages WHERE delete_at IS NOT NULL AND delete_at <= unixepoch()"
        ).run();

        if (method === "POST") {
          const body = await readJsonRequestLimited(request);
          const receiverId = String(body.receiverId || "").trim();
          const message = String(body.body || "").trim();
          if (!receiverId || !message) {
            return json({ error: "Receiver and message are required" }, 400);
          }
          if (receiverId === currentUser.sub) {
            return json({ error: "Cannot message yourself" }, 400);
          }
          if (await isBlockedPair(currentUser.sub, receiverId)) return json({ error: "Private communication is unavailable" }, 403);
          if (message.length > 5000) {
            return json({ error: "Message is too long" }, 400);
          }
          const friendship = await env.DB.prepare(
            "SELECT 1 FROM friendships WHERE user_id = ? AND friend_id = ?"
          ).bind(currentUser.sub, receiverId).first();
          if (!friendship) return json({ error: "You can only message friends" }, 403);

          const id = crypto.randomUUID();
          await env.DB.prepare(
            "INSERT INTO ephemeral_messages (id, sender_id, receiver_id, body) VALUES (?, ?, ?, ?)"
          ).bind(id, currentUser.sub, receiverId, message).run();
          // Deliberately no push notification: ephemeral content must not be copied to Firebase.
          return json({ message: "Ephemeral message sent", id }, 201);
        }

        const friendId = (url.searchParams.get("with") || "").trim();
        if (!friendId) return json({ error: "Friend ID is required" }, 400);
        if (await isBlockedPair(currentUser.sub, friendId)) return json({ error: "Private communication is unavailable" }, 403);
        const friendship = await env.DB.prepare(
          "SELECT 1 FROM friendships WHERE user_id = ? AND friend_id = ?"
        ).bind(currentUser.sub, friendId).first();
        if (!friendship) return json({ error: "You can only view chats with friends" }, 403);

        // First retrieval by the recipient is the read event; start the ten-second TTL once.
        await env.DB.prepare(
          `UPDATE ephemeral_messages
           SET read_at = unixepoch(), delete_at = unixepoch() + 10
           WHERE sender_id = ? AND receiver_id = ? AND read_at IS NULL`
        ).bind(friendId, currentUser.sub).run();

        const result = await env.DB.prepare(
          `SELECT id, sender_id, receiver_id, body, created_at, read_at, delete_at
           FROM ephemeral_messages
           WHERE ((sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?))
             AND (delete_at IS NULL OR delete_at > unixepoch())
           ORDER BY created_at ASC, id ASC
           LIMIT 200`
        ).bind(currentUser.sub, friendId, friendId, currentUser.sub).all();
        const messages = result.results || [];
        // Schedule physical D1 deletion for ten seconds after the recipient's first read.
        // Cron cleanup remains a recovery path if the request's background task is interrupted.
        const backgroundScheduler = createBackgroundTaskScheduler(ctx);
        if (ctx && typeof ctx.waitUntil === "function") {
          for (const message of messages) {
            const deleteAt = Number(message.delete_at || 0);
            if (!message.id || !Number.isFinite(deleteAt) || deleteAt <= 0) continue;
            const delay = Math.max(0, deleteAt * 1000 - Date.now());
            backgroundScheduler.schedule(() =>
              new Promise(resolve => setTimeout(resolve, delay))
                .then(() => env.DB.prepare(
                  "DELETE FROM ephemeral_messages WHERE id = ? AND delete_at IS NOT NULL AND delete_at <= unixepoch()"
                ).bind(message.id).run())
                .catch(error => console.error("Ephemeral message deletion task failed:", error?.name || "Error"))
            );
          }
        }
        return json({ messages });
      }

      // Rotate the one-time recovery code after verifying the current password.
      if (method === "POST" && path === "/api/recovery-code") {
        const body = await readJsonRequestLimited(request);
        const password = String(body.password || "");
        const user = await env.DB.prepare(
          "SELECT password_hash, password_salt FROM users WHERE id = ?"
        ).bind(currentUser.sub).first();
        if (!user || !password || await hashPassword(password, user.password_salt) !== user.password_hash) {
          return json({ error: "كلمة المرور الحالية غير صحيحة" }, 401);
        }
        const recovery = await generateRecoveryCode();
        await saveRecoveryCode(env, currentUser.sub, recovery);
        return json({
          recoveryCode: recovery.code,
          message: "احفظ رمز الاسترداد في مكان آمن؛ لن يظهر مرة أخرى."
        });
      }

      // Private profile photos use their own namespace and never enter chat-media expiry.
      const profilePhotoPrefix = "/api/profile/photo/";
      if (path.startsWith(profilePhotoPrefix) && (method === "GET" || method === "POST")) {
        if (!env.TIGRIS_ACCESS_KEY_ID || !env.TIGRIS_SECRET_ACCESS_KEY) {
          return json({ error: "Profile photo storage is not configured" }, 503);
        }
        let targetUserId;
        try {
          targetUserId = decodeURIComponent(path.slice(profilePhotoPrefix.length));
          if (targetUserId === "me") targetUserId = currentUser.sub;
        } catch (_) {
          return json({ error: "Invalid profile identifier" }, 400);
        }
        if (!targetUserId || targetUserId.length > 128) {
          return json({ error: "Invalid profile identifier" }, 400);
        }
        await ensureProfilePhotos(env);

        if (method === "POST") {
          if (targetUserId !== currentUser.sub) return json({ error: "You can only update your own photo" }, 403);
          const contentType = (request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
          if (!["image/jpeg", "image/png", "image/webp"].includes(contentType)) {
            return json({ error: "Use a JPEG, PNG, or WebP image" }, 415);
          }
          const declaredLength = Number(request.headers.get("Content-Length"));
          const maxPhotoBytes = 4 * 1024 * 1024;
          if (Number.isFinite(declaredLength) && declaredLength > maxPhotoBytes) {
            return json({ error: "Profile photo must not exceed 4 MiB" }, 413);
          }
          const bytes = await readRequestBodyLimited(request, maxPhotoBytes);
          if (!bytes || !bytes.length) {
            return json({ error: "Profile photo must be between 1 byte and 4 MiB" }, 413);
          }
          if (detectProfileImageType(bytes) !== contentType) {
            return json({ error: "Image content does not match its declared type" }, 415);
          }
          const previous = await env.DB.prepare(
            "SELECT object_key FROM profile_photos WHERE user_id = ?"
          ).bind(currentUser.sub).first();
          const objectKey = "profiles/" + currentUser.sub + "/" + crypto.randomUUID();
                  const storageUrl = createObjectStorageUrl(env, objectKey);
          const storage = createS3ObjectStorageProvider(env, AwsClient);
          const putResponse = await storage.fetch(storageUrl, {
            method: "PUT",
            headers: {
              "Content-Type": contentType,
              "x-amz-meta-ownerid": currentUser.sub,
              "x-amz-meta-contenttype": contentType
            },
            body: bytes
          });
          if (!putResponse.ok) {
            return json({ error: "Profile photo upload failed", storageStatus: putResponse.status }, 502);
          }
          try {
            await env.DB.prepare(`
              INSERT INTO profile_photos (user_id, object_key, content_type, updated_at)
              VALUES (?, ?, ?, strftime('%Y-%m-%d %H:%M:%f', 'now'))
              ON CONFLICT(user_id) DO UPDATE SET
                object_key = excluded.object_key,
                content_type = excluded.content_type,
                updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now')
            `).bind(currentUser.sub, objectKey, contentType).run();
          } catch (error) {
            try { await storage.fetch(storageUrl, { method: "DELETE" }); } catch (_) {}
            throw error;
          }
          if (previous?.object_key && previous.object_key !== objectKey) {
            try {
              await storage.delete(String(previous.object_key));
            } catch (error) {
              console.error("Previous profile photo cleanup failed:", error?.name || "Error");
            }
          }
          const saved = await env.DB.prepare(
            "SELECT updated_at FROM profile_photos WHERE user_id = ?"
          ).bind(currentUser.sub).first();
          return json({
            photoUrl: "/api/profile/photo/" + encodeURIComponent(currentUser.sub),
            updatedAt: saved?.updated_at || null
          }, 201);
        }

        if (targetUserId !== currentUser.sub) {
          if (await isBlockedPair(currentUser.sub, targetUserId)) return json({ error: "Profile photo access denied" }, 403);
          const friendship = await env.DB.prepare(
            `SELECT 1 FROM friendships
             WHERE (user_id = ? AND friend_id = ?)
                OR (user_id = ? AND friend_id = ?)
             LIMIT 1`
          ).bind(currentUser.sub, targetUserId, targetUserId, currentUser.sub).first();
          if (!friendship) {
            const sharedGroup = await env.DB.prepare(
              `SELECT 1
               FROM group_members mine
               JOIN group_members theirs ON theirs.group_id = mine.group_id
               WHERE mine.user_id = ? AND theirs.user_id = ?
               LIMIT 1`
            ).bind(currentUser.sub, targetUserId).first();
            if (!sharedGroup) {
              // A discoverable public profile may be opened from search or matched
              // phone contacts without a friendship or shared group. Keep private
              // profiles protected by the same searchable preference as discovery.
              await env.DB.prepare(`
                CREATE TABLE IF NOT EXISTS user_privacy (
                  user_id TEXT PRIMARY KEY,
                  searchable INTEGER NOT NULL DEFAULT 1,
                  read_receipts INTEGER NOT NULL DEFAULT 1,
                  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                )
              `).run();
              const privacy = await env.DB.prepare(
                "SELECT searchable FROM user_privacy WHERE user_id = ?"
              ).bind(targetUserId).first();
              if (Number(privacy?.searchable ?? 1) !== 1) {
                return json({ error: "Profile photo access denied" }, 403);
              }
            }
          }
        }
        const photo = await env.DB.prepare(
          "SELECT object_key, content_type, updated_at FROM profile_photos WHERE user_id = ?"
        ).bind(targetUserId).first();
        if (!photo?.object_key) return json({ error: "Profile photo not found" }, 404);
        const objectPath = String(photo.object_key).split("/").map(encodeURIComponent).join("/");
        const storageUrl = createObjectStorageUrl(env, photo.object_key);
        const storage = createS3ObjectStorageProvider(env, AwsClient);
        const stored = await storage.fetch(storageUrl, { method: "GET" });
        if (stored.status === 404) return json({ error: "Profile photo not found" }, 404);
        if (!stored.ok) return json({ error: "Profile photo could not be loaded" }, 502);
        return new Response(await stored.arrayBuffer(), {
          status: 200,
          headers: {
            ...corsHeaders,
            "Content-Type": photo.content_type,
            "Cache-Control": "private, max-age=300",
            "Vary": "Authorization",
            "X-Content-Type-Options": "nosniff"
          }
        });
      }

      // Phone numbers are immutable after registration. Profile edits may only
      // change the display name; ignore legacy clients that still submit body.phone.
      if (method === "POST" && path === "/api/profile") {
        await ensureProfilePhotos(env);
        const body = await readJsonRequestLimited(request);
        const displayName = String(body.displayName || "").trim();
        if (!displayName || displayName.length > 60) {
          return json({ error: "Display name must be 1-60 characters" }, 400);
        }
        const updateResult = await env.DB.prepare(
          "UPDATE users SET display_name = ? WHERE id = ?"
        ).bind(displayName, currentUser.sub).run();
        const user = await env.DB.prepare(
          `SELECT u.id, u.username, u.display_name, u.phone,
                  p.updated_at AS photo_updated_at
           FROM users u LEFT JOIN profile_photos p ON p.user_id = u.id
           WHERE u.id = ?`
        ).bind(currentUser.sub).first();
        if (!user) return json({ error: "User not found" }, 404);
        if (Number(updateResult?.meta?.changes || 0) !== 1) {
          return json({ error: "User not found" }, 404);
        }
        return json({ user: cleanUser(user), message: "Profile updated" });
      }

      // Privacy settings for the authenticated account
      if ((method === "GET" || method === "POST") && path === "/api/privacy") {
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS user_privacy (
            user_id TEXT PRIMARY KEY,
            searchable INTEGER NOT NULL DEFAULT 1,
            read_receipts INTEGER NOT NULL DEFAULT 1,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        if (method === "POST") {
          const body = await readJsonRequestLimited(request);
          const existing = await env.DB.prepare(
            "SELECT searchable, read_receipts FROM user_privacy WHERE user_id = ?"
          ).bind(currentUser.sub).first();
          // Partial updates must never silently turn a disabled privacy option back on.
          const searchable = typeof body.searchable === "boolean"
            ? Number(body.searchable) : Number(existing?.searchable ?? 1);
          const readReceipts = typeof body.readReceipts === "boolean"
            ? Number(body.readReceipts) : Number(existing?.read_receipts ?? 1);
          await env.DB.prepare(`
            INSERT INTO user_privacy (user_id, searchable, read_receipts)
            VALUES (?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET
              searchable = excluded.searchable,
              read_receipts = excluded.read_receipts,
              updated_at = CURRENT_TIMESTAMP
          `).bind(currentUser.sub, searchable, readReceipts).run();
        }
        const settings = await env.DB.prepare(
          "SELECT searchable, read_receipts FROM user_privacy WHERE user_id = ?"
        ).bind(currentUser.sub).first();
        return json({
          privacy: {
            searchable: settings ? settings.searchable === 1 : true,
            readReceipts: settings ? settings.read_receipts === 1 : true
          }
        });
      }

      // Per-account notification preferences (delivery is handled by the push service).
      if ((method === "GET" || method === "POST") && path === "/api/notification-settings") {
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS notification_preferences (
            user_id TEXT PRIMARY KEY,
            messages INTEGER NOT NULL DEFAULT 1,
            groups INTEGER NOT NULL DEFAULT 1,
            statuses INTEGER NOT NULL DEFAULT 1,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        if (method === "POST") {
          const body = await readJsonRequestLimited(request);
          const existing = await env.DB.prepare(
            "SELECT messages, groups, statuses FROM notification_preferences WHERE user_id = ?"
          ).bind(currentUser.sub).first();
          const messages = typeof body.messages === "boolean"
            ? Number(body.messages) : Number(existing?.messages ?? 1);
          const groups = typeof body.groups === "boolean"
            ? Number(body.groups) : Number(existing?.groups ?? 1);
          const statuses = typeof body.statuses === "boolean"
            ? Number(body.statuses) : Number(existing?.statuses ?? 1);
          await env.DB.prepare(`
            INSERT INTO notification_preferences (user_id, messages, groups, statuses)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET
              messages = excluded.messages,
              groups = excluded.groups,
              statuses = excluded.statuses,
              updated_at = CURRENT_TIMESTAMP
          `).bind(currentUser.sub, messages, groups, statuses).run();
        }
        const settings = await env.DB.prepare(
          "SELECT messages, groups, statuses FROM notification_preferences WHERE user_id = ?"
        ).bind(currentUser.sub).first();
        return json({ settings: {
          messages: settings ? settings.messages === 1 : true,
          groups: settings ? settings.groups === 1 : true,
          statuses: settings ? settings.statuses === 1 : true
        }});
      }

      // Register or revoke this account's Firebase device token.
      if ((method === "POST" || method === "DELETE") && path === "/api/devices/token") {
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS device_tokens (
            user_id TEXT NOT NULL,
            fcm_token TEXT PRIMARY KEY,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        const body = await readJsonRequestLimited(request);
        const fcmToken = String(body.fcmToken || "").trim();

        if (!fcmToken || fcmToken.length > 4096) {
          return json({ error: "Invalid device token" }, 400);
        }

        if (method === "DELETE") {
          const result = await env.DB.prepare(
            "DELETE FROM device_tokens WHERE user_id = ? AND fcm_token = ?"
          ).bind(currentUser.sub, fcmToken).run();
          return json({ message: "Device token unregistered", removed: Number(result?.meta?.changes || 0) });
        }

        await env.DB.prepare(
          `INSERT INTO device_tokens
           (user_id, fcm_token, updated_at)
           VALUES (?, ?, CURRENT_TIMESTAMP)
           ON CONFLICT(fcm_token)
           DO UPDATE SET
             user_id = excluded.user_id,
             updated_at = CURRENT_TIMESTAMP`
        ).bind(currentUser.sub, fcmToken).run();

        return json({ message: "Device token registered" });
      }
      // Current user
      if (method === "GET" && path === "/api/me") {
        await ensureProfilePhotos(env);
        const user = await env.DB.prepare(
          `SELECT u.id, u.username, u.display_name, u.phone,
                  p.updated_at AS photo_updated_at
           FROM users u
           LEFT JOIN profile_photos p ON p.user_id = u.id
           WHERE u.id = ?`
        ).bind(currentUser.sub).first();

        if (!user) {
          return json({ error: "User not found" }, 404);
        }

        return json({ user: cleanUser(user) });
      }

      // Publish a 24-hour SPARK image/video status using private Tigris storage.
      if (method === "POST" && path === "/api/statuses/media") {
        if (!env.TIGRIS_ACCESS_KEY_ID || !env.TIGRIS_SECRET_ACCESS_KEY) {
          return json({ error: "Media storage credentials are not configured" }, 503);
        }
        const statusAllowed = await consumeLoginAttempt(env, "status", currentUser.sub, SPARK_POSTS_PER_RATE_WINDOW);
        if (!statusAllowed) {
          return new Response(JSON.stringify({ error: "Too many status posts. Please try again in 15 minutes." }), {
            status: 429, headers: { ...corsHeaders, "Retry-After": "900" }
          });
        }
        const contentType = (request.headers.get("Content-Type") || "").split(";")[0].toLowerCase();
        if (!/^(image\/(jpeg|png|webp|gif)|video\/(mp4|webm|quicktime))$/.test(contentType)) {
          return json({ error: "SPARK supports image and video media only" }, 415);
        }
        const declaredLength = Number(request.headers.get("Content-Length"));
        const maxStatusMediaBytes = 60 * 1024 * 1024;
        if (Number.isFinite(declaredLength) && declaredLength > maxStatusMediaBytes) {
          return json({ error: "SPARK media must not exceed 60 MB" }, 413);
        }
        const bytes = await readRequestBodyLimited(request, maxStatusMediaBytes);
        if (!bytes?.byteLength) return json({ error: "SPARK media is empty or too large" }, 413);
        // Never trust a client-supplied MIME type: validate the actual file signature
        // before storing it or serving it back to other accounts.
        if (detectSparkMediaType(bytes) !== contentType) {
          return json({ error: "SPARK file content does not match its declared media type" }, 415);
        }
        const caption = String(request.headers.get("X-Status-Caption") || "").trim();
        if (caption.length > 1000) return json({ error: "SPARK caption must not exceed 1000 characters" }, 400);

        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS status_posts (
            id TEXT PRIMARY KEY, user_id TEXT NOT NULL, content TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, expires_at TEXT NOT NULL,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS status_views (
            status_id TEXT NOT NULL, viewer_id TEXT NOT NULL,
            viewed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (status_id, viewer_id),
            FOREIGN KEY (status_id) REFERENCES status_posts(id) ON DELETE CASCADE,
            FOREIGN KEY (viewer_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS status_media (
            id TEXT PRIMARY KEY, status_id TEXT NOT NULL, object_key TEXT NOT NULL UNIQUE,
            file_name TEXT NOT NULL, content_type TEXT NOT NULL,
            size INTEGER NOT NULL, caption TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (status_id) REFERENCES status_posts(id) ON DELETE CASCADE
          )
        `).run();
        // Upgrade a pre-existing Preview table in place; CREATE IF NOT EXISTS
        // cannot add columns to tables created by older deployments.
        const statusMediaColumns = await env.DB.prepare("PRAGMA table_info(status_media)").all();
        const statusMediaColumnNames = new Set((statusMediaColumns.results || []).map(column => column.name));
        if (!statusMediaColumnNames.has("caption")) {
          await env.DB.prepare("ALTER TABLE status_media ADD COLUMN caption TEXT NOT NULL DEFAULT ''").run();
        }
        await env.DB.prepare("CREATE TABLE IF NOT EXISTS media_expirations (object_key TEXT PRIMARY KEY, expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS media_access (
            object_key TEXT PRIMARY KEY, owner_id TEXT NOT NULL, recipient_id TEXT,
            group_id TEXT, file_name TEXT NOT NULL, content_type TEXT NOT NULL, expires_at TEXT NOT NULL
          )
        `).run();

        const requestedStatusId = (request.headers.get("X-Status-Id") || "").trim();
        if (requestedStatusId.length > 128) return json({ error: "Invalid SPARK status identifier" }, 400);
        if (!requestedStatusId) {
          const activeStatuses = await env.DB.prepare(
            "SELECT COUNT(*) AS count FROM status_posts WHERE user_id = ? AND expires_at > CURRENT_TIMESTAMP"
          ).bind(currentUser.sub).first();
          if (Number(activeStatuses?.count || 0) >= SPARK_MAX_ACTIVE_STATUSES) {
            return json({
              error: "يمكنك الاحتفاظ بـ 5 حالات SPARK نشطة كحد أقصى، وتنتهي كل حالة بعد 24 ساعة.",
              code: "SPARK_ACTIVE_LIMIT",
              maxActive: SPARK_MAX_ACTIVE_STATUSES,
              durationHours: 24
            }, 429);
          }
        }
        const id = requestedStatusId || crypto.randomUUID();
        let existingStatusExpiry = null;
        if (requestedStatusId) {
          const existingStatus = await env.DB.prepare(
            "SELECT user_id, expires_at FROM status_posts WHERE id = ?"
          ).bind(requestedStatusId).first();
          if (!existingStatus || existingStatus.user_id !== currentUser.sub ||
              Date.parse(existingStatus.expires_at) <= Date.now()) {
            return json({ error: "SPARK status not found or expired" }, 404);
          }
          existingStatusExpiry = existingStatus.expires_at;
          const existingMediaCount = await env.DB.prepare(
            "SELECT COUNT(*) AS count FROM status_media WHERE status_id = ?"
          ).bind(requestedStatusId).first();
          if (Number(existingMediaCount?.count || 0) >= SPARK_MEDIA_PER_STATUS) {
            return json({ error: "A SPARK status can contain at most 10 media files" }, 409);
          }
        }
        const mediaId = crypto.randomUUID();
        const objectKey = currentUser.sub + "/" + crypto.randomUUID();
        const suppliedName = safeFileName(request.headers.get("X-File-Name") || "spark-media");
        const expiresAt = existingStatusExpiry || new Date(Date.now() + SPARK_STATUS_TTL_MS).toISOString().slice(0, 19).replace("T", " ");
            const storageUrl = createObjectStorageUrl(env, objectKey);
        const storage = createS3ObjectStorageProvider(env, AwsClient);
        const putResponse = await storage.fetch(storageUrl, {
          method: "PUT",
          headers: {
            "Content-Type": contentType,
            "x-amz-meta-ownerid": currentUser.sub,
            "x-amz-meta-filename": encodeURIComponent(suppliedName),
            "x-amz-meta-contenttype": contentType,
            "x-amz-meta-expiresat": expiresAt,
            "x-amz-meta-category": "spark"
          },
          body: bytes
        });
        if (!putResponse.ok) {
          return json({ error: "SPARK media upload failed", storageStatus: putResponse.status }, 502);
        }
        try {
          const statements = [];
          if (!requestedStatusId) {
            statements.push(env.DB.prepare(
              "INSERT INTO status_posts (id, user_id, content, expires_at) VALUES (?, ?, ?, ?)"
            ).bind(id, currentUser.sub, caption, expiresAt));
          }
          const mediaInsertIndex = statements.length;
          statements.push(
            // Enforce the 10-file ceiling atomically in D1 as well as with the
            // early count check above, so concurrent uploads cannot exceed it.
            env.DB.prepare(
              `INSERT INTO status_media (id, status_id, object_key, file_name, content_type, size, caption, created_at) SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM status_media WHERE status_id = ?) < ${SPARK_MEDIA_PER_STATUS}`
            ).bind(mediaId, id, objectKey, suppliedName, contentType, bytes.byteLength, caption, new Date().toISOString(), id),
            env.DB.prepare(
              "INSERT INTO media_expirations (object_key, expires_at) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM status_media WHERE object_key = ?)"
            ).bind(objectKey, expiresAt, objectKey),
            env.DB.prepare(
              "INSERT INTO media_access (object_key, owner_id, recipient_id, group_id, file_name, content_type, expires_at) SELECT ?, ?, NULL, NULL, ?, ?, ? WHERE EXISTS (SELECT 1 FROM status_media WHERE object_key = ?)"
            ).bind(objectKey, currentUser.sub, suppliedName, contentType, expiresAt, objectKey)
          );
          const savedRows = await env.DB.batch(statements);
          if (Number(savedRows?.[mediaInsertIndex]?.meta?.changes || 0) !== 1) {
            await rollbackSparkMediaUpload(env, storage, storageUrl, objectKey);
            return json({ error: "A SPARK status can contain at most 10 media files" }, 409);
          }
        } catch (error) {
          await rollbackSparkMediaUpload(env, storage, storageUrl, objectKey);
          throw error;
        }
        if (!requestedStatusId) {
          try {
            const recipients = await env.DB.prepare(
              `SELECT f.friend_id FROM friendships f
             WHERE f.user_id = ?
               AND EXISTS (
                 SELECT 1 FROM friendships reciprocal
                 WHERE reciprocal.user_id = f.friend_id AND reciprocal.friend_id = ?
               )`
            ).bind(currentUser.sub, currentUser.sub).all();
            await Promise.all((recipients.results || []).map(item =>
              sendSirajPush(env, item.friend_id, currentUser.sub,
                currentUser.username, "لحظة جديدة في SPARK", { category: "statuses", statusId: id })
            ));
          } catch (notificationError) {
            console.error("SPARK media notification dispatch failed:", notificationError);
          }
        }
        return json({
          status: {
            id, userId: currentUser.sub, content: caption,
            createdAt: new Date().toISOString(), expiresAt,
            media: { id: mediaId, attachmentId: objectKey, fileName: suppliedName, contentType, size: bytes.byteLength, caption }
          }
        }, 201);
      }

      // Publish a 24-hour text status
      if (method === "POST" && path === "/api/statuses") {
        // Prevent authenticated accounts from flooding friends with statuses.
        const statusAllowed = await consumeLoginAttempt(env, "status", currentUser.sub, SPARK_POSTS_PER_RATE_WINDOW);
        if (!statusAllowed) {
          return new Response(JSON.stringify({ error: "Too many status posts. Please try again in 15 minutes." }), {
            status: 429,
            headers: { ...corsHeaders, "Retry-After": "900" }
          });
        }
        const body = await readJsonRequestLimited(request);
        const content = String(body.content || "").trim();
        const backgroundKey = body.backgroundKey === undefined ? "midnight" : body.backgroundKey;
        const textColorKey = body.textColorKey === undefined ? "white" : body.textColorKey;
        const fontKey = body.fontKey === undefined ? "modern" : body.fontKey;

        if (!content || content.length > 1000) {
          return json({ error: "Status text must be between 1 and 1000 characters" }, 400);
        }
        if (typeof backgroundKey !== "string" || !SPARK_STATUS_BACKGROUNDS.has(backgroundKey) ||
            typeof textColorKey !== "string" || !SPARK_STATUS_TEXT_COLORS.has(textColorKey) ||
            typeof fontKey !== "string" || !SPARK_STATUS_FONTS.has(fontKey) ||
            (backgroundKey === "gold" && textColorKey !== "black") ||
            (backgroundKey !== "gold" && textColorKey === "black")) {
          return json({ error: "Unsupported SPARK text style" }, 400);
        }

        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS status_posts (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            content TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            expires_at TEXT NOT NULL,
            background_key TEXT NOT NULL DEFAULT 'midnight',
            text_color_key TEXT NOT NULL DEFAULT 'white',
            font_key TEXT NOT NULL DEFAULT 'modern',
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        await ensureSparkStatusStyleColumns(env);

        const activeStatuses = await env.DB.prepare(
          "SELECT COUNT(*) AS count FROM status_posts WHERE user_id = ? AND expires_at > CURRENT_TIMESTAMP"
        ).bind(currentUser.sub).first();
        if (Number(activeStatuses?.count || 0) >= SPARK_MAX_ACTIVE_STATUSES) {
          return json({
            error: "You can have up to 5 active SPARKs. They expire after 24 hours.",
            code: "SPARK_ACTIVE_LIMIT",
            maxActive: SPARK_MAX_ACTIVE_STATUSES,
            durationHours: 24
          }, 429);
        }

        const id = crypto.randomUUID();
        const expiresAt = new Date(Date.now() + SPARK_STATUS_TTL_MS)
          .toISOString().slice(0, 19).replace("T", " ");
        await env.DB.prepare(
          `INSERT INTO status_posts
             (id, user_id, content, expires_at, background_key, text_color_key, font_key)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).bind(id, currentUser.sub, content, expiresAt, backgroundKey, textColorKey, fontKey).run();

        // Status persistence is authoritative; push failures must not undo it.
        try {
          const recipients = await env.DB.prepare(
            `SELECT f.friend_id FROM friendships f
             WHERE f.user_id = ?
               AND EXISTS (
                 SELECT 1 FROM friendships reciprocal
                 WHERE reciprocal.user_id = f.friend_id AND reciprocal.friend_id = ?
               )`
          ).bind(currentUser.sub, currentUser.sub).all();
          await Promise.all((recipients.results || []).map(item =>
            sendSirajPush(env, item.friend_id, currentUser.sub,
              currentUser.username, "شارك لحظة جديدة في SPARK", { category: "statuses", statusId: id })
          ));
        } catch (notificationError) {
          console.error("Status notification dispatch failed:", notificationError);
        }

        return json({
          status: { id, content, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86400000).toISOString() }
        }, 201);
      }

      // List active statuses from the current user and their friends
      if (method === "GET" && path === "/api/statuses") {
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS status_posts (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            content TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            expires_at TEXT NOT NULL,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        await ensureSparkStatusStyleColumns(env);

        await ensureProfilePhotos(env);
        // A first-ever SPARK feed request must not query status_views before
        // the table has been created by the viewer endpoint.
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS status_views (
            status_id TEXT NOT NULL,
            viewer_id TEXT NOT NULL,
            viewed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (status_id, viewer_id),
            FOREIGN KEY (status_id) REFERENCES status_posts(id) ON DELETE CASCADE,
            FOREIGN KEY (viewer_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        const result = await env.DB.prepare(
          `SELECT s.id, s.user_id AS userId, u.username,
                  u.display_name AS displayName, s.content,
                  s.background_key AS backgroundKey,
                  s.text_color_key AS textColorKey,
                  s.font_key AS fontKey,
                  s.created_at AS createdAt, s.expires_at AS expiresAt,
                  CASE WHEN pp.user_id IS NOT NULL
                    THEN '/api/profile/photo/' || u.id ELSE NULL END AS photoUrl,
                  pp.updated_at AS photoUpdatedAt,
                  CASE WHEN s.user_id = ? THEN (SELECT COUNT(*) FROM status_views sv WHERE sv.status_id = s.id) ELSE 0 END AS viewCount,
                  CASE WHEN s.user_id != ? AND EXISTS (
                    SELECT 1 FROM status_views mine
                    WHERE mine.status_id = s.id AND mine.viewer_id = ?
                  ) THEN 1 ELSE 0 END AS isViewed
           FROM status_posts s
           JOIN users u ON u.id = s.user_id
           LEFT JOIN profile_photos pp ON pp.user_id = u.id
           WHERE s.expires_at > CURRENT_TIMESTAMP
             AND NOT EXISTS (
               SELECT 1 FROM blocked_users b
               WHERE (b.blocker_id = ? AND b.blocked_id = s.user_id)
                  OR (b.blocker_id = s.user_id AND b.blocked_id = ?)
             )
             AND (
               s.user_id = ?
               OR EXISTS (
                 SELECT 1 FROM friendships f
                 WHERE f.user_id = ? AND f.friend_id = s.user_id
                   AND EXISTS (
                     SELECT 1 FROM friendships reciprocal
                     WHERE reciprocal.user_id = s.user_id AND reciprocal.friend_id = ?
                   )
               )
             )
           ORDER BY s.created_at DESC
           LIMIT 100`
        ).bind(currentUser.sub, currentUser.sub, currentUser.sub, currentUser.sub, currentUser.sub, currentUser.sub, currentUser.sub, currentUser.sub).all();

        const statuses = result.results || [];
        if (statuses.length) {
          await env.DB.prepare(`
            CREATE TABLE IF NOT EXISTS status_media (
              id TEXT PRIMARY KEY, status_id TEXT NOT NULL, object_key TEXT NOT NULL UNIQUE,
              file_name TEXT NOT NULL, content_type TEXT NOT NULL,
              size INTEGER NOT NULL, caption TEXT NOT NULL DEFAULT '',
              created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
              FOREIGN KEY (status_id) REFERENCES status_posts(id) ON DELETE CASCADE
            )
          `).run();
          const ids = statuses.map(item => item.id);
          const placeholders = ids.map(() => "?").join(",");
          const mediaResult = await env.DB.prepare(
            `SELECT status_id AS statusId, object_key AS attachmentId,
                    file_name AS fileName, content_type AS contentType,
                    size, caption, created_at AS createdAt
             FROM status_media WHERE status_id IN (${placeholders}) ORDER BY created_at ASC`
          ).bind(...ids).all();
          const mediaByStatus = new Map();
          for (const media of mediaResult.results || []) {
            const list = mediaByStatus.get(media.statusId) || [];
            list.push(media);
            mediaByStatus.set(media.statusId, list);
          }
          for (const item of statuses) item.media = mediaByStatus.get(item.id) || [];
        } else {
          for (const item of statuses) item.media = [];
        }
        return json({ statuses });
      }

      // Record unique SPARK viewers and expose the viewer list only to the status owner.
      const sparkViewerMatch = path.match(/^\/api\/statuses\/([^/]+)\/(view|viewers)$/);
      if (sparkViewerMatch) {
        let statusId;
        try { statusId = decodeURIComponent(sparkViewerMatch[1]); } catch (_) {
          return json({ error: "Invalid SPARK status identifier" }, 400);
        }
        const action = sparkViewerMatch[2];
        const status = await env.DB.prepare(
          "SELECT user_id FROM status_posts WHERE id = ? AND expires_at > CURRENT_TIMESTAMP"
        ).bind(statusId).first();
        if (!status) return json({ error: "SPARK status not found or expired" }, 404);
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS status_views (
            status_id TEXT NOT NULL, viewer_id TEXT NOT NULL,
            viewed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (status_id, viewer_id),
            FOREIGN KEY (status_id) REFERENCES status_posts(id) ON DELETE CASCADE,
            FOREIGN KEY (viewer_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        if (action === "view" && method === "POST") {
          if (status.user_id !== currentUser.sub) {
            if (await isBlockedPair(currentUser.sub, status.user_id)) {
              return json({ error: "SPARK status access denied" }, 403);
            }
            const friendship = await env.DB.prepare(
              `SELECT 1 FROM friendships f
               WHERE f.user_id = ? AND f.friend_id = ?
                 AND EXISTS (
                   SELECT 1 FROM friendships reciprocal
                   WHERE reciprocal.user_id = ? AND reciprocal.friend_id = ?
                 )`
            ).bind(currentUser.sub, status.user_id, status.user_id, currentUser.sub).first();
            if (!friendship) return json({ error: "SPARK status access denied" }, 403);
            await env.DB.prepare(
              "INSERT OR IGNORE INTO status_views (status_id, viewer_id) VALUES (?, ?)"
            ).bind(statusId, currentUser.sub).run();
          }
          if (status.user_id === currentUser.sub) {
            const count = await env.DB.prepare(
              "SELECT COUNT(*) AS count FROM status_views WHERE status_id = ?"
            ).bind(statusId).first();
            return json({ statusId, viewCount: Number(count?.count || 0) });
          }
          return json({ statusId, viewed: true });
        }
        if (action === "viewers" && method === "GET") {
          if (status.user_id !== currentUser.sub) return json({ error: "Only the status owner can view this list" }, 403);
          const viewers = await env.DB.prepare(
            `SELECT sv.viewed_at AS viewedAt, u.id, u.display_name AS displayName, u.username
             FROM status_views sv JOIN users u ON u.id = sv.viewer_id
             WHERE sv.status_id = ? ORDER BY sv.viewed_at DESC LIMIT 100`
          ).bind(statusId).all();
          return json({ viewers: viewers.results || [] });
        }
        return json({ error: "Method not allowed" }, 405);
      }


      // Private voice replies for SPARK. Audio objects inherit the parent status expiry.
      const sparkAudioReplyMatch = path.match(/^\/api\/statuses\/([^/]+)\/audio-replies(?:\/([^/]+))?$/);
      if (sparkAudioReplyMatch) {
        let statusId, audioReplyId = null;
        try {
          statusId = decodeURIComponent(sparkAudioReplyMatch[1]);
          audioReplyId = sparkAudioReplyMatch[2] ? decodeURIComponent(sparkAudioReplyMatch[2]) : null;
        } catch (_) {
          return json({ error: "Invalid SPARK audio reply identifier" }, 400);
        }
        if (!statusId || statusId.length > 128 || (audioReplyId && audioReplyId.length > 128)) {
          return json({ error: "Invalid SPARK audio reply identifier" }, 400);
        }
        const status = await env.DB.prepare(
          "SELECT user_id, expires_at FROM status_posts WHERE id = ? AND expires_at > CURRENT_TIMESTAMP"
        ).bind(statusId).first();
        if (!status) return json({ error: "SPARK status not found or expired" }, 404);
        const isOwner = status.user_id === currentUser.sub;
        if (!isOwner) {
          if (await isBlockedPair(currentUser.sub, status.user_id)) {
            return json({ error: "SPARK status access denied" }, 403);
          }
          const friendship = await env.DB.prepare(
            `SELECT 1 FROM friendships f
             WHERE f.user_id = ? AND f.friend_id = ?
               AND EXISTS (
                 SELECT 1 FROM friendships reciprocal
                 WHERE reciprocal.user_id = ? AND reciprocal.friend_id = ?
               )`
          ).bind(currentUser.sub, status.user_id, status.user_id, currentUser.sub).first();
          if (!friendship) return json({ error: "SPARK status access denied" }, 403);
        }
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS status_audio_replies (
            id TEXT PRIMARY KEY, status_id TEXT NOT NULL, user_id TEXT NOT NULL,
            object_key TEXT NOT NULL UNIQUE, content_type TEXT NOT NULL,
            size INTEGER NOT NULL, duration_ms INTEGER NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (status_id) REFERENCES status_posts(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        if (method === "POST" && !audioReplyId) {
          if (!env.TIGRIS_ACCESS_KEY_ID || !env.TIGRIS_SECRET_ACCESS_KEY) {
            return json({ error: "Media storage credentials are not configured" }, 503);
          }
          if (!(await consumeLoginAttempt(env, "spark_audio_reply", currentUser.sub, 10))) {
            return new Response(JSON.stringify({ error: "Too many SPARK voice replies. Try again later." }), {
              status: 429, headers: { ...corsHeaders, "Retry-After": "900" }
            });
          }
          const contentType = (request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
          if (contentType !== "audio/mp4") return json({ error: "SPARK voice replies must use AAC audio in an MP4 container" }, 415);
          const durationMs = Number(request.headers.get("X-Audio-Duration-Ms"));
          if (!Number.isInteger(durationMs) || durationMs < 1000 || durationMs > 60000) {
            return json({ error: "SPARK voice replies must be between 1 and 60 seconds" }, 400);
          }
          await env.DB.prepare("CREATE TABLE IF NOT EXISTS media_expirations (object_key TEXT PRIMARY KEY, expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
          const maxAudioReplyBytes = 5 * 1024 * 1024;
          const declaredLength = Number(request.headers.get("Content-Length"));
          if (Number.isFinite(declaredLength) && declaredLength > maxAudioReplyBytes) {
            return json({ error: "SPARK voice replies must not exceed 5 MB" }, 413);
          }
          const bytes = await readRequestBodyLimited(request, maxAudioReplyBytes);
          if (!bytes?.byteLength) return json({ error: "SPARK audio is empty or exceeds 5 MB" }, 413);
          const audioSignature = bytes.length >= 12
            ? String.fromCharCode(...bytes.slice(4, 8))
            : "";
          if (audioSignature !== "ftyp") return json({ error: "Invalid AAC audio file" }, 415);

          const audioReplyId = crypto.randomUUID();
          const objectKey = currentUser.sub + "/spark-audio/" + crypto.randomUUID();
          const expiresAt = status.expires_at;
                  const storageUrl = createObjectStorageUrl(env, objectKey);
          const storage = createS3ObjectStorageProvider(env, AwsClient);
          const putResponse = await storage.fetch(storageUrl, {
            method: "PUT",
            headers: {
              "Content-Type": contentType,
              "x-amz-meta-ownerid": currentUser.sub,
              "x-amz-meta-statusid": statusId,
              "x-amz-meta-expiresat": expiresAt,
              "x-amz-meta-category": "spark-audio-reply"
            },
            body: bytes
          });
          if (!putResponse.ok) return json({ error: "SPARK voice reply upload failed" }, 502);
          try {
            await env.DB.batch([
              env.DB.prepare(
                "INSERT INTO status_audio_replies (id, status_id, user_id, object_key, content_type, size, duration_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
              ).bind(audioReplyId, statusId, currentUser.sub, objectKey, contentType, bytes.byteLength, durationMs, new Date().toISOString()),
              env.DB.prepare(
                "INSERT INTO media_expirations (object_key, expires_at) VALUES (?, ?)"
              ).bind(objectKey, expiresAt)
            ]);
          } catch (error) {
            // Use the same rollback policy as SPARK image/video uploads:
            // failed deletion is queued for immediate scheduled cleanup.
            await rollbackSparkMediaUpload(env, storage, storageUrl, objectKey);
            throw error;
          }
          if (!isOwner) {
            try {
              const sender = await env.DB.prepare("SELECT display_name FROM users WHERE id = ?").bind(currentUser.sub).first();
              await sendSirajPush(env, status.user_id, currentUser.sub,
                sender?.display_name || currentUser.username || "مستخدم برق",
                "رد صوتي جديد على SPARK", { category: "statuses", statusId });
            } catch (notificationError) {
              console.error("SPARK audio reply notification failed:", notificationError);
            }
          }
          return json({ audioReply: {
            id: audioReplyId, statusId, userId: currentUser.sub,
            contentType, size: bytes.byteLength, durationMs,
            createdAt: new Date().toISOString()
          } }, 201);
        }
        if (method === "GET" && !audioReplyId) {
          const rows = await env.DB.prepare(
            `SELECT r.id, r.user_id AS userId, r.content_type AS contentType,
                    r.duration_ms AS durationMs, r.created_at AS createdAt,
                    u.display_name AS displayName, u.username
             FROM status_audio_replies r JOIN users u ON u.id = r.user_id
             WHERE r.status_id = ? ORDER BY r.created_at ASC LIMIT 100`
          ).bind(statusId).all();
          return json({ audioReplies: rows.results || [] });
        }
        if (method === "GET" && audioReplyId) {
          if (!env.TIGRIS_ACCESS_KEY_ID || !env.TIGRIS_SECRET_ACCESS_KEY) {
            return json({ error: "Media storage credentials are not configured" }, 503);
          }
          const row = await env.DB.prepare(
            `SELECT object_key AS objectKey, content_type AS contentType, expires_at AS expiresAt
             FROM status_audio_replies r JOIN status_posts s ON s.id = r.status_id
             WHERE r.id = ? AND r.status_id = ? AND s.expires_at > CURRENT_TIMESTAMP LIMIT 1`
          ).bind(audioReplyId, statusId).first();
          if (!row) return json({ error: "SPARK audio reply not found or expired" }, 404);
                  const storageUrl = createObjectStorageUrl(env, row.objectKey);
          const storage = createS3ObjectStorageProvider(env, AwsClient);
          const media = await storage.fetch(storageUrl);
          if (!media.ok) return json({ error: "SPARK audio reply media unavailable" }, media.status === 404 ? 404 : 502);
          return new Response(media.body, {
            status: 200,
            headers: {
              ...corsHeaders,
              "Content-Type": row.contentType,
              "Cache-Control": "private, no-store",
              "X-Content-Type-Options": "nosniff",
              "Content-Disposition": "inline"
            }
          });
        }
        return json({ error: "Method not allowed" }, 405);
      }

      // SPARK replies and reactions are available only while the status is active and visible.
      const sparkInteractionMatch = path.match(/^\/api\/statuses\/([^/]+)\/(reactions|replies)$/);
      if (sparkInteractionMatch) {
        let statusId;
        try { statusId = decodeURIComponent(sparkInteractionMatch[1]); } catch (_) {
          return json({ error: "Invalid SPARK status identifier" }, 400);
        }
        const action = sparkInteractionMatch[2];
        const status = await env.DB.prepare(
          "SELECT user_id, expires_at FROM status_posts WHERE id = ? AND expires_at > CURRENT_TIMESTAMP"
        ).bind(statusId).first();
        if (!status) return json({ error: "SPARK status not found or expired" }, 404);
        const isOwner = status.user_id === currentUser.sub;
        if (!isOwner) {
          if (await isBlockedPair(currentUser.sub, status.user_id)) {
            return json({ error: "SPARK status access denied" }, 403);
          }
          const friendship = await env.DB.prepare(
            `SELECT 1 FROM friendships f
             WHERE f.user_id = ? AND f.friend_id = ?
               AND EXISTS (
                 SELECT 1 FROM friendships reciprocal
                 WHERE reciprocal.user_id = ? AND reciprocal.friend_id = ?
               )`
          ).bind(currentUser.sub, status.user_id, status.user_id, currentUser.sub).first();
          if (!friendship) return json({ error: "SPARK status access denied" }, 403);
        }
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS status_reactions (
            status_id TEXT NOT NULL, user_id TEXT NOT NULL, emoji TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (status_id, user_id, emoji),
            FOREIGN KEY (status_id) REFERENCES status_posts(id) ON DELETE CASCADE
          )
        `).run();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS status_audio_replies (
            id TEXT PRIMARY KEY, status_id TEXT NOT NULL, user_id TEXT NOT NULL,
            object_key TEXT NOT NULL UNIQUE, content_type TEXT NOT NULL,
            size INTEGER NOT NULL, duration_ms INTEGER NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (status_id) REFERENCES status_posts(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS status_replies (
            id TEXT PRIMARY KEY, status_id TEXT NOT NULL, user_id TEXT NOT NULL,
            body TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (status_id) REFERENCES status_posts(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        if (action === "reactions") {
          if (method !== "POST" && method !== "DELETE") return json({ error: "Method not allowed" }, 405);
          const allowed = ["👍", "❤️", "😂", "😮", "😢", "😡", "🎉", "🔥"];
          const body = method === "POST" ? await readJsonRequestLimited(request) : null;
          const emoji = method === "POST" ? String(body.emoji || "") : (url.searchParams.get("emoji") || "");
          if (!allowed.includes(emoji)) return json({ error: "Unsupported reaction" }, 400);
          if (method === "POST") {
            await env.DB.prepare(
              "INSERT OR IGNORE INTO status_reactions (status_id, user_id, emoji) VALUES (?, ?, ?)"
            ).bind(statusId, currentUser.sub, emoji).run();
          } else {
            await env.DB.prepare(
              "DELETE FROM status_reactions WHERE status_id = ? AND user_id = ? AND emoji = ?"
            ).bind(statusId, currentUser.sub, emoji).run();
          }
          return json({ message: "SPARK reaction updated", statusId, emoji, active: method === "POST" });
        }
        if (method === "GET") {
          const replies = await env.DB.prepare(
            `SELECT r.id, r.body, r.created_at AS createdAt, r.user_id AS userId,
                    u.display_name AS displayName, u.username
             FROM status_replies r JOIN users u ON u.id = r.user_id
             WHERE r.status_id = ? ORDER BY r.created_at ASC LIMIT 100`
          ).bind(statusId).all();
          const audioReplies = await env.DB.prepare(
            `SELECT r.id, r.user_id AS userId, r.content_type AS contentType,
                    r.duration_ms AS durationMs, r.created_at AS createdAt,
                    u.display_name AS displayName, u.username
             FROM status_audio_replies r JOIN users u ON u.id = r.user_id
             WHERE r.status_id = ? ORDER BY r.created_at ASC LIMIT 100`
          ).bind(statusId).all();
          return json({ replies: replies.results || [], audioReplies: audioReplies.results || [] });
        }
        if (method === "POST") {
          const replyAllowed = await consumeLoginAttempt(env, "spark_reply", currentUser.sub, 20);
          if (!replyAllowed) return json({ error: "Too many SPARK replies. Try again later." }, 429);
          const body = await readJsonRequestLimited(request);
          const reply = String(body.body || "").trim();
          if (!reply || reply.length > 1000) return json({ error: "SPARK reply must be between 1 and 1000 characters" }, 400);
          const replyId = crypto.randomUUID();
          await env.DB.prepare(
            "INSERT INTO status_replies (id, status_id, user_id, body) VALUES (?, ?, ?, ?)"
          ).bind(replyId, statusId, currentUser.sub, reply).run();
          if (!isOwner) {
            try {
              const sender = await env.DB.prepare(
                "SELECT display_name FROM users WHERE id = ?"
              ).bind(currentUser.sub).first();
              await sendSirajPush(env, status.user_id, currentUser.sub,
                sender?.display_name || currentUser.username || "مستخدم برق",
                "رد جديد على SPARK", { category: "statuses", statusId });
            } catch (notificationError) {
              console.error("SPARK reply notification failed:", notificationError);
            }
          }
          return json({ reply: { id: replyId, statusId, userId: currentUser.sub, body: reply } }, 201);
        }
        return json({ error: "Method not allowed" }, 405);
      }

      // Ensure privacy preferences table exists for all authenticated accounts.
      if (path === "/api/users/search" || path === "/api/messages") {
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS user_privacy (
            user_id TEXT PRIMARY KEY,
            searchable INTEGER NOT NULL DEFAULT 1,
            read_receipts INTEGER NOT NULL DEFAULT 1,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
      }

      // Search users
      if (method === "GET" && path === "/api/users/search") {
        const q = (url.searchParams.get("q") || "").trim();

        if (q.length < 2) {
          return json({ users: [] });
        }
        // Bound authenticated directory enumeration and repeated expensive LIKE queries.
        if (!(await consumeLoginAttempt(env, "user-search", currentUser.sub, 120))) {
          return new Response(JSON.stringify({ error: "Too many searches. Please try again in 15 minutes." }), {
            status: 429,
            headers: { ...corsHeaders, "Retry-After": "900" }
          });
        }

        const byId = new Map();
        const usernameMatches = await env.DB.prepare(
          `SELECT id, username, display_name, phone
           FROM users
           WHERE id != ?
             AND username LIKE ?
             AND COALESCE((SELECT searchable FROM user_privacy WHERE user_id = users.id), 1) = 1
             AND NOT EXISTS (
               SELECT 1 FROM blocked_users b
               WHERE (b.blocker_id = ? AND b.blocked_id = users.id)
                  OR (b.blocker_id = users.id AND b.blocked_id = ?)
             )
           LIMIT 30`
        ).bind(currentUser.sub, "%" + q + "%", currentUser.sub, currentUser.sub).all();
        for (const candidate of usernameMatches.results || []) byId.set(candidate.id, candidate);

        // Phone lookup uses normalized digits so a Yemen local number can find
        // the same account saved with +967 / 00967, including Arabic/Persian digits.
        const normalizedQuery = q.replace(/[٠-٩۰-۹]/g, digit => {
          const code = digit.charCodeAt(0);
          return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660);
        }).replace(/\D/g, "");
        if (normalizedQuery.length >= 2) {
          const variants = phoneVariants(q);
          const suffixes = [...new Set(variants.filter(value => value.length >= 9).map(value => value.slice(-9)))];
          const exactClause = variants.length ? ` OR ${normalizedPhoneSql("phone")} IN (${variants.map(() => "?").join(", ")})` : "";
          const suffixClause = suffixes.length ? ` OR substr(${normalizedPhoneSql("phone")}, -9) IN (${suffixes.map(() => "?").join(", ")})` : "";
          const phoneMatches = await env.DB.prepare(
            `SELECT id, username, display_name, phone
             FROM users
             WHERE id != ?
               AND (${normalizedPhoneSql("phone")} LIKE ?${exactClause}${suffixClause})
               AND COALESCE((SELECT searchable FROM user_privacy WHERE user_id = users.id), 1) = 1
               AND NOT EXISTS (
                 SELECT 1 FROM blocked_users b
                 WHERE (b.blocker_id = ? AND b.blocked_id = users.id)
                    OR (b.blocker_id = users.id AND b.blocked_id = ?)
               )
             LIMIT 100`
          ).bind(currentUser.sub, "%" + normalizedQuery + "%", ...variants, ...suffixes, currentUser.sub, currentUser.sub).all();
          const localSearchDigits = normalizedQuery.startsWith("0")
            ? normalizedQuery.slice(1) : normalizedQuery;
          for (const candidate of phoneMatches.results || []) {
            const candidateDigits = String(candidate.phone || "").replace(/\D/g, "");
            if (phoneVariants(candidate.phone).some(value => variants.includes(value)) ||
                (localSearchDigits.length >= 2 && candidateDigits.includes(localSearchDigits))) {
              byId.set(candidate.id, candidate);
            }
          }
        }

        return json({ users: [...byId.values()].slice(0, 30).map(cleanUser) });
      }


      // Match phone contacts only after the client has obtained explicit permission.
      // Submitted phone numbers are processed in memory and are never persisted.
      if (method === "POST" && path === "/api/contacts/match") {
        const body = await readJsonRequestLimited(request);
        if (!Array.isArray(body.phones) || body.phones.length > 500) {
          return json({ error: "قائمة جهات الاتصال غير صالحة" }, 400);
        }
        // Contact matching performs several bounded database lookups; cap repeated bulk requests.
        if (!(await consumeLoginAttempt(env, "contact-match", currentUser.sub, 30))) {
          return new Response(JSON.stringify({ error: "Too many contact matching requests. Please try again in 15 minutes." }), {
            status: 429,
            headers: { ...corsHeaders, "Retry-After": "900" }
          });
        }
        const requested = new Set(
          body.phones.filter(value => typeof value === "string" && value.length <= 32)
            .flatMap(phoneVariants)
        );
        if (requested.size === 0) return json({ users: [] });
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS user_privacy (
            user_id TEXT PRIMARY KEY,
            searchable INTEGER NOT NULL DEFAULT 1,
            read_receipts INTEGER NOT NULL DEFAULT 1,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        // Query only submitted phone variants in bounded batches. This avoids scanning
        // the first 10,000 accounts and keeps matching reliable as the user base grows.
        const variants = [...requested];
        const matchedById = new Map();
        for (let offset = 0; offset < variants.length; offset += 40) {
          const chunk = variants.slice(offset, offset + 40);
          const placeholders = chunk.map(() => "?").join(", ");
          const normalizedPhone = normalizedPhoneSql("phone");
          const suffixes = chunk.map(value => value.slice(-9)).filter(value => value.length === 9);
          const suffixPlaceholders = suffixes.map(() => "?").join(", ");
          const result = await env.DB.prepare(
            `SELECT id, username, display_name, phone
             FROM users
             WHERE id != ? AND (
               ${normalizedPhone} IN (${placeholders})
               OR substr(${normalizedPhone}, -9) IN (${suffixPlaceholders || "''"})
             )
               AND COALESCE((SELECT searchable FROM user_privacy WHERE user_id = users.id), 1) = 1`
          ).bind(currentUser.sub, ...chunk, ...suffixes).all();
          for (const candidate of result.results || []) {
            if (phoneVariants(candidate.phone).some(phone => requested.has(phone))) {
              matchedById.set(candidate.id, candidate);
            }
          }
        }
        return json({ users: [...matchedById.values()].map(cleanUser) });
      }

      // Add a contact directly (no friend-request workflow).
      if (method === "POST" && path === "/api/contacts") {
        const body = await readJsonRequestLimited(request);
        const userId = String(body.userId || "").trim();
        if (!userId || userId === currentUser.sub) {
          return json({ error: "Invalid contact" }, 400);
        }
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS user_privacy (
            user_id TEXT PRIMARY KEY,
            searchable INTEGER NOT NULL DEFAULT 1,
            read_receipts INTEGER NOT NULL DEFAULT 1,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        const target = await env.DB.prepare(
          `SELECT u.id,
                  COALESCE((SELECT searchable FROM user_privacy WHERE user_id = u.id), 1) AS searchable
           FROM users u WHERE u.id = ?`
        ).bind(userId).first();
        if (!target || target.searchable !== 1) {
          return json({ error: "User not found" }, 404);
        }
        await env.DB.batch([
          env.DB.prepare(
            "INSERT OR IGNORE INTO friendships (user_id, friend_id) VALUES (?, ?)"
          ).bind(currentUser.sub, userId),
          env.DB.prepare(
            "INSERT OR IGNORE INTO friendships (user_id, friend_id) VALUES (?, ?)"
          ).bind(userId, currentUser.sub)
        ]);
        return json({ message: "Contact added", userId }, 201);
      }

      // Friend requests are intentionally disabled in BARQ.
      // Users add contacts directly through POST /api/contacts.
      if (method === "POST" && path === "/api/friends/requests") {
        return json({ error: "Friend requests are not supported. Add the contact directly." }, 410);
      }

      if (method === "GET" && path === "/api/friends/requests") {
        return json({ incoming: [], outgoing: [] });
      }

      if (method === "POST" && path.startsWith("/api/friends/requests/")) {
        return json({ error: "Friend requests are not supported. Add the contact directly." }, 410);
      }

      // Get friends and keep deleted chats separate from the underlying contacts.
      if (method === "GET" && path === "/api/friends") {
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS private_conversation_state (
            user_id TEXT NOT NULL,
            peer_id TEXT NOT NULL,
            hidden_at TEXT,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (user_id, peer_id),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (peer_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        await ensureProfilePhotos(env);
        const friends = await env.DB.prepare(
          `SELECT u.id, u.username, u.display_name, u.phone,
                  p.updated_at AS photo_updated_at,
                  CASE WHEN EXISTS (
                    SELECT 1 FROM private_conversation_state cs
                    WHERE cs.user_id = f.user_id AND cs.peer_id = f.friend_id
                      AND cs.hidden_at IS NOT NULL
                  ) THEN 1 ELSE 0 END AS chat_hidden
           FROM friendships f
           JOIN users u ON u.id = f.friend_id
           LEFT JOIN profile_photos p ON p.user_id = u.id
           WHERE f.user_id = ?
             AND NOT EXISTS (
               SELECT 1 FROM blocked_users b
               WHERE (b.blocker_id = f.user_id AND b.blocked_id = f.friend_id)
                  OR (b.blocker_id = f.friend_id AND b.blocked_id = f.user_id)
             )
           ORDER BY u.display_name`
        ).bind(currentUser.sub).all();

        return json({
          friends: (friends.results || []).map(cleanUser)
        });
      }

      // Preview-safe message interaction tables; production is never migrated here.
      if (path === "/api/messages" || path.startsWith("/api/messages/") ||
          path.startsWith("/api/conversations/") || path.startsWith("/api/groups/")) {
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS message_reactions (
            scope_type TEXT NOT NULL CHECK (scope_type IN ('private', 'group')),
            scope_id TEXT NOT NULL,
            message_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            emoji TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (scope_type, scope_id, message_id, user_id, emoji)
          )
        `).run();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS pinned_messages (
            scope_type TEXT NOT NULL CHECK (scope_type IN ('private', 'group')),
            scope_id TEXT NOT NULL,
            message_id TEXT NOT NULL,
            pinned_by TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (scope_type, scope_id, message_id, pinned_by)
          )
        `).run();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS hidden_private_messages (
            user_id TEXT NOT NULL,
            message_id TEXT NOT NULL,
            hidden_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (user_id, message_id),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE
          )
        `).run();
        // Distinguish a single-message "hide for me" from clearing the whole
        // conversation. Legacy rows default to message-level hiding.
        const hiddenMessageColumns = await env.DB.prepare("PRAGMA table_info(hidden_private_messages)").all();
        const hiddenMessageColumnNames = new Set((hiddenMessageColumns.results || []).map(column => column.name));
        if (!hiddenMessageColumnNames.has("hide_reason")) {
          await env.DB.prepare("ALTER TABLE hidden_private_messages ADD COLUMN hide_reason TEXT NOT NULL DEFAULT 'message'").run();
        }
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS private_conversation_state (
            user_id TEXT NOT NULL,
            peer_id TEXT NOT NULL,
            hidden_at TEXT,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (user_id, peer_id),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (peer_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
      }

      // Group chat tables and membership helpers.
      if (path === "/api/groups" || path.startsWith("/api/groups/")) {
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS chat_groups (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            owner_id TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS group_members (
            group_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            joined_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (group_id, user_id),
            FOREIGN KEY (group_id) REFERENCES chat_groups(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        // Optional admin assignments are stored separately so existing member
        // rows remain valid and default to the least-privileged "member" role.
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS group_member_roles (
            group_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (group_id, user_id),
            FOREIGN KEY (group_id, user_id)
              REFERENCES group_members(group_id, user_id) ON DELETE CASCADE
          )
        `).run();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS group_invites (
            token TEXT PRIMARY KEY,
            group_id TEXT NOT NULL,
            created_by TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            expires_at TEXT NOT NULL,
            revoked_at TEXT,
            FOREIGN KEY (group_id) REFERENCES chat_groups(id) ON DELETE CASCADE,
            FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS group_messages (
            id TEXT PRIMARY KEY,
            group_id TEXT NOT NULL,
            sender_id TEXT NOT NULL,
            body TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            reply_to_id TEXT,
            reply_to_body TEXT,
            reply_to_sender_id TEXT,
            edited_at TEXT,
            FOREIGN KEY (group_id) REFERENCES chat_groups(id) ON DELETE CASCADE,
            FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
      }

      if (method === "GET" && path === "/api/groups") {
        const result = await env.DB.prepare(`
          SELECT g.id, g.name, g.description, g.owner_id,
                 g.created_at,
                 (SELECT COUNT(*) FROM group_members m WHERE m.group_id = g.id) AS member_count,
                 CASE WHEN g.owner_id = ? THEN 'owner'
                      ELSE COALESCE(my_role.role, 'member') END AS current_role
          FROM chat_groups g
          JOIN group_members mine ON mine.group_id = g.id
          LEFT JOIN group_member_roles my_role
            ON my_role.group_id = g.id AND my_role.user_id = mine.user_id
          WHERE mine.user_id = ?
          ORDER BY g.created_at DESC
        `).bind(currentUser.sub, currentUser.sub).all();
        return json({ groups: result.results || [] });
      }

      if (method === "POST" && path === "/api/groups") {
        const body = await readJsonRequestLimited(request);
        const name = String(body.name || "").trim();
        const description = String(body.description || "").trim();
        if (!name || name.length > 80 || description.length > 300) {
          return json({ error: "Invalid group name or description" }, 400);
        }
        const id = crypto.randomUUID();
        await env.DB.batch([
          env.DB.prepare(
            "INSERT INTO chat_groups (id, name, description, owner_id) VALUES (?, ?, ?, ?)"
          ).bind(id, name, description, currentUser.sub),
          env.DB.prepare(
            "INSERT INTO group_members (group_id, user_id) VALUES (?, ?)"
          ).bind(id, currentUser.sub)
        ]);
        return json({ group: { id, name, description, owner_id: currentUser.sub, member_count: 1 } }, 201);
      }

      const groupInviteCreateMatch = path.match(new RegExp("^/api/groups/([^/]+)/invites$"));
      if (method === "POST" && groupInviteCreateMatch) {
        const groupId = groupInviteCreateMatch[1];
        const group = await env.DB.prepare(
          "SELECT owner_id FROM chat_groups WHERE id = ?"
        ).bind(groupId).first();
        if (!group) return json({ error: "Group not found" }, 404);
        const actorRole = group.owner_id === currentUser.sub ? "owner" :
          (await env.DB.prepare(
            "SELECT role FROM group_member_roles WHERE group_id = ? AND user_id = ?"
          ).bind(groupId, currentUser.sub).first())?.role || "member";
        if (actorRole !== "owner" && actorRole !== "admin") {
          return json({ error: "Only group owners and admins can create invite links" }, 403);
        }
        const token = crypto.randomUUID();
        const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
        await env.DB.prepare(
          "INSERT INTO group_invites (token, group_id, created_by, expires_at) VALUES (?, ?, ?, ?)"
        ).bind(token, groupId, currentUser.sub, expiresAt).run();
        return json({
          inviteCode: token,
          inviteUrl: "barq://group/join?code=" + encodeURIComponent(token),
          expiresAt,
        }, 201);
      }

      const groupInviteAcceptMatch = path.match(new RegExp("^/api/groups/invites/([^/]+)/accept$"));
      if (method === "POST" && groupInviteAcceptMatch) {
        const token = groupInviteAcceptMatch[1];
        const invite = await env.DB.prepare(
          `SELECT i.group_id AS groupId, g.name
           FROM group_invites i JOIN chat_groups g ON g.id = i.group_id
           WHERE i.token = ? AND i.revoked_at IS NULL AND i.expires_at > ?`
        ).bind(token, new Date().toISOString()).first();
        if (!invite) return json({ error: "Invite link is invalid or expired" }, 404);
        await env.DB.prepare(
          "INSERT OR IGNORE INTO group_members (group_id, user_id) VALUES (?, ?)"
        ).bind(invite.groupId, currentUser.sub).run();
        return json({ message: "Joined group", groupId: invite.groupId, groupName: invite.name });
      }

      const groupMemberMatch = path.match(/^\/api\/groups\/([^/]+)\/members$/);
      if (method === "GET" && groupMemberMatch) {
        const groupId = groupMemberMatch[1];
        const member = await env.DB.prepare(
          "SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?"
        ).bind(groupId, currentUser.sub).first();
        if (!member) return json({ error: "Group not found" }, 404);
        await ensureProfilePhotos(env);
        const result = await env.DB.prepare(`
          SELECT u.id, u.username, u.display_name, u.phone, m.joined_at,
                 p.updated_at AS photo_updated_at,
                 CASE WHEN g.owner_id = u.id THEN 1 ELSE 0 END AS is_owner,
                 CASE WHEN g.owner_id = u.id THEN 'owner'
                      ELSE COALESCE(r.role, 'member') END AS role
          FROM group_members m
          JOIN users u ON u.id = m.user_id
          JOIN chat_groups g ON g.id = m.group_id
          LEFT JOIN profile_photos p ON p.user_id = u.id
          LEFT JOIN group_member_roles r
            ON r.group_id = m.group_id AND r.user_id = m.user_id
          WHERE m.group_id = ?
          ORDER BY is_owner DESC, role ASC, u.display_name ASC
        `).bind(groupId).all();
        return json({ members: result.results || [] });
      }

      if (method === "POST" && groupMemberMatch) {
        const groupId = groupMemberMatch[1];
        const body = await readJsonRequestLimited(request);
        const userId = String(body.userId || "").trim();
        // Owners and explicitly assigned admins may invite members. Ordinary
        // members cannot expand group access or invite arbitrary accounts.
        const group = await env.DB.prepare(
          "SELECT owner_id FROM chat_groups WHERE id = ?"
        ).bind(groupId).first();
        if (!group) return json({ error: "Group not found" }, 404);
        const actorRole = group.owner_id === currentUser.sub ? "owner" :
          (await env.DB.prepare(
            "SELECT role FROM group_member_roles WHERE group_id = ? AND user_id = ?"
          ).bind(groupId, currentUser.sub).first())?.role || "member";
        if (actorRole !== "owner" && actorRole !== "admin") {
          return json({ error: "Only group owners and admins can add members" }, 403);
        }
        if (!userId || userId.length > 128) return json({ error: "Invalid user id" }, 400);
        const target = await env.DB.prepare("SELECT id FROM users WHERE id = ?").bind(userId).first();
        if (!target) return json({ error: "User not found" }, 404);
        await env.DB.prepare(
          "INSERT OR IGNORE INTO group_members (group_id, user_id) VALUES (?, ?)"
        ).bind(groupId, userId).run();
        return json({ message: "Member added", role: "member" }, 201);
      }

      // Only the owner can promote/demote admins. The owner role is implicit
      // and cannot be assigned or removed through this endpoint.
      const groupRoleMatch = path.match(/^\/api\/groups\/([^/]+)\/members\/([^/]+)\/role$/);
      if (method === "POST" && groupRoleMatch) {
        const groupId = groupRoleMatch[1];
        const targetUserId = groupRoleMatch[2];
        const body = await readJsonRequestLimited(request);
        const role = String(body.role || "").trim().toLowerCase();
        if (role !== "admin" && role !== "member") {
          return json({ error: "Role must be admin or member" }, 400);
        }
        const group = await env.DB.prepare(
          "SELECT owner_id FROM chat_groups WHERE id = ?"
        ).bind(groupId).first();
        if (!group) return json({ error: "Group not found" }, 404);
        if (group.owner_id !== currentUser.sub) {
          return json({ error: "Only the group owner can manage admin roles" }, 403);
        }
        if (targetUserId === group.owner_id) {
          return json({ error: "The group owner role cannot be changed" }, 400);
        }
        const targetMember = await env.DB.prepare(
          "SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?"
        ).bind(groupId, targetUserId).first();
        if (!targetMember) return json({ error: "Group member not found" }, 404);
        if (role === "admin") {
          await env.DB.prepare(`
            INSERT INTO group_member_roles (group_id, user_id, role, updated_at)
            VALUES (?, ?, 'admin', CURRENT_TIMESTAMP)
            ON CONFLICT(group_id, user_id)
            DO UPDATE SET role = 'admin', updated_at = CURRENT_TIMESTAMP
          `).bind(groupId, targetUserId).run();
        } else {
          await env.DB.prepare(
            "DELETE FROM group_member_roles WHERE group_id = ? AND user_id = ?"
          ).bind(groupId, targetUserId).run();
        }
        return json({ message: "Member role updated", userId: targetUserId, role });
      }

      // Only the current owner can transfer ownership to an existing group member.
      const groupOwnershipMatch = path.match(/^\/api\/groups\/([^/]+)\/owner$/);
      if (method === "POST" && groupOwnershipMatch) {
        const groupId = groupOwnershipMatch[1];
        const body = await readJsonRequestLimited(request);
        const targetUserId = String(body.userId || "").trim();
        if (!targetUserId || targetUserId.length > 128 || targetUserId === currentUser.sub) {
          return json({ error: "Choose another valid group member as the new owner" }, 400);
        }
        // A production compatibility VIEW may route this UPDATE through an
        // INSTEAD OF trigger. SQLite changes() reports zero for view-triggered
        // writes even when the underlying groups row was updated, so verify
        // the authoritative owner value instead of relying on meta.changes.
        await env.DB.batch([
          env.DB.prepare(
            `UPDATE chat_groups
             SET owner_id = ?
             WHERE id = ? AND owner_id = ?
               AND EXISTS (
                 SELECT 1 FROM group_members
                 WHERE group_id = ? AND user_id = ?
               )`
          ).bind(targetUserId, groupId, currentUser.sub, groupId, targetUserId),
          env.DB.prepare(
            `DELETE FROM group_member_roles
             WHERE group_id = ? AND user_id IN (?, ?)
               AND EXISTS (
                 SELECT 1 FROM chat_groups
                 WHERE id = ? AND owner_id = ?
               )`
          ).bind(groupId, currentUser.sub, targetUserId, groupId, targetUserId)
        ]);
        const transferredGroup = await env.DB.prepare(
          "SELECT owner_id FROM chat_groups WHERE id = ?"
        ).bind(groupId).first();
        if (transferredGroup?.owner_id !== targetUserId) {
          return json({ error: "Group not found, ownership changed, or target is not a member" }, 409);
        }
        return json({ message: "Group ownership transferred", ownerId: targetUserId });
      }

      // Members may leave themselves; owners can remove any non-owner member,
      // while admins can remove ordinary members but not fellow admins.
      const groupMemberActionMatch = path.match(/^\/api\/groups\/([^/]+)\/members\/([^/]+)$/);
      if (method === "DELETE" && groupMemberActionMatch) {
        const groupId = groupMemberActionMatch[1];
        const targetUserId = groupMemberActionMatch[2];
        const group = await env.DB.prepare(
          "SELECT owner_id FROM chat_groups WHERE id = ?"
        ).bind(groupId).first();
        if (!group) return json({ error: "Group not found" }, 404);
        if (targetUserId === group.owner_id) {
          return json({ error: "The group owner cannot leave or be removed before ownership is transferred" }, 403);
        }
        const target = await env.DB.prepare(
          "SELECT role FROM group_member_roles WHERE group_id = ? AND user_id = ?"
        ).bind(groupId, targetUserId).first();
        const targetExists = await env.DB.prepare(
          "SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?"
        ).bind(groupId, targetUserId).first();
        if (!targetExists) return json({ error: "Group member not found" }, 404);
        const actorRole = group.owner_id === currentUser.sub ? "owner" :
          (await env.DB.prepare(
            "SELECT role FROM group_member_roles WHERE group_id = ? AND user_id = ?"
          ).bind(groupId, currentUser.sub).first())?.role || "member";
        const selfLeave = targetUserId === currentUser.sub;
        if (!selfLeave && actorRole !== "owner" &&
            !(actorRole === "admin" && (target?.role || "member") === "member")) {
          return json({ error: "You do not have permission to remove this member" }, 403);
        }
        await env.DB.batch([
          env.DB.prepare(
            "DELETE FROM group_member_roles WHERE group_id = ? AND user_id = ?"
          ).bind(groupId, targetUserId),
          env.DB.prepare(
            "DELETE FROM group_members WHERE group_id = ? AND user_id = ?"
          ).bind(groupId, targetUserId)
        ]);
        return json({ message: selfLeave ? "You left the group" : "Member removed", userId: targetUserId });
      }

            // Group reactions and personal pins are available only to current group members.
      const groupInteractionMatch = path.match(/^\/api\/groups\/([^/]+)\/messages\/([^/]+)\/(reactions|pin)$/);
      if (groupInteractionMatch && (method === "POST" || method === "DELETE")) {
        const groupId = groupInteractionMatch[1];
        const messageId = groupInteractionMatch[2];
        const action = groupInteractionMatch[3];
        const member = await env.DB.prepare(
          "SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?"
        ).bind(groupId, currentUser.sub).first();
        if (!member) return json({ error: "Group not found" }, 404);
        const target = await env.DB.prepare(
          "SELECT id FROM group_messages WHERE id = ? AND group_id = ?"
        ).bind(messageId, groupId).first();
        if (!target) return json({ error: "Message not found" }, 404);
        if (action === "reactions") {
          const allowed = ["👍", "❤️", "😂", "😮", "😢", "😡", "🎉", "🔥"];
          let emoji = "";
          if (method === "POST") {
            const body = await readJsonRequestLimited(request);
            emoji = String(body.emoji || "");
          } else {
            emoji = url.searchParams.get("emoji") || "";
          }
          if (!allowed.includes(emoji)) return json({ error: "Unsupported reaction" }, 400);
          if (method === "POST") {
            await env.DB.prepare(
              "INSERT OR IGNORE INTO message_reactions (scope_type, scope_id, message_id, user_id, emoji) VALUES ('group', ?, ?, ?, ?)"
            ).bind(groupId, messageId, currentUser.sub, emoji).run();
          } else {
            await env.DB.prepare(
              "DELETE FROM message_reactions WHERE scope_type = 'group' AND scope_id = ? AND message_id = ? AND user_id = ? AND emoji = ?"
            ).bind(groupId, messageId, currentUser.sub, emoji).run();
          }
          return json({ message: "Reaction updated", messageId, emoji, active: method === "POST" });
        }
        if (method === "POST") {
          await env.DB.prepare(
            "INSERT OR IGNORE INTO pinned_messages (scope_type, scope_id, message_id, pinned_by) VALUES ('group', ?, ?, ?)"
          ).bind(groupId, messageId, currentUser.sub).run();
        } else {
          await env.DB.prepare(
            "DELETE FROM pinned_messages WHERE scope_type = 'group' AND scope_id = ? AND message_id = ? AND pinned_by = ?"
          ).bind(groupId, messageId, currentUser.sub).run();
        }
        return json({ message: method === "POST" ? "Message pinned" : "Pin removed", messageId, pinned: method === "POST" });
      }

      // Group members may delete only messages they authored.
      const groupMessageActionMatch = path.match(/^\/api\/groups\/([^/]+)\/messages\/([^/]+)$/);
      if ((method === "DELETE" || method === "PATCH") && groupMessageActionMatch) {
        const groupId = groupMessageActionMatch[1];
        const messageId = groupMessageActionMatch[2];
        const member = await env.DB.prepare(
          "SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?"
        ).bind(groupId, currentUser.sub).first();
        if (!member) return json({ error: "Group not found" }, 404);
        if (method === "DELETE" && url.searchParams.get("scope") === "me") {
          await env.DB.prepare(`
            CREATE TABLE IF NOT EXISTS group_hidden_messages (
              group_id TEXT NOT NULL,
              message_id TEXT NOT NULL,
              user_id TEXT NOT NULL,
              hidden_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
              PRIMARY KEY (group_id, message_id, user_id)
            )
          `).run();
          const target = await env.DB.prepare(
            "SELECT id FROM group_messages WHERE id = ? AND group_id = ?"
          ).bind(messageId, groupId).first();
          if (!target) return json({ error: "Message not found" }, 404);
          await env.DB.prepare(
            "INSERT OR IGNORE INTO group_hidden_messages (group_id, message_id, user_id) VALUES (?, ?, ?)"
          ).bind(groupId, messageId, currentUser.sub).run();
          return json({ message: "Message hidden for this account", id: messageId, scope: "me" });
        }
        const owned = await env.DB.prepare(
          "SELECT id, body FROM group_messages WHERE id = ? AND group_id = ? AND sender_id = ?"
        ).bind(messageId, groupId, currentUser.sub).first();
        if (!owned) return json({ error: "Message not found or cannot be changed" }, 404);
        if (method === "PATCH") {
          const body = await readJsonRequestLimited(request);
          const message = String(body.body || "").trim();
          if (!message || message.length > 5000) return json({ error: "Invalid message" }, 400);
          const attachment = parseMessageAttachment(owned.body);
          if (attachment) {
            const expiresAt = new Date().toISOString();
            await env.DB.prepare("CREATE TABLE IF NOT EXISTS media_expirations (object_key TEXT PRIMARY KEY, expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
            await env.DB.prepare("CREATE TABLE IF NOT EXISTS media_access (object_key TEXT PRIMARY KEY, owner_id TEXT NOT NULL, recipient_id TEXT, group_id TEXT, file_name TEXT NOT NULL, content_type TEXT NOT NULL, expires_at TEXT NOT NULL)").run();
            await env.DB.batch([
              env.DB.prepare("INSERT INTO media_expirations (object_key, expires_at) VALUES (?, ?) ON CONFLICT(object_key) DO UPDATE SET expires_at = excluded.expires_at").bind(attachment.attachmentId, expiresAt),
              env.DB.prepare(
                `INSERT INTO media_access (object_key, owner_id, recipient_id, group_id, file_name, content_type, expires_at)
                 VALUES (?, ?, NULL, ?, ?, ?, ?)
                 ON CONFLICT(object_key) DO UPDATE SET owner_id = excluded.owner_id,
                   recipient_id = NULL, group_id = excluded.group_id, file_name = excluded.file_name,
                   content_type = excluded.content_type, expires_at = excluded.expires_at`
              ).bind(attachment.attachmentId, currentUser.sub, groupId, attachment.fileName, attachment.contentType, expiresAt),
              env.DB.prepare("UPDATE group_messages SET body = ?, edited_at = CURRENT_TIMESTAMP WHERE id = ? AND group_id = ? AND sender_id = ?").bind(message, messageId, groupId, currentUser.sub)
            ]);
          } else {
            await env.DB.prepare(
              "UPDATE group_messages SET body = ?, edited_at = CURRENT_TIMESTAMP WHERE id = ? AND group_id = ? AND sender_id = ?"
            ).bind(message, messageId, groupId, currentUser.sub).run();
          }
          return json({ message: "Message updated", id: messageId, body: message, editedAt: true });
        }
        // Remove per-message interaction metadata in the same D1 batch as the
        // owned message deletion; these tables intentionally have no message FK.
        const attachment = parseMessageAttachment(owned.body);
        const deletionStatements = [];
        if (attachment) {
          const expiresAt = new Date().toISOString();
          await env.DB.prepare("CREATE TABLE IF NOT EXISTS media_expirations (object_key TEXT PRIMARY KEY, expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
          await env.DB.prepare("CREATE TABLE IF NOT EXISTS media_access (object_key TEXT PRIMARY KEY, owner_id TEXT NOT NULL, recipient_id TEXT, group_id TEXT, file_name TEXT NOT NULL, content_type TEXT NOT NULL, expires_at TEXT NOT NULL)").run();
          deletionStatements.push(
            env.DB.prepare("INSERT INTO media_expirations (object_key, expires_at) VALUES (?, ?) ON CONFLICT(object_key) DO UPDATE SET expires_at = excluded.expires_at").bind(attachment.attachmentId, expiresAt),
            env.DB.prepare(
              `INSERT INTO media_access (object_key, owner_id, recipient_id, group_id, file_name, content_type, expires_at)
               VALUES (?, ?, NULL, ?, ?, ?, ?)
               ON CONFLICT(object_key) DO UPDATE SET owner_id = excluded.owner_id,
                 recipient_id = NULL, group_id = excluded.group_id, file_name = excluded.file_name,
                 content_type = excluded.content_type, expires_at = excluded.expires_at`
            ).bind(attachment.attachmentId, currentUser.sub, groupId, attachment.fileName, attachment.contentType, expiresAt)
          );
        }
        deletionStatements.push(
          env.DB.prepare("DELETE FROM message_reactions WHERE scope_type = 'group' AND scope_id = ? AND message_id = ?").bind(groupId, messageId),
          env.DB.prepare("DELETE FROM pinned_messages WHERE scope_type = 'group' AND scope_id = ? AND message_id = ?").bind(groupId, messageId),
          env.DB.prepare("DELETE FROM group_messages WHERE id = ? AND group_id = ? AND sender_id = ?").bind(messageId, groupId, currentUser.sub)
        );
        const deletion = await env.DB.batch(deletionStatements);
        if (Number(deletion?.[deletion.length - 1]?.meta?.changes || 0) !== 1) {
          return json({ error: "Message not found or cannot be changed" }, 404);
        }
        return json({ message: "Message deleted", id: messageId });
      }

const groupMessageSearchMatch = path.match(/^\/api\/groups\/([^/]+)\/messages\/search$/);
      if (method === "GET" && groupMessageSearchMatch) {
        const groupId = groupMessageSearchMatch[1];
        const query = (url.searchParams.get("q") || "").trim();
        if (query.length < 2 || query.length > 100) {
          return json({ error: "Search query must be between 2 and 100 characters" }, 400);
        }
        const before = url.searchParams.get("before");
        const beforeId = url.searchParams.get("beforeId");
        if ((before && (!beforeId || before.length > 64 || beforeId.length > 128)) ||
            (!before && beforeId)) return json({ error: "Invalid search cursor" }, 400);
        const member = await env.DB.prepare(
          "SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?"
        ).bind(groupId, currentUser.sub).first();
        if (!member) return json({ error: "Group not found" }, 404);
        if (!(await consumeLoginAttempt(env, "message-search-group", currentUser.sub + ":" + groupId, 40))) {
          return new Response(JSON.stringify({ error: "Too many message searches. Please try again in 15 minutes." }), {
            status: 429, headers: { ...corsHeaders, "Retry-After": "900" }
          });
        }
        const requestedLimit = Number(url.searchParams.get("limit") || 30);
        const limit = Number.isInteger(requestedLimit) ? Math.min(50, Math.max(1, requestedLimit)) : 30;
        const cursorClause = before ? "AND (gm.created_at < ? OR (gm.created_at = ? AND gm.id < ?))" : "";
        await ensureProfilePhotos(env);
        const statement = env.DB.prepare(`
          SELECT gm.id, gm.group_id, gm.sender_id, gm.body, gm.created_at,
                 gm.reply_to_id, gm.reply_to_body, gm.reply_to_sender_id, gm.edited_at,
                 u.username, u.display_name, p.updated_at AS photo_updated_at
          FROM group_messages gm
          JOIN users u ON u.id = gm.sender_id
          LEFT JOIN profile_photos p ON p.user_id = gm.sender_id
          WHERE gm.group_id = ? AND instr(lower(gm.body), lower(?)) > 0 ${cursorClause}
          ORDER BY gm.created_at DESC, gm.id DESC
          LIMIT ?
        `);
        const result = before
          ? await statement.bind(groupId, query, before, before, beforeId, limit + 1).all()
          : await statement.bind(groupId, query, limit + 1).all();
        const rows = result.results || [];
        const hasMore = rows.length > limit;
        const messages = hasMore ? rows.slice(0, limit) : rows;
        const oldest = messages[messages.length - 1];
        return json({
          messages, query, hasMore,
          nextCursor: hasMore && oldest ? { before: oldest.created_at, beforeId: oldest.id } : null
        });
      }


      // On-demand group summary. Membership is checked before reading any message.
      const groupSummaryMatch = path.match(/^\/api\/groups\/([^/]+)\/summary$/);
      if (method === "POST" && groupSummaryMatch) {
        const groupId = groupSummaryMatch[1];
        const member = await env.DB.prepare(
          "SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?"
        ).bind(groupId, currentUser.sub).first();
        if (!member) return json({ error: "Group not found" }, 404);
        if (!(await consumeLoginAttempt(env, "conversation-summary", currentUser.sub, 5))) {
          return json({ error: "تم بلوغ حد الملخصات؛ حاول بعد 15 دقيقة." }, 429);
        }
        const result = await env.DB.prepare(`
          SELECT gm.sender_id, u.display_name, gm.body, gm.created_at
          FROM group_messages gm
          JOIN users u ON u.id = gm.sender_id
          WHERE gm.group_id = ?
          ORDER BY gm.created_at DESC, gm.id DESC
          LIMIT 60
        `).bind(groupId).all();
        return createConversationSummary(env, result.results || [], "محادثة جماعية");
      }

      const groupMessagesMatch = path.match(/^\/api\/groups\/([^/]+)\/messages$/);
      if (groupMessagesMatch) {
        const groupId = groupMessagesMatch[1];
        const member = await env.DB.prepare(
          "SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?"
        ).bind(groupId, currentUser.sub).first();
        if (!member) return json({ error: "Group not found" }, 404);
        if (method === "GET") {
          await env.DB.prepare(`
            CREATE TABLE IF NOT EXISTS group_hidden_messages (
              group_id TEXT NOT NULL,
              message_id TEXT NOT NULL,
              user_id TEXT NOT NULL,
              hidden_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
              PRIMARY KEY (group_id, message_id, user_id)
            )
          `).run();
          await env.DB.prepare(`
            CREATE TABLE IF NOT EXISTS group_message_reads (
              message_id TEXT NOT NULL,
              user_id TEXT NOT NULL,
              read_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
              PRIMARY KEY (message_id, user_id),
              FOREIGN KEY (message_id) REFERENCES group_messages(id) ON DELETE CASCADE,
              FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )
          `).run();
          const requestedLimit = Number(url.searchParams.get("limit") || 100);
          const limit = Number.isInteger(requestedLimit)
            ? Math.min(100, Math.max(1, requestedLimit)) : 100;
          const before = url.searchParams.get("before");
          const beforeId = url.searchParams.get("beforeId");
          if ((before && (!beforeId || before.length > 64 || beforeId.length > 128)) ||
              (!before && beforeId)) {
            return json({ error: "Invalid message cursor" }, 400);
          }
          const cursorClause = before ? "AND (gm.created_at < ? OR (gm.created_at = ? AND gm.id < ?))" : "";
          await ensureProfilePhotos(env);
          const statement = env.DB.prepare(`
            SELECT * FROM (
              SELECT gm.id, gm.group_id, gm.sender_id, gm.body, gm.created_at,
                     gm.reply_to_id, gm.reply_to_body, gm.reply_to_sender_id, gm.edited_at,
                     u.username, u.display_name, p.updated_at AS photo_updated_at
              FROM group_messages gm
              JOIN users u ON u.id = gm.sender_id
              LEFT JOIN profile_photos p ON p.user_id = u.id
              WHERE gm.group_id = ?
                AND NOT EXISTS (
                  SELECT 1 FROM group_hidden_messages ghm
                  WHERE ghm.group_id = gm.group_id
                    AND ghm.message_id = gm.id
                    AND ghm.user_id = ?
                ) ${cursorClause}
              ORDER BY gm.created_at DESC, gm.id DESC
              LIMIT ?
            )
            ORDER BY created_at ASC, id ASC
          `);
          const result = before
            ? await statement.bind(groupId, currentUser.sub, before, before, beforeId, limit + 1).all()
            : await statement.bind(groupId, currentUser.sub, limit + 1).all();
          const rows = result.results || [];
          const hasMore = rows.length > limit;
          const messages = hasMore ? rows.slice(1) : rows;
          if (messages.length) {
            const ids = messages.map(item => item.id);
            const placeholders = ids.map(() => "?").join(",");
            await env.DB.prepare(`
              INSERT OR IGNORE INTO group_message_reads (message_id, user_id)
              SELECT id, ? FROM group_messages
              WHERE group_id = ? AND sender_id != ? AND id IN (${placeholders})
            `).bind(currentUser.sub, groupId, currentUser.sub, ...ids).run();
            const [reactionRows, pinRows, readRows] = await Promise.all([
              env.DB.prepare(`SELECT mr.message_id, mr.emoji, mr.user_id, u.display_name
                FROM message_reactions mr JOIN users u ON u.id = mr.user_id
                WHERE mr.scope_type = 'group' AND scope_id = ? AND message_id IN (${placeholders})`)
                .bind(groupId, ...ids).all(),
              env.DB.prepare(`SELECT message_id FROM pinned_messages
                WHERE scope_type = 'group' AND scope_id = ? AND pinned_by = ? AND message_id IN (${placeholders})`)
                .bind(groupId, currentUser.sub, ...ids).all(),
              env.DB.prepare(`SELECT message_id, COUNT(*) AS seen_count FROM group_message_reads
                WHERE message_id IN (${placeholders}) GROUP BY message_id`)
                .bind(...ids).all()
            ]);
            const reactionMap = new Map();
            for (const reaction of reactionRows.results || []) {
              if (!reactionMap.has(reaction.message_id)) reactionMap.set(reaction.message_id, []);
              reactionMap.get(reaction.message_id).push({ emoji: reaction.emoji, user_id: reaction.user_id, display_name: reaction.display_name });
            }
            const pinnedIds = new Set((pinRows.results || []).map(item => item.message_id));
            const seenCounts = new Map((readRows.results || []).map(item => [item.message_id, Number(item.seen_count || 0)]));
            for (const item of messages) {
              item.reactions = reactionMap.get(item.id) || [];
              item.is_pinned = pinnedIds.has(item.id);
              item.seen_count = seenCounts.get(item.id) || 0;
            }
          }
          const oldest = messages[0];
          return json({
            messages,
            hasMore,
            nextCursor: hasMore && oldest
              ? { before: oldest.created_at, beforeId: oldest.id } : null
          });
        }
        if (method === "POST") {
          const body = await readJsonRequestLimited(request);
          const message = String(body.body || "").trim();
          if (!message || message.length > 5000) return json({ error: "Invalid message" }, 400);
          const replyToId = body.replyToId == null ? "" : String(body.replyToId).trim();
          let reply = { id: null, body: null, sender_id: null };
          if (replyToId) {
            if (replyToId.length > 128) return json({ error: "Invalid reply target" }, 400);
            const target = await env.DB.prepare(
              "SELECT id, body, sender_id FROM group_messages WHERE id = ? AND group_id = ?"
            ).bind(replyToId, groupId).first();
            if (!target) return json({ error: "Reply target not found in this group" }, 404);
            reply = { id: target.id, body: String(target.body || "").slice(0, 500), sender_id: target.sender_id };
          }
          const id = crypto.randomUUID();
          await env.DB.prepare(
            `INSERT INTO group_messages
             (id, group_id, sender_id, body, reply_to_id, reply_to_body, reply_to_sender_id)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          ).bind(id, groupId, currentUser.sub, message, reply.id, reply.body, reply.sender_id).run();
          const pushTask = (async () => {
            try {
              const [group, recipients, sender] = await Promise.all([
                env.DB.prepare("SELECT name FROM chat_groups WHERE id = ?").bind(groupId).first(),
                env.DB.prepare("SELECT user_id FROM group_members WHERE group_id = ? AND user_id != ?")
                  .bind(groupId, currentUser.sub).all(),
                env.DB.prepare("SELECT display_name FROM users WHERE id = ?").bind(currentUser.sub).first()
              ]);
              await Promise.all((recipients.results || []).map(item =>
                sendSirajPush(
                  env, item.user_id, currentUser.sub,
                  sender?.display_name || "مستخدم برق", message,
                  { category: "groups", groupId, groupName: group?.name || "مجموعة برق" }
                )
              ));
            } catch (notificationError) {
              console.error("Group message notification dispatch failed:", notificationError);
            }
          })();
          if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(pushTask);
          else await pushTask;
          return json({ message: "Message sent", id }, 201);
        }
      }

      // Send message
      if (method === "POST" && path === "/api/messages") {
        const body = await readJsonRequestLimited(request);

        const receiverId = String(body.receiverId || "").trim();
        const message = String(body.body || "").trim();

        if (!receiverId || !message) {
          return json({
            error: "Receiver and message are required"
          }, 400);
        }

        if (message.length > 5000) {
          return json({ error: "Message is too long" }, 400);
        }

        if (receiverId === currentUser.sub) {
          return json({ error: "Cannot message yourself" }, 400);
        }

        const friendship = await env.DB.prepare(
          `SELECT 1 FROM friendships
           WHERE user_id = ? AND friend_id = ?`
        ).bind(currentUser.sub, receiverId).first();

        if (!friendship) {
          return json({
            error: "You can only message friends"
          }, 403);
        }
        if (await isBlockedPair(currentUser.sub, receiverId)) return json({ error: "Private communication is unavailable" }, 403);

        // The Android offline outbox retries with the same 128-bit client ID.
        // Persist that ID as the message primary key so a lost HTTP response
        // cannot create duplicate messages when the outbox retries.
        const clientMessageId = body.clientMessageId == null
          ? "" : String(body.clientMessageId).trim().toLowerCase();
        if (clientMessageId && !/^[a-f0-9]{32}$/.test(clientMessageId)) {
          return json({ error: "Invalid client message ID" }, 400);
        }
        const id = clientMessageId || crypto.randomUUID();

        const replyToId = body.replyToId == null ? "" : String(body.replyToId).trim();
        let reply = { id: null, body: null, sender_id: null };
        if (replyToId) {
          if (replyToId.length > 128) return json({ error: "Invalid reply target" }, 400);
          const target = await env.DB.prepare(
            `SELECT id, body, sender_id FROM messages
             WHERE id = ? AND (
               (sender_id = ? AND receiver_id = ?) OR
               (sender_id = ? AND receiver_id = ?)
             )
               AND NOT EXISTS (
                 SELECT 1 FROM hidden_private_messages hm
                 WHERE hm.user_id = ? AND hm.message_id = messages.id
               )`
          ).bind(replyToId, currentUser.sub, receiverId, receiverId, currentUser.sub, currentUser.sub).first();
          if (!target) return json({ error: "Reply target not found in this conversation" }, 404);
          reply = { id: target.id, body: String(target.body || "").slice(0, 500), sender_id: target.sender_id };
        }

        const inserted = await env.DB.prepare(
          `INSERT INTO messages
           (id, sender_id, receiver_id, body, reply_to_id, reply_to_body, reply_to_sender_id)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO NOTHING`
        ).bind(id, currentUser.sub, receiverId, message, reply.id, reply.body, reply.sender_id).run();

        if (Number(inserted?.meta?.changes || 0) === 0) {
          const existing = await env.DB.prepare(
            "SELECT sender_id, receiver_id, body, reply_to_id FROM messages WHERE id = ?"
          ).bind(id).first();
          if (!existing || existing.sender_id !== currentUser.sub ||
              existing.receiver_id !== receiverId || existing.body !== message ||
              (existing.reply_to_id || "") !== (reply.id || "")) {
            return json({ error: "Client message ID conflict" }, 409);
          }
          // An idempotent retry is not a new message. In particular, it must
          // not restore a conversation that the user hid after the original
          // request was accepted but before its response reached the device.
          return json({ message: "Message already accepted", id, duplicate: true });
        }

        // A new message restores the chat row for both participants without
        // restoring any messages they previously cleared or deleted locally.
        await env.DB.batch([
          env.DB.prepare(`
            INSERT INTO private_conversation_state (user_id, peer_id, hidden_at, updated_at)
            VALUES (?, ?, NULL, CURRENT_TIMESTAMP)
            ON CONFLICT(user_id, peer_id) DO UPDATE SET hidden_at = NULL, updated_at = CURRENT_TIMESTAMP
          `).bind(currentUser.sub, receiverId),
          env.DB.prepare(`
            INSERT INTO private_conversation_state (user_id, peer_id, hidden_at, updated_at)
            VALUES (?, ?, NULL, CURRENT_TIMESTAMP)
            ON CONFLICT(user_id, peer_id) DO UPDATE SET hidden_at = NULL, updated_at = CURRENT_TIMESTAMP
          `).bind(receiverId, currentUser.sub)
        ]);

        // Persisted messages are acknowledged immediately. Push delivery runs
        // after the response so FCM latency never delays the sender's chat UI.
        const pushTask = (async () => {
          try {
            const sender = await env.DB.prepare(
              "SELECT display_name FROM users WHERE id = ?"
            ).bind(currentUser.sub).first();
            await sendSirajPush(
              env, receiverId, currentUser.sub,
              sender?.display_name || currentUser.username, message
            );
          } catch (notificationError) {
            console.error("Private message notification dispatch failed:", notificationError);
          }
        })();
        if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(pushTask);
        else await pushTask;

        return json({
          message: "Message sent",
          id
        }, 201);
      }


      // On-demand private conversation summary. Only the two current contacts may request it.
      const privateSummaryMatch = path.match(/^\/api\/messages\/([^/]+)\/summary$/);
      if (method === "POST" && privateSummaryMatch) {
        let friendId;
        try { friendId = decodeURIComponent(privateSummaryMatch[1]); } catch (_) {
          return json({ error: "Invalid conversation identifier" }, 400);
        }
        if (!friendId || friendId.length > 128 || friendId === currentUser.sub) {
          return json({ error: "Invalid conversation identifier" }, 400);
        }
        const friendship = await env.DB.prepare(
          "SELECT 1 FROM friendships WHERE user_id = ? AND friend_id = ?"
        ).bind(currentUser.sub, friendId).first();
        if (!friendship || await isBlockedPair(currentUser.sub, friendId)) return json({ error: "Conversation access denied" }, 403);
        if (!(await consumeLoginAttempt(env, "conversation-summary", currentUser.sub, 5))) {
          return json({ error: "تم بلوغ حد الملخصات؛ حاول بعد 15 دقيقة." }, 429);
        }
        const result = await env.DB.prepare(`
          SELECT m.sender_id, u.display_name, m.body, m.created_at
          FROM messages m
          JOIN users u ON u.id = m.sender_id
          WHERE ((m.sender_id = ? AND m.receiver_id = ?)
             OR (m.sender_id = ? AND m.receiver_id = ?))
            AND NOT EXISTS (
              SELECT 1 FROM hidden_private_messages hm
              WHERE hm.user_id = ? AND hm.message_id = m.id
            )
          ORDER BY m.created_at DESC, m.id DESC
          LIMIT 60
        `).bind(currentUser.sub, friendId, friendId, currentUser.sub, currentUser.sub).all();
        return createConversationSummary(env, result.results || [], "محادثة فردية");
      }

      // Private reactions and pins are scoped to the two participants only.
      const privateInteractionMatch = path.match(/^\/api\/messages\/([^/]+)\/(reactions|pin)$/);
      if (privateInteractionMatch && (method === "POST" || method === "DELETE")) {
        const messageId = privateInteractionMatch[1];
        const action = privateInteractionMatch[2];
        const target = await env.DB.prepare(
          `SELECT sender_id, receiver_id FROM messages
           WHERE id = ? AND (sender_id = ? OR receiver_id = ?)
             AND NOT EXISTS (
               SELECT 1 FROM hidden_private_messages hm
               WHERE hm.user_id = ? AND hm.message_id = messages.id
             )`
        ).bind(messageId, currentUser.sub, currentUser.sub, currentUser.sub).first();
        if (!target) return json({ error: "Message not found" }, 404);
        const peerId = target.sender_id === currentUser.sub ? target.receiver_id : target.sender_id;
        const friendship = await env.DB.prepare(
          "SELECT 1 FROM friendships WHERE user_id = ? AND friend_id = ?"
        ).bind(currentUser.sub, peerId).first();
        if (!friendship) return json({ error: "Conversation access denied" }, 403);
        if (await isBlockedPair(currentUser.sub, peerId)) {
          return json({ error: "Private communication is unavailable" }, 403);
        }
        const scopeId = [target.sender_id, target.receiver_id].sort().join(":");
        if (action === "reactions") {
          const allowed = ["👍", "❤️", "😂", "😮", "😢", "😡", "🎉", "🔥"];
          const body = method === "POST" ? await readJsonRequestLimited(request) : null;
          const emoji = method === "POST" ? String(body.emoji || "") : (url.searchParams.get("emoji") || "");
          if (!allowed.includes(emoji)) return json({ error: "Unsupported reaction" }, 400);
          if (method === "POST") {
            await env.DB.prepare(
              "INSERT OR IGNORE INTO message_reactions (scope_type, scope_id, message_id, user_id, emoji) VALUES ('private', ?, ?, ?, ?)"
            ).bind(scopeId, messageId, currentUser.sub, emoji).run();
          } else {
            await env.DB.prepare(
              "DELETE FROM message_reactions WHERE scope_type = 'private' AND scope_id = ? AND message_id = ? AND user_id = ? AND emoji = ?"
            ).bind(scopeId, messageId, currentUser.sub, emoji).run();
          }
          return json({ message: "Reaction updated", messageId, emoji, active: method === "POST" });
        }
        if (method === "POST") {
          await env.DB.prepare(
            "INSERT OR IGNORE INTO pinned_messages (scope_type, scope_id, message_id, pinned_by) VALUES ('private', ?, ?, ?)"
          ).bind(scopeId, messageId, currentUser.sub).run();
        } else {
          await env.DB.prepare(
            "DELETE FROM pinned_messages WHERE scope_type = 'private' AND scope_id = ? AND message_id = ? AND pinned_by = ?"
          ).bind(scopeId, messageId, currentUser.sub).run();
        }
        return json({ message: method === "POST" ? "Message pinned" : "Pin removed", messageId, pinned: method === "POST" });
      }

      // Clear or delete a private conversation only for the authenticated account.
      // Individual message rows stay intact for the other participant.
      const privateConversationActionMatch = path.match(/^\/api\/conversations\/([^/]+)(\/clear)?$/);
      if (privateConversationActionMatch && (
        (method === "DELETE" && !privateConversationActionMatch[2]) ||
        (method === "POST" && privateConversationActionMatch[2] === "/clear")
      )) {
        let friendId;
        try { friendId = decodeURIComponent(privateConversationActionMatch[1]); } catch (_) {
          return json({ error: "Invalid conversation identifier" }, 400);
        }
        if (!friendId || friendId === currentUser.sub || friendId.length > 128) {
          return json({ error: "Invalid conversation identifier" }, 400);
        }
        const friendship = await env.DB.prepare(
          "SELECT 1 FROM friendships WHERE user_id = ? AND friend_id = ?"
        ).bind(currentUser.sub, friendId).first();
        if (!friendship) return json({ error: "Conversation not found" }, 404);
        const statements = [
          env.DB.prepare(`
            INSERT INTO hidden_private_messages (user_id, message_id, hide_reason)
            SELECT ?, id, 'clear' FROM messages
            WHERE (sender_id = ? AND receiver_id = ?)
               OR (sender_id = ? AND receiver_id = ?)
            ON CONFLICT(user_id, message_id) DO UPDATE SET hide_reason = 'clear'
          `).bind(currentUser.sub, currentUser.sub, friendId, friendId, currentUser.sub),
          env.DB.prepare(`
            INSERT INTO private_conversation_state (user_id, peer_id, hidden_at, updated_at)
            VALUES (?, ?, ${privateConversationActionMatch[2] ? "NULL" : "CURRENT_TIMESTAMP"}, CURRENT_TIMESTAMP)
            ON CONFLICT(user_id, peer_id) DO UPDATE SET
              hidden_at = excluded.hidden_at,
              updated_at = CURRENT_TIMESTAMP
          `).bind(currentUser.sub, friendId)
        ];
        await env.DB.batch(statements);
        return json({
          message: privateConversationActionMatch[2] ? "Conversation history cleared" : "Conversation deleted",
          peerId: friendId,
          hidden: !privateConversationActionMatch[2]
        });
      }

      // A sender may delete only their own private message.
      const privateMessageActionMatch = path.match(/^\/api\/messages\/([^/]+)$/);
      if ((method === "DELETE" || method === "PATCH") && privateMessageActionMatch) {
        const messageId = privateMessageActionMatch[1];
        // Per-user deletion hides this message only for the authenticated participant.
        if (method === "DELETE" && url.searchParams.get("scope") === "me") {
          const participantMessage = await env.DB.prepare(
            "SELECT id FROM messages WHERE id = ? AND (sender_id = ? OR receiver_id = ?)"
          ).bind(messageId, currentUser.sub, currentUser.sub).first();
          if (!participantMessage) return json({ error: "Message not found" }, 404);
          await env.DB.prepare(
            "INSERT INTO hidden_private_messages (user_id, message_id, hide_reason) VALUES (?, ?, 'message') ON CONFLICT(user_id, message_id) DO NOTHING"
          ).bind(currentUser.sub, messageId).run();
          return json({ message: "Message hidden for this account", id: messageId, scope: "me" });
        }
        const owned = await env.DB.prepare(
          `SELECT id, sender_id, receiver_id, body FROM messages
           WHERE id = ? AND sender_id = ?`
        ).bind(messageId, currentUser.sub).first();
        if (!owned) return json({ error: "Message not found or cannot be changed" }, 404);
        // Clearing a conversation hides its historical messages from this account:
        // stale edit/delete actions must not mutate those cleared records. A single
        // "hide for me" remains distinct and does not revoke sender-side deletion.
        const clearedMessage = await env.DB.prepare(
          "SELECT 1 FROM hidden_private_messages WHERE user_id = ? AND message_id = ? AND hide_reason = 'clear'"
        ).bind(currentUser.sub, messageId).first();
        if (clearedMessage) return json({ error: "Message not found or cannot be changed" }, 404);
        if (method === "PATCH") {
          const body = await readJsonRequestLimited(request);
          const message = String(body.body || "").trim();
          if (!message || message.length > 5000) return json({ error: "Invalid message" }, 400);
          const attachment = parseMessageAttachment(owned.body);
          if (attachment) {
            const expiresAt = new Date().toISOString();
            await env.DB.prepare("CREATE TABLE IF NOT EXISTS media_expirations (object_key TEXT PRIMARY KEY, expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
            await env.DB.prepare("CREATE TABLE IF NOT EXISTS media_access (object_key TEXT PRIMARY KEY, owner_id TEXT NOT NULL, recipient_id TEXT, group_id TEXT, file_name TEXT NOT NULL, content_type TEXT NOT NULL, expires_at TEXT NOT NULL)").run();
            await env.DB.batch([
              env.DB.prepare("INSERT INTO media_expirations (object_key, expires_at) VALUES (?, ?) ON CONFLICT(object_key) DO UPDATE SET expires_at = excluded.expires_at").bind(attachment.attachmentId, expiresAt),
              env.DB.prepare(
                `INSERT INTO media_access (object_key, owner_id, recipient_id, group_id, file_name, content_type, expires_at)
                 VALUES (?, ?, ?, NULL, ?, ?, ?)
                 ON CONFLICT(object_key) DO UPDATE SET owner_id = excluded.owner_id,
                   recipient_id = excluded.recipient_id, group_id = NULL, file_name = excluded.file_name,
                   content_type = excluded.content_type, expires_at = excluded.expires_at`
              ).bind(attachment.attachmentId, currentUser.sub, owned.receiver_id, attachment.fileName, attachment.contentType, expiresAt),
              env.DB.prepare("UPDATE messages SET body = ?, edited_at = CURRENT_TIMESTAMP WHERE id = ? AND sender_id = ?").bind(message, messageId, currentUser.sub)
            ]);
          } else {
            await env.DB.prepare(
              "UPDATE messages SET body = ?, edited_at = CURRENT_TIMESTAMP WHERE id = ? AND sender_id = ?"
            ).bind(message, messageId, currentUser.sub).run();
          }
          return json({ message: "Message updated", id: messageId, body: message, editedAt: true });
        }
        const scopeId = [owned.sender_id, owned.receiver_id].sort().join(":");
        // Keep deleted content from leaving orphan reactions or personal pins.
        const attachment = parseMessageAttachment(owned.body);
        const deletionStatements = [];
        if (attachment) {
          const expiresAt = new Date().toISOString();
          await env.DB.prepare("CREATE TABLE IF NOT EXISTS media_expirations (object_key TEXT PRIMARY KEY, expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
          await env.DB.prepare("CREATE TABLE IF NOT EXISTS media_access (object_key TEXT PRIMARY KEY, owner_id TEXT NOT NULL, recipient_id TEXT, group_id TEXT, file_name TEXT NOT NULL, content_type TEXT NOT NULL, expires_at TEXT NOT NULL)").run();
          deletionStatements.push(
            env.DB.prepare("INSERT INTO media_expirations (object_key, expires_at) VALUES (?, ?) ON CONFLICT(object_key) DO UPDATE SET expires_at = excluded.expires_at").bind(attachment.attachmentId, expiresAt),
            env.DB.prepare(
              `INSERT INTO media_access (object_key, owner_id, recipient_id, group_id, file_name, content_type, expires_at)
               VALUES (?, ?, ?, NULL, ?, ?, ?)
               ON CONFLICT(object_key) DO UPDATE SET owner_id = excluded.owner_id,
                 recipient_id = excluded.recipient_id, group_id = NULL, file_name = excluded.file_name,
                 content_type = excluded.content_type, expires_at = excluded.expires_at`
            ).bind(attachment.attachmentId, currentUser.sub, owned.receiver_id, attachment.fileName, attachment.contentType, expiresAt)
          );
        }
        deletionStatements.push(
          env.DB.prepare("DELETE FROM message_reactions WHERE scope_type = 'private' AND scope_id = ? AND message_id = ?").bind(scopeId, messageId),
          env.DB.prepare("DELETE FROM pinned_messages WHERE scope_type = 'private' AND scope_id = ? AND message_id = ?").bind(scopeId, messageId)
        );
        if (deletionStatements.length) await env.DB.batch(deletionStatements);
        // Execute the ownership-scoped message deletion as its own D1 statement.
        // This avoids relying on the final result metadata of a multi-statement batch.
        const deletedMessage = await env.DB.prepare(
          "DELETE FROM messages WHERE id = ? AND sender_id = ? RETURNING id"
        ).bind(messageId, currentUser.sub).first();
        if (!deletedMessage) {
          return json({ error: "Message not found or cannot be changed" }, 404);
        }
        return json({ message: "Message deleted", id: messageId });
      }

      // Search only within the authenticated private conversation.
      if (method === "GET" && path === "/api/messages/search") {
        const friendId = (url.searchParams.get("with") || "").trim();
        const query = (url.searchParams.get("q") || "").trim();
        if (!friendId) return json({ error: "Friend ID is required" }, 400);
        if (query.length < 2 || query.length > 100) {
          return json({ error: "Search query must be between 2 and 100 characters" }, 400);
        }
        const before = url.searchParams.get("before");
        const beforeId = url.searchParams.get("beforeId");
        if ((before && (!beforeId || before.length > 64 || beforeId.length > 128)) ||
            (!before && beforeId)) return json({ error: "Invalid search cursor" }, 400);
        const friendship = await env.DB.prepare(
          "SELECT 1 FROM friendships WHERE user_id = ? AND friend_id = ?"
        ).bind(currentUser.sub, friendId).first();
        if (!friendship) return json({ error: "You can only search chats with friends" }, 403);
        if (!(await consumeLoginAttempt(env, "message-search-private", currentUser.sub + ":" + friendId, 40))) {
          return new Response(JSON.stringify({ error: "Too many message searches. Please try again in 15 minutes." }), {
            status: 429, headers: { ...corsHeaders, "Retry-After": "900" }
          });
        }
        const requestedLimit = Number(url.searchParams.get("limit") || 30);
        const limit = Number.isInteger(requestedLimit) ? Math.min(50, Math.max(1, requestedLimit)) : 30;
        const cursorClause = before ? "AND (m.created_at < ? OR (m.created_at = ? AND m.id < ?))" : "";
        const statement = env.DB.prepare(`
          SELECT m.id, m.sender_id, m.receiver_id, m.body, m.created_at, m.read_at,
                 m.reply_to_id, m.reply_to_body, m.reply_to_sender_id, m.edited_at,
                 u.display_name, u.username
          FROM messages m
          JOIN users u ON u.id = m.sender_id
          WHERE ((m.sender_id = ? AND m.receiver_id = ?)
              OR (m.sender_id = ? AND m.receiver_id = ?))
            AND NOT EXISTS (
              SELECT 1 FROM hidden_private_messages hm
              WHERE hm.user_id = ? AND hm.message_id = m.id
            )
            AND instr(lower(m.body), lower(?)) > 0 ${cursorClause}
          ORDER BY m.created_at DESC, m.id DESC
          LIMIT ?
        `);
        const result = before
          ? await statement.bind(currentUser.sub, friendId, friendId, currentUser.sub, currentUser.sub, query, before, before, beforeId, limit + 1).all()
          : await statement.bind(currentUser.sub, friendId, friendId, currentUser.sub, currentUser.sub, query, limit + 1).all();
        const rows = result.results || [];
        const hasMore = rows.length > limit;
        const messages = hasMore ? rows.slice(0, limit) : rows;
        const oldest = messages[messages.length - 1];
        return json({
          messages, query, hasMore,
          nextCursor: hasMore && oldest ? { before: oldest.created_at, beforeId: oldest.id } : null
        });
      }

      // Get conversation messages
      if (method === "GET" && path === "/api/messages") {
        const friendId = (
          url.searchParams.get("with") || ""
        ).trim();

        if (!friendId) {
          return json({
            error: "Friend ID is required"
          }, 400);
        }

        const friendship = await env.DB.prepare(
          `SELECT 1 FROM friendships
           WHERE user_id = ? AND friend_id = ?`
        ).bind(currentUser.sub, friendId).first();

        if (!friendship) {
          return json({
            error: "You can only view chats with friends"
          }, 403);
        }
        if (await isBlockedPair(currentUser.sub, friendId)) return json({ error: "Private communication is unavailable" }, 403);

        const requestedLimit = Number(url.searchParams.get("limit") || 100);
        const limit = Number.isInteger(requestedLimit)
          ? Math.min(100, Math.max(1, requestedLimit)) : 100;
        const before = url.searchParams.get("before");
        const beforeId = url.searchParams.get("beforeId");
        if ((before && (!beforeId || before.length > 64 || beforeId.length > 128)) ||
            (!before && beforeId)) {
          return json({ error: "Invalid message cursor" }, 400);
        }
        const cursorClause = before
          ? "AND (created_at < ? OR (created_at = ? AND id < ?))" : "";
        const result = before
          ? await env.DB.prepare(
              `SELECT * FROM (
                 SELECT id, sender_id, receiver_id, body, created_at, read_at,
                        reply_to_id, reply_to_body, reply_to_sender_id, edited_at
                 FROM messages
                 WHERE ((sender_id = ? AND receiver_id = ?)
                    OR (sender_id = ? AND receiver_id = ?))
                   AND NOT EXISTS (
                     SELECT 1 FROM hidden_private_messages hm
                     WHERE hm.user_id = ? AND hm.message_id = messages.id
                   )
                   ${cursorClause}
                 ORDER BY created_at DESC, id DESC
                 LIMIT ?
               )
               ORDER BY created_at ASC, id ASC`
            ).bind(currentUser.sub, friendId, friendId, currentUser.sub, currentUser.sub,
              before, before, beforeId, limit + 1).all()
          : await env.DB.prepare(
              `SELECT * FROM (
                 SELECT id, sender_id, receiver_id, body, created_at, read_at,
                        reply_to_id, reply_to_body, reply_to_sender_id, edited_at
                 FROM messages
                 WHERE ((sender_id = ? AND receiver_id = ?)
                    OR (sender_id = ? AND receiver_id = ?))
                   AND NOT EXISTS (
                     SELECT 1 FROM hidden_private_messages hm
                     WHERE hm.user_id = ? AND hm.message_id = messages.id
                   )
                 ORDER BY created_at DESC, id DESC
                 LIMIT ?
               )
               ORDER BY created_at ASC, id ASC`
            ).bind(currentUser.sub, friendId, friendId, currentUser.sub, currentUser.sub, limit + 1).all();

        const rows = result.results || [];
        const hasMore = rows.length > limit;
        const messages = hasMore ? rows.slice(1) : rows;

        // Only mark messages in the page actually returned to this reader.
        // Older pages are marked when they are fetched, not prematurely.
        const privacy = await env.DB.prepare(
          "SELECT read_receipts FROM user_privacy WHERE user_id = ?"
        ).bind(currentUser.sub).first();
        if ((!privacy || privacy.read_receipts === 1) && messages.length) {
          const ids = messages.filter(item =>
            item.sender_id === friendId && item.receiver_id === currentUser.sub && !item.read_at
          ).map(item => item.id);
          if (ids.length) {
            await env.DB.prepare(
              `UPDATE messages SET read_at = CURRENT_TIMESTAMP
               WHERE sender_id = ? AND receiver_id = ? AND read_at IS NULL
                 AND id IN (${ids.map(() => "?").join(", ")})`
            ).bind(friendId, currentUser.sub, ...ids).run();
          }
        }

        if (messages.length) {
          const ids = messages.map(item => item.id);
          const placeholders = ids.map(() => "?").join(",");
          const scopeId = [currentUser.sub, friendId].sort().join(":");
          const [reactionRows, pinRows] = await Promise.all([
            env.DB.prepare(`SELECT mr.message_id, mr.emoji, mr.user_id, u.display_name
              FROM message_reactions mr JOIN users u ON u.id = mr.user_id
              WHERE mr.scope_type = 'private' AND scope_id = ? AND message_id IN (${placeholders})`)
              .bind(scopeId, ...ids).all(),
            env.DB.prepare(`SELECT message_id FROM pinned_messages
              WHERE scope_type = 'private' AND scope_id = ? AND pinned_by = ? AND message_id IN (${placeholders})`)
              .bind(scopeId, currentUser.sub, ...ids).all()
          ]);
          const reactionMap = new Map();
          for (const reaction of reactionRows.results || []) {
            if (!reactionMap.has(reaction.message_id)) reactionMap.set(reaction.message_id, []);
            reactionMap.get(reaction.message_id).push({ emoji: reaction.emoji, user_id: reaction.user_id, display_name: reaction.display_name });
          }
          const pinnedIds = new Set((pinRows.results || []).map(item => item.message_id));
          for (const item of messages) {
            item.reactions = reactionMap.get(item.id) || [];
            item.is_pinned = pinnedIds.has(item.id);
          }
        }
        const oldest = messages[0];
        return json({
          messages,
          hasMore,
          nextCursor: hasMore && oldest
            ? { before: oldest.created_at, beforeId: oldest.id } : null
        });
      }

      // Private media storage backed by the existing Tigris bucket (S3-compatible).
      if (path === "/api/media" && method === "POST") {
        if (!env.TIGRIS_ACCESS_KEY_ID || !env.TIGRIS_SECRET_ACCESS_KEY) {
          return json({ error: "Media storage credentials are not configured" }, 503);
        }
        const recipientId = (request.headers.get("X-Recipient-Id") || "").trim();
        const groupId = (request.headers.get("X-Group-Id") || "").trim();
        if ((recipientId ? 1 : 0) + (groupId ? 1 : 0) !== 1) {
          return json({ error: "Choose one conversation destination" }, 400);
        }
        if (recipientId) {
          if (await isBlockedPair(currentUser.sub, recipientId)) {
            return json({ error: "Private media sharing is unavailable" }, 403);
          }
          const friendship = await env.DB.prepare(
            "SELECT 1 FROM friendships WHERE user_id = ? AND friend_id = ?"
          ).bind(currentUser.sub, recipientId).first();
          if (!friendship) return json({ error: "Contact not found" }, 403);
        } else {
          const member = await env.DB.prepare(
            "SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?"
          ).bind(groupId, currentUser.sub).first();
          if (!member) return json({ error: "Group not found" }, 404);
        }
        const contentType = (request.headers.get("Content-Type") || "application/octet-stream").split(";")[0].toLowerCase();
        const allowedTypes = /^(image\/(jpeg|png|webp|gif)|video\/(mp4|webm|quicktime)|audio\/(mpeg|mp4|aac|wav|ogg|webm)|application\/(octet-stream|pdf|zip|msword|vnd\.ms-excel|vnd\.ms-powerpoint|vnd\.openxmlformats-officedocument\.[a-z0-9.]+)|text\/plain)$/;
        if (!allowedTypes.test(contentType)) return json({ error: "Unsupported media type" }, 415);
        const maxMediaBytes = 60 * 1024 * 1024;
        const declaredLength = Number(request.headers.get("Content-Length"));
        // Reject oversized uploads before buffering their body in Worker memory.
        if (Number.isFinite(declaredLength) && declaredLength > maxMediaBytes) {
          return json({ error: "File must be between 1 byte and 60 MB" }, 413);
        }
        const bytes = await readRequestBodyLimited(request, maxMediaBytes);
        if (!bytes || !bytes.byteLength) {
          return json({ error: "File must be between 1 byte and 60 MB" }, 413);
        }
        const suppliedName = safeFileName(request.headers.get("X-File-Name") || "attachment");
        const id = crypto.randomUUID();
        const key = currentUser.sub + "/" + id;
        // Chat attachments are retained until the user explicitly deletes them.
        // Keep the far-future sentinel consistent with resumable uploads.
        const expiresAt = "9999-12-31T23:59:59.999Z";
        await env.DB.prepare("CREATE TABLE IF NOT EXISTS media_expirations (object_key TEXT PRIMARY KEY, expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS media_access (
            object_key TEXT PRIMARY KEY,
            owner_id TEXT NOT NULL,
            recipient_id TEXT,
            group_id TEXT,
            file_name TEXT NOT NULL,
            content_type TEXT NOT NULL,
            expires_at TEXT NOT NULL
          )
        `).run();
                    const storageUrl = createObjectStorageUrl(env, key);
        const storage = createS3ObjectStorageProvider(env, AwsClient);
        const putResponse = await storage.fetch(storageUrl, {
          method: "PUT",
          headers: {
            "Content-Type": contentType,
            "x-amz-meta-ownerid": currentUser.sub,
            "x-amz-meta-recipientid": recipientId,
            "x-amz-meta-groupid": groupId,
            "x-amz-meta-filename": encodeURIComponent(suppliedName),
            "x-amz-meta-contenttype": contentType,
            "x-amz-meta-expiresat": expiresAt
          },
          body: bytes
        });
        if (!putResponse.ok) {
          return json({ error: "Media storage upload failed", storageStatus: putResponse.status }, 502);
        }
        let caption = "";
        try { caption = decodeURIComponent(request.headers.get("X-Caption") || "").trim(); }
        catch (_) { return json({ error: "Invalid media caption encoding" }, 400); }
        if (caption.length > 2000) return json({ error: "Media caption must not exceed 2000 characters" }, 400);
        const attachmentBody = JSON.stringify({
          type: "attachment",
          attachmentId: key,
          fileName: suppliedName,
          contentType,
          size: bytes.byteLength,
          caption
        });
        const messageId = crypto.randomUUID();
        try {
          await env.DB.prepare(
            "INSERT INTO media_access (object_key, owner_id, recipient_id, group_id, file_name, content_type, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
          ).bind(key, currentUser.sub, recipientId || null, groupId || null, suppliedName, contentType, expiresAt).run();
          if (recipientId) {
            await env.DB.prepare(
              "INSERT INTO messages (id, sender_id, receiver_id, body) VALUES (?, ?, ?, ?)"
            ).bind(messageId, currentUser.sub, recipientId, attachmentBody).run();
          } else {
            await env.DB.prepare(
              "INSERT INTO group_messages (id, group_id, sender_id, body) VALUES (?, ?, ?, ?)"
            ).bind(messageId, groupId, currentUser.sub, attachmentBody).run();
          }
          if (recipientId) {
            // A newly delivered private attachment is new conversation activity:
            // restore the chat row for both participants, but leave old locally
            // hidden messages hidden.
            await env.DB.batch([
              env.DB.prepare(`
                INSERT INTO private_conversation_state (user_id, peer_id, hidden_at, updated_at)
                VALUES (?, ?, NULL, CURRENT_TIMESTAMP)
                ON CONFLICT(user_id, peer_id) DO UPDATE SET hidden_at = NULL, updated_at = CURRENT_TIMESTAMP
              `).bind(currentUser.sub, recipientId),
              env.DB.prepare(`
                INSERT INTO private_conversation_state (user_id, peer_id, hidden_at, updated_at)
                VALUES (?, ?, NULL, CURRENT_TIMESTAMP)
                ON CONFLICT(user_id, peer_id) DO UPDATE SET hidden_at = NULL, updated_at = CURRENT_TIMESTAMP
              `).bind(recipientId, currentUser.sub)
            ]);
          }
        } catch (error) {
          // Roll back any chat row created before a later metadata/state failure.
          // The generated message ID and sender scope prevent touching other rows.
          try {
            if (recipientId) {
              await env.DB.prepare(
                "DELETE FROM messages WHERE id = ? AND sender_id = ?"
              ).bind(messageId, currentUser.sub).run();
            } else {
              await env.DB.prepare(
                "DELETE FROM group_messages WHERE id = ? AND sender_id = ?"
              ).bind(messageId, currentUser.sub).run();
            }
          } catch (_) {}
          // Revoke access immediately. If storage deletion fails, schedule a near-immediate
          // retry; successful chat attachments never enter the automatic expiry queue.
          let objectDeleted = false;
          try {
            const deleteResponse = await storage.fetch(storageUrl, { method: "DELETE" });
            objectDeleted = deleteResponse.ok || deleteResponse.status === 404;
          } catch (_) {}
          try {
            await env.DB.prepare("DELETE FROM media_access WHERE object_key = ?").bind(key).run();
            if (objectDeleted) {
              await env.DB.prepare("DELETE FROM media_expirations WHERE object_key = ?").bind(key).run();
            } else {
              await env.DB.prepare(
                "INSERT INTO media_expirations (object_key, expires_at) VALUES (?, ?) ON CONFLICT(object_key) DO UPDATE SET expires_at = excluded.expires_at"
              ).bind(key, new Date().toISOString()).run();
            }
          } catch (_) {}
          throw error;
        }

        // Deliver the same push notification behavior for attachment messages as for text.
        // Notification failures must never undo a successfully stored attachment message.
        try {
          const sender = await env.DB.prepare(
            "SELECT display_name FROM users WHERE id = ?"
          ).bind(currentUser.sub).first();
          const senderName = sender?.display_name || currentUser.username || "مستخدم برق";
          if (recipientId) {
            await sendSirajPush(env, recipientId, currentUser.sub, senderName, "أرسل مرفقًا");
          } else {
            const [group, recipients] = await Promise.all([
              env.DB.prepare("SELECT name FROM chat_groups WHERE id = ?").bind(groupId).first(),
              env.DB.prepare("SELECT user_id FROM group_members WHERE group_id = ? AND user_id != ?")
                .bind(groupId, currentUser.sub).all()
            ]);
            await Promise.all((recipients.results || []).map(item =>
              sendSirajPush(env, item.user_id, currentUser.sub, senderName, "أرسل مرفقًا", {
                category: "groups",
                groupId,
                groupName: group?.name || "مجموعة برق"
              })
            ));
          }
        } catch (notificationError) {
          console.error("Attachment notification dispatch failed:", notificationError);
        }

        return json({ attachment: { id: key, fileName: suppliedName, contentType, size: bytes.byteLength }, messageId }, 201);
      }

      const mediaMatch = path.match(/^\/api\/media\/(.+)$/);
      if (mediaMatch && method === "GET") {
        if (!env.TIGRIS_ACCESS_KEY_ID || !env.TIGRIS_SECRET_ACCESS_KEY) {
          return json({ error: "Media storage credentials are not configured" }, 503);
        }
        let key;
        try { key = decodeURIComponent(mediaMatch[1]); } catch (_) {
          return json({ error: "Invalid attachment identifier" }, 400);
        }
        if (!key || key.length > 512 || key.startsWith("/") || key.includes("\\\\") ||
            key.split("/").some(part => !part || part === "." || part === "..")) {
          return json({ error: "Invalid attachment identifier" }, 400);
        }
                    const storageUrl = createObjectStorageUrl(env, key);
        const storage = createS3ObjectStorageProvider(env, AwsClient);
        // New uploads have an authorization record in D1, allowing access checks
        // before any request is made to object storage. Legacy objects fall back
        // to their existing signed metadata until they naturally expire.
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS media_access (
            object_key TEXT PRIMARY KEY,
            owner_id TEXT NOT NULL,
            recipient_id TEXT,
            group_id TEXT,
            file_name TEXT NOT NULL,
            content_type TEXT NOT NULL,
            expires_at TEXT NOT NULL
          )
        `).run();
        const accessRow = await env.DB.prepare(
          "SELECT owner_id, recipient_id, group_id, file_name, content_type, expires_at FROM media_access WHERE object_key = ?"
        ).bind(key).first();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS blocked_users (
            blocker_id TEXT NOT NULL, blocked_id TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (blocker_id, blocked_id), CHECK (blocker_id <> blocked_id),
            FOREIGN KEY (blocker_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (blocked_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS status_posts (
            id TEXT PRIMARY KEY, user_id TEXT NOT NULL, content TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, expires_at TEXT NOT NULL,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          )
        `).run();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS status_media (
            id TEXT PRIMARY KEY, status_id TEXT NOT NULL, object_key TEXT NOT NULL UNIQUE,
            file_name TEXT NOT NULL, content_type TEXT NOT NULL,
            size INTEGER NOT NULL, caption TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (status_id) REFERENCES status_posts(id) ON DELETE CASCADE
          )
        `).run();
        const sparkMedia = await env.DB.prepare(
          `SELECT sm.status_id AS statusId, sp.user_id AS ownerId, sp.expires_at AS expiresAt
           FROM status_media sm JOIN status_posts sp ON sp.id = sm.status_id
           WHERE sm.object_key = ? LIMIT 1`
        ).bind(key).first();
        // Private memory photos must remain linked to a live owner-owned memory.
        // This also blocks reads immediately after deletion while Tigris cleanup is pending.
        if (key.split("/").length === 3 && key.split("/")[1] === "private-memories") {
          await env.DB.prepare(`
            CREATE TABLE IF NOT EXISTS private_memory_media (
              id TEXT PRIMARY KEY,
              memory_id TEXT NOT NULL,
              owner_id TEXT NOT NULL,
              object_key TEXT NOT NULL UNIQUE,
              file_name TEXT NOT NULL,
              content_type TEXT NOT NULL,
              size INTEGER NOT NULL,
              created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
              FOREIGN KEY (memory_id) REFERENCES private_memories(id) ON DELETE CASCADE,
              FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
            )
          `).run();
          const privateMemoryMedia = await env.DB.prepare(
            "SELECT id FROM private_memory_media WHERE object_key = ? AND owner_id = ?"
          ).bind(key, currentUser.sub).first();
          if (!privateMemoryMedia) return json({ error: "Private memory photo not found" }, 404);
        }
        let permitted = false;
        if (sparkMedia) {
          // Expiry applies to the owner too: possession of the original status
          // must never keep its media readable after the 24-hour lifetime.
          const sparkExpiry = Date.parse(sparkMedia.expiresAt);
          if (!Number.isFinite(sparkExpiry) || sparkExpiry <= Date.now()) {
            return json({ error: "SPARK media not found or expired" }, 410);
          }
          permitted = sparkMedia.ownerId === currentUser.sub;
          if (!permitted) {
            const blocked = await env.DB.prepare(
              "SELECT 1 FROM blocked_users WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?) LIMIT 1"
            ).bind(currentUser.sub, sparkMedia.ownerId, sparkMedia.ownerId, currentUser.sub).first();
            if (blocked) return json({ error: "SPARK media access denied" }, 403);
            const friendship = await env.DB.prepare(
              `SELECT 1 FROM friendships f
               WHERE f.user_id = ? AND f.friend_id = ?
                 AND EXISTS (
                   SELECT 1 FROM friendships reciprocal
                   WHERE reciprocal.user_id = ? AND reciprocal.friend_id = ?
                 )`
            ).bind(currentUser.sub, sparkMedia.ownerId, sparkMedia.ownerId, currentUser.sub).first();
            permitted = !!friendship;
          }
          if (!permitted) return json({ error: "SPARK media access denied" }, 403);
        }
        if (accessRow && !sparkMedia) {
          permitted = accessRow.owner_id === currentUser.sub;
          if (!permitted && accessRow.recipient_id === currentUser.sub && accessRow.owner_id) {
            const blocked = await env.DB.prepare(
              "SELECT 1 FROM blocked_users WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?) LIMIT 1"
            ).bind(currentUser.sub, accessRow.owner_id, accessRow.owner_id, currentUser.sub).first();
            if (blocked) return json({ error: "Attachment access denied" }, 403);
            const friendship = await env.DB.prepare(
              "SELECT 1 FROM friendships WHERE user_id = ? AND friend_id = ?"
            ).bind(currentUser.sub, accessRow.owner_id).first();
            permitted = !!friendship;
          }
          if (!permitted && accessRow.group_id) {
            const member = await env.DB.prepare(
              "SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?"
            ).bind(accessRow.group_id, currentUser.sub).first();
            permitted = !!member;
          }
          if (!permitted) return json({ error: "Attachment access denied" }, 403);
        }
        const headResponse = await storage.fetch(storageUrl, { method: "HEAD" });
        if (headResponse.status === 404) return json({ error: "Attachment not found" }, 404);
        if (!headResponse.ok) return json({ error: "Media storage lookup failed", storageStatus: headResponse.status }, 502);
        if (!accessRow && !sparkMedia) {
          const ownerId = headResponse.headers.get("x-amz-meta-ownerid") || "";
          const recipientId = headResponse.headers.get("x-amz-meta-recipientid") || "";
          const groupId = headResponse.headers.get("x-amz-meta-groupid") || "";
          permitted = ownerId === currentUser.sub;
          if (!permitted && recipientId === currentUser.sub && ownerId) {
            const blocked = await env.DB.prepare(
              "SELECT 1 FROM blocked_users WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?) LIMIT 1"
            ).bind(currentUser.sub, ownerId, ownerId, currentUser.sub).first();
            if (blocked) return json({ error: "Attachment access denied" }, 403);
            const friendship = await env.DB.prepare(
              "SELECT 1 FROM friendships WHERE user_id = ? AND friend_id = ?"
            ).bind(currentUser.sub, ownerId).first();
            permitted = !!friendship;
          }
          if (!permitted && groupId) {
            const member = await env.DB.prepare(
              "SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?"
            ).bind(groupId, currentUser.sub).first();
            permitted = !!member;
          }
          if (!permitted) return json({ error: "Attachment access denied" }, 403);
        }
        // Check expiry only after authorization so an unrelated account cannot
        // trigger deletion of another user's object by guessing its identifier.
        const expiresAt = sparkMedia?.expiresAt || accessRow?.expires_at || headResponse.headers.get("x-amz-meta-expiresat");
        if (expiresAt && Number.isFinite(Date.parse(expiresAt)) && Date.parse(expiresAt) <= Date.now()) {
          try {
            const deletion = await storage.fetch(storageUrl, { method: "DELETE" });
            // Keep the expiration row when storage deletion fails so the scheduled
            // cleanup can retry instead of permanently orphaning the object.
            if (deletion.ok || deletion.status === 404) {
              await env.DB.prepare("DELETE FROM media_access WHERE object_key = ?").bind(key).run();
              await env.DB.prepare("DELETE FROM media_expirations WHERE object_key = ? AND expires_at <= ?")
                .bind(key, new Date().toISOString()).run();
            } else {
              console.error("Expired attachment deletion failed:", deletion.status);
            }
          } catch (deletionError) {
            console.error("Expired attachment deletion request failed:", deletionError);
          }
          return json({ error: "Attachment has expired" }, 410);
        }
        const range = request.headers.get("Range");
        const ifRange = request.headers.get("If-Range");
        const downloadHeaders = {};
        if (range) downloadHeaders.Range = range;
        if (ifRange) downloadHeaders["If-Range"] = ifRange;
        const storageResponse = await storage.fetch(storageUrl, {
          method: "GET",
          headers: downloadHeaders
        });
        if (storageResponse.status === 404) return json({ error: "Attachment not found" }, 404);
        if (storageResponse.status !== 200 && storageResponse.status !== 206 && storageResponse.status !== 416) {
          return json({ error: "Media storage download failed", storageStatus: storageResponse.status }, 502);
        }
        const headers = new Headers(corsHeaders);
        headers.set("Content-Type", headResponse.headers.get("content-type") || accessRow?.content_type || "application/octet-stream");
        const encodedName = headResponse.headers.get("x-amz-meta-filename") ||
          (accessRow?.file_name ? encodeURIComponent(accessRow.file_name) : "attachment");
        let fileName = "attachment";
        try { fileName = decodeURIComponent(encodedName); } catch (_) { fileName = encodedName; }
        headers.set("Content-Disposition", "attachment; filename*=UTF-8''" + encodeURIComponent(safeFileName(fileName)));
        headers.set("Cache-Control", "private, no-store");
        headers.set("Accept-Ranges", storageResponse.headers.get("accept-ranges") || "bytes");
        for (const name of ["content-range", "content-length", "etag", "last-modified"]) {
          const value = storageResponse.headers.get(name);
          if (value) headers.set(name === "content-range" ? "Content-Range" : name === "content-length" ? "Content-Length" : name === "etag" ? "ETag" : "Last-Modified", value);
        }
        return new Response(storageResponse.body, { status: storageResponse.status, headers });
      }

      return json({ error: "Route not found" }, 404);

    } catch (error) {
      if (error?.status === 413) {
        return json({ error: "JSON request body is too large" }, 413);
      }
      // Malformed client JSON is a request error, not an internal server failure.
      if (error instanceof SyntaxError) {
        return json({ error: "Invalid JSON body" }, 400);
      }

      if (
        error &&
        /UNIQUE constraint failed/i.test(error.message || "")
      ) {
        return json({
          error: "Username or phone number is already registered"
        }, 409);
      }

      // Log only method, route, and error class; never log secrets or request data.
      console.error("Unhandled API request failure:", {
        method,
        path,
        error: error?.name || "Error"
      });
      return json({
        error: "Internal server error"
      }, 500);
    }
  }
};
