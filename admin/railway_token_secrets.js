const encoder = new TextEncoder();
const decoder = new TextDecoder();
const KEY_INFO = "barq-admin-railway-project-token:v1";
const KEY_SALT = encoder.encode("BARQ Admin Railway token encryption v1");
const KEY_VERSION = 1;

function toBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error("invalid_encrypted_railway_token");
  }
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

async function encryptionKey(rootSecret) {
  if (typeof rootSecret !== "string" || rootSecret.length < 32) {
    throw new Error("railway_token_encryption_unavailable");
  }
  const material = await crypto.subtle.importKey(
    "raw", encoder.encode(rootSecret), "HKDF", false, ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: KEY_SALT, info: encoder.encode(KEY_INFO) },
    material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]
  );
}

export async function encryptRailwayProjectToken(plaintext, rootSecret) {
  if (typeof plaintext !== "string" || plaintext.length < 12 || plaintext.length > 4096) {
    throw new TypeError("invalid_railway_project_token");
  }
  const key = await encryptionKey(rootSecret);
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce, additionalData: encoder.encode(KEY_INFO) },
    key, encoder.encode(plaintext)
  );
  return {
    ciphertext: toBase64Url(new Uint8Array(ciphertext)),
    nonce: toBase64Url(nonce),
    keyVersion: KEY_VERSION
  };
}

export async function decryptRailwayProjectToken(record, rootSecret) {
  if (!record || Number(record.key_version ?? record.keyVersion) !== KEY_VERSION) {
    throw new Error("unsupported_railway_token_key_version");
  }
  const key = await encryptionKey(rootSecret);
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64Url(record.nonce), additionalData: encoder.encode(KEY_INFO) },
    key, fromBase64Url(record.ciphertext)
  );
  return decoder.decode(plaintext);
}
