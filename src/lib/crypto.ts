import crypto from "crypto";

/**
 * AES-256-GCM encryption for BYOK storage + scrypt password hashing.
 *
 * Key derivation: scrypt(secret, salt="veritas-salt", 32 bytes) — N default (16384).
 * Payload format: base64(iv).base64(tag).base64(ciphertext)
 */

const SECRET = process.env.API_KEY_SECRET ?? "veritas-dev-secret-change-me";
const SALT = "veritas-salt";

// Lazily derive (and cache) the 32-byte AES key.
let cachedKey: Buffer | null = null;
function getKey(): Buffer {
  if (!cachedKey) {
    cachedKey = crypto.scryptSync(SECRET, SALT, 32);
  }
  return cachedKey;
}

/** Encrypt a plaintext secret into `iv.tag.ciphertext` (all base64). */
export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64")}.${tag.toString("base64")}.${ciphertext.toString("base64")}`;
}

/** Decrypt a payload produced by encryptSecret. Throws on tamper/invalid format. */
export function decryptSecret(payload: string): string {
  const parts = payload.split(".");
  if (parts.length !== 3) {
    throw new Error("Invalid encrypted payload format");
  }
  const [ivB64, tagB64, dataB64] = parts;
  const iv = Buffer.from(ivB64, "base64");
  const tag = Buffer.from(tagB64, "base64");
  const ciphertext = Buffer.from(dataB64, "base64");
  const decipher = crypto.createDecipheriv("aes-256-gcm", getKey(), iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plain.toString("utf8");
}

/** scrypt password hash: "salt:hexhash" with a random 16-byte salt and 64-byte key. */
export function hashPassword(pw: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64);
  return `${salt.toString("hex")}:${hash.toString("hex")}`;
}

/** Constant-time password verification against a stored "salt:hexhash" string. */
export function verifyPassword(pw: string, stored: string): boolean {
  try {
    const [saltHex, hashHex] = stored.split(":");
    if (!saltHex || !hashHex) return false;
    const salt = Buffer.from(saltHex, "hex");
    const expected = Buffer.from(hashHex, "hex");
    const actual = crypto.scryptSync(pw, salt, expected.length);
    return crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

/** Mask an API key: first 6 chars + "..." + last 4 (short keys: "•••" + last 4). */
export function maskKey(key: string): string {
  if (key.length < 14) return `•••${key.slice(-4)}`;
  return `${key.slice(0, 6)}...${key.slice(-4)}`;
}
