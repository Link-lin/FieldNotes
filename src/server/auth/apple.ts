import "server-only";
import { createPrivateKey, sign, type KeyObject } from "node:crypto";
import Apple from "next-auth/providers/apple";
import { verifiedEmail } from "@/server/auth/identity";

export type AppleConfig = { servicesId: string; teamId: string; keyId: string; privateKey: string };
const SETTINGS = ["AUTH_APPLE_ID", "AUTH_APPLE_TEAM_ID", "AUTH_APPLE_KEY_ID", "AUTH_APPLE_PRIVATE_KEY"] as const;

export function appleConfig(): AppleConfig | null {
  const [servicesId, teamId, keyId, privateKey] = SETTINGS.map((k) => process.env[k]?.trim());
  return servicesId && teamId && keyId && privateKey ? { servicesId, teamId, keyId, privateKey } : null;
}

export const appleOrigin = () => (process.env.APPLE_ORIGIN?.trim() || "https://appleid.apple.com").replace(/\/+$/, "");

export function applePrivateKey(value: string): KeyObject {
  const text = value
    .trim()
    .replace(/^(["'])([\s\S]*)\1$/, "$2")
    .replace(/\\n/g, "\n")
    .trim();
  let key: KeyObject;
  try {
    key = text.includes("-----BEGIN")
      ? createPrivateKey(text)
      : createPrivateKey({ key: Buffer.from(text.replace(/\s+/g, ""), "base64"), format: "der", type: "pkcs8" });
  } catch {
    throw new Error(
      "AUTH_APPLE_PRIVATE_KEY is not a key Node can read; it must be the PEM from the .p8 file Apple gives you",
    );
  }
  if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1")
    throw new Error("AUTH_APPLE_PRIVATE_KEY is not a P-256 key; it must be the .p8 file Apple gives you");
  return key;
}

const b64u = (d: Buffer | string) => Buffer.from(d).toString("base64url");
const [SECRET_LIFETIME_S, SECRET_REUSE_MS] = [60 * 60, 30 * 60 * 1000];

export function appleClientSecret(config: AppleConfig, now = new Date()): string {
  const iat = Math.floor(now.getTime() / 1000) - 60;
  const header = { alg: "ES256", kid: config.keyId, typ: "JWT" };
  const claims = { iss: config.teamId, iat, exp: iat + SECRET_LIFETIME_S, aud: appleOrigin(), sub: config.servicesId };
  const input = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(claims))}`;
  const sig = sign("sha256", Buffer.from(input), {
    key: applePrivateKey(config.privateKey),
    dsaEncoding: "ieee-p1363",
  });
  return `${input}.${b64u(sig)}`;
}

let cached: { id: string; secret: string; at: number } | null = null;
export function cachedAppleClientSecret(config: AppleConfig, now = new Date()): string {
  const id = [config.servicesId, config.teamId, config.keyId, config.privateKey, appleOrigin()].join("\n");
  if (cached && cached.id === id && now.getTime() - cached.at < SECRET_REUSE_MS) return cached.secret;
  cached = { id, secret: appleClientSecret(config, now), at: now.getTime() };
  return cached.secret;
}

let reported: string | null = null;
const switchedOff = (reason: string): false => {
  if (reported !== reason) console.error(`[auth] Sign in with Apple is switched off: ${(reported = reason)}`);
  return false;
};

export function appleEnabled(): boolean {
  const config = appleConfig();
  if (!config) {
    const missing = SETTINGS.filter((n) => !process.env[n]?.trim());
    return missing.length === SETTINGS.length
      ? false
      : switchedOff(`it needs all four settings; missing ${missing.join(", ")}`);
  }
  try {
    cachedAppleClientSecret(config);
    return true;
  } catch (err) {
    return switchedOff(err instanceof Error ? err.message : "its key can't sign");
  }
}

export type AppleClaims = {
  sub: string;
  email?: unknown;
  email_verified?: unknown;
  is_private_email?: unknown;
  user?: { name?: { firstName?: unknown; lastName?: unknown } } | null;
};

const cleanName = (v: unknown) =>
  typeof v === "string"
    ? v
        .replace(/[\p{Cc}\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu, " ")
        .replace(/\s+/g, " ")
        .trim()
    : "";

export function appleName(claims: Pick<AppleClaims, "user">): string | null {
  const u = claims.user?.name;
  return [cleanName(u?.firstName), cleanName(u?.lastName)].filter(Boolean).join(" ").slice(0, 80).trim() || null;
}

export function appleProvider() {
  const config = appleConfig();
  if (!config) throw new Error("Sign in with Apple is not configured.");
  return Apple({
    clientId: config.servicesId,
    clientSecret: cachedAppleClientSecret(config),
    issuer: appleOrigin(),
    account: () => ({}),
    profile: (claims: AppleClaims) => ({
      id: claims.sub,
      name: appleName(claims),
      email: verifiedEmail("apple", claims),
      image: null,
    }),
  });
}
