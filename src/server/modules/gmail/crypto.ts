import "server-only";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

const VERSION = "v1";
const HKDF_SALT = "field-notes-gmail-v1";
const HKDF_INFO = "token-encryption";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

function encryptionSecret(): string {
  const secret = process.env.TOKEN_ENCRYPTION_KEY?.trim() || process.env.AUTH_SECRET?.trim();
  if (!secret) throw new Error("Gmail token encryption requires TOKEN_ENCRYPTION_KEY or AUTH_SECRET.");
  return secret;
}

function deriveKey(): Buffer {
  return Buffer.from(hkdfSync("sha256", encryptionSecret(), HKDF_SALT, HKDF_INFO, KEY_BYTES));
}

/**
 * Encrypts a sensitive OAuth token at rest using AES-256-GCM (GMAIL-2).
 * Format: `v1:<iv_b64>:<tag_b64>:<ct_b64>`.
 */
export function encryptToken(plaintext: string): string {
  const key = deriveKey();
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${VERSION}:${iv.toString("base64")}:${tag.toString("base64")}:${ct.toString("base64")}`;
}

/**
 * Decrypts a token previously encrypted with `encryptToken`.
 * Throws a clear error without leaking keys or ciphertext if the payload is malformed or tampered.
 */
export function decryptToken(encrypted: string): string {
  const parts = encrypted.split(":");
  if (parts.length !== 4 || parts[0] !== VERSION) {
    throw new Error("Invalid encrypted token format.");
  }
  const [, ivB64, tagB64, ctB64] = parts as [string, string, string, string];
  if (!ivB64 || !tagB64 || !BASE64_RE.test(ivB64) || !BASE64_RE.test(tagB64) || !BASE64_RE.test(ctB64)) {
    throw new Error("Invalid encrypted token format.");
  }
  const iv = Buffer.from(ivB64, "base64");
  const tag = Buffer.from(tagB64, "base64");
  const ct = Buffer.from(ctB64, "base64");
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new Error("Invalid encrypted token format.");
  }
  const key = deriveKey();
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
  } catch {
    throw new Error("Encrypted token authentication failed.");
  }
}
