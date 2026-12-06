const encoder = new TextEncoder();
const decoder = new TextDecoder();
const KEY_INFO = "barq-admin-cloudflare-account-token:v1";
const KEY_SALT = encoder.encode("BARQ Admin Cloudflare token encryption v1");
const KEY_VERSION = 1;

function encode(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
}
function decode(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("invalid_encrypted_cloudflare_token");
  const raw = atob(value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4));
  return Uint8Array.from(raw, character => character.charCodeAt(0));
}
async function key(secret) {
  if (typeof secret !== "string" || secret.length < 32) throw new Error("cloudflare_token_encryption_unavailable");
  const material = await crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: KEY_SALT, info: encoder.encode(KEY_INFO) },
    material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
export async function encryptCloudflareToken(token, secret) {
  if (typeof token !== "string" || token.length < 20 || token.length > 4096 || /\\s/.test(token)) throw new TypeError("invalid_cloudflare_token");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(KEY_INFO) },
    await key(secret), encoder.encode(token));
  return { ciphertext: encode(new Uint8Array(ciphertext)), nonce: encode(iv), keyVersion: KEY_VERSION };
}
export async function decryptCloudflareToken(record, secret) {
  if (!record || Number(record.key_version ?? record.keyVersion) !== KEY_VERSION) throw new Error("unsupported_cloudflare_token_key_version");
  const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: decode(record.nonce), additionalData: encoder.encode(KEY_INFO) },
    await key(secret), decode(record.ciphertext));
  return decoder.decode(plaintext);
}
