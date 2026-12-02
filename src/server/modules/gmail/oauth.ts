import "server-only";
import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { appOrigin } from "@/server/core/env";
import { safePath } from "@/shared/safe-path";

export const GMAIL_READONLY_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
export const GMAIL_STATE_COOKIE = "gmail_oauth_state";
export const GMAIL_STATE_TTL_SECONDS = 10 * 60;
const OAUTH_TIMEOUT_MS = 15_000;
const STATE_HKDF_SALT = "field-notes-gmail-v1";
const STATE_HKDF_INFO = "oauth-state-hmac";

export class GmailExpiredError extends Error {
  readonly code = "gmail_expired";
  constructor(message = "Your Gmail connection has expired. Reconnect Gmail to continue.") {
    super(message);
    this.name = "GmailExpiredError";
  }
}

export class GmailOAuthError extends Error {
  readonly code = "gmail_oauth_error";
  constructor(message = "Google OAuth request failed.") {
    super(message);
    this.name = "GmailOAuthError";
  }
}

export type GmailOAuthState = {
  nonce: string;
  userId: string;
  returnTo: string;
  exp: number;
};

export type GmailTokenResponse = {
  accessToken: string;
  refreshToken: string | null;
  expiresIn: number;
  scope?: string;
};

export function gmailOAuthAuthUrl(): string {
  return process.env.GMAIL_OAUTH_AUTH_URL?.trim() || "https://accounts.google.com/o/oauth2/v2/auth";
}

export function gmailOAuthTokenUrl(): string {
  return process.env.GMAIL_OAUTH_TOKEN_URL?.trim() || "https://oauth2.googleapis.com/token";
}

export function gmailOAuthRevokeUrl(): string {
  return process.env.GMAIL_OAUTH_REVOKE_URL?.trim() || "https://oauth2.googleapis.com/revoke";
}

export function gmailApiBaseUrl(): string {
  return (process.env.GMAIL_API_BASE_URL?.trim() || "https://gmail.googleapis.com/gmail/v1").replace(/\/+$/, "");
}

function googleClientCredentials(): { clientId: string; clientSecret: string } | null {
  const clientId = process.env.AUTH_GOOGLE_ID?.trim();
  const clientSecret = process.env.AUTH_GOOGLE_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

/** True when Google OAuth client credentials are configured for incremental Gmail access. */
export function gmailOAuthConfigured(): boolean {
  return googleClientCredentials() !== null;
}

/** Same-origin return path for Gmail OAuth redirects, defaulting to `/settings`. */
export function safeGmailReturnTo(raw: string | null | undefined): string {
  const trimmed = raw?.trim();
  if (!trimmed) return "/settings";
  const cleaned = safePath(trimmed);
  if (cleaned === "/" && trimmed !== "/") return "/settings";
  return cleaned;
}

/** Appends or replaces the `?gmail=<status>` query flag on a validated same-origin path. */
export function withGmailQuery(path: string, status: "connected" | "cancelled" | "error"): string {
  const safe = safeGmailReturnTo(path);
  const url = new URL(safe, "http://fieldnotes.invalid");
  url.searchParams.set("gmail", status);
  return url.pathname + url.search + url.hash;
}

function stateSigningKey(): Buffer {
  const secret = process.env.AUTH_SECRET?.trim() || process.env.TOKEN_ENCRYPTION_KEY?.trim();
  if (!secret) throw new Error("Gmail OAuth state signing requires AUTH_SECRET or TOKEN_ENCRYPTION_KEY.");
  return Buffer.from(hkdfSync("sha256", secret, STATE_HKDF_SALT, STATE_HKDF_INFO, 32));
}

function signStatePayload(encodedPayload: string): string {
  return createHmac("sha256", stateSigningKey()).update(encodedPayload, "utf8").digest("base64url");
}

function secureEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/** Creates an HMAC-SHA256 signed state cookie binding nonce, signed-in userId, returnTo, and 10-min expiry. */
export function createGmailStateCookie(
  origin: string,
  userId: string,
  rawReturnTo?: string | null,
  now = Date.now(),
): { nonce: string; cookie: string } {
  const nonce = randomBytes(32).toString("base64url");
  const payload: GmailOAuthState = {
    nonce,
    userId,
    returnTo: safeGmailReturnTo(rawReturnTo),
    exp: now + GMAIL_STATE_TTL_SECONDS * 1000,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = signStatePayload(encoded);
  const secure = origin.startsWith("https:") ? "; Secure" : "";
  const cookie = `${GMAIL_STATE_COOKIE}=${encoded}.${sig}; Path=/api/integrations/gmail; Max-Age=${GMAIL_STATE_TTL_SECONDS}; HttpOnly; SameSite=Lax${secure}`;
  return { nonce, cookie };
}

export function clearGmailStateCookie(origin: string): string {
  const secure = origin.startsWith("https:") ? "; Secure" : "";
  return `${GMAIL_STATE_COOKIE}=; Path=/api/integrations/gmail; Max-Age=0; HttpOnly; SameSite=Lax${secure}`;
}

function extractCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0 || part.slice(0, eq).trim() !== name) continue;
    return part.slice(eq + 1).trim();
  }
  return null;
}

/** Verifies the HMAC-signed state cookie against the active user, OAuth state param, and expiry. */
export function verifyGmailStateCookie(
  cookieHeader: string | null,
  expectedUserId: string,
  stateParam: string | null,
  now = Date.now(),
): GmailOAuthState | null {
  if (!stateParam) return null;
  const raw = extractCookieValue(cookieHeader, GMAIL_STATE_COOKIE);
  if (!raw) return null;
  const dot = raw.indexOf(".");
  if (dot <= 0 || raw.indexOf(".", dot + 1) !== -1) return null;
  const encoded = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  if (!encoded || !sig) return null;

  let expectedSig: string;
  try {
    expectedSig = signStatePayload(encoded);
  } catch {
    return null;
  }
  if (!secureEqual(sig, expectedSig)) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const { nonce, userId, returnTo, exp } = parsed as Partial<GmailOAuthState>;
  if (
    typeof nonce !== "string" ||
    !nonce ||
    typeof userId !== "string" ||
    !userId ||
    typeof returnTo !== "string" ||
    typeof exp !== "number" ||
    !Number.isFinite(exp)
  ) {
    return null;
  }
  if (exp <= now) return null;
  if (!secureEqual(userId, expectedUserId)) return null;
  if (!secureEqual(nonce, stateParam)) return null;
  return { nonce, userId, returnTo: safeGmailReturnTo(returnTo), exp };
}

export function gmailRedirectUri(): string {
  return `${appOrigin()}/api/integrations/gmail/callback`;
}

/** Builds the incremental Google OAuth authorization URL for read-only Gmail access. */
export function buildGmailAuthUrl(state: string): string {
  const creds = googleClientCredentials();
  if (!creds) throw new GmailOAuthError("Google OAuth is not configured.");
  const url = new URL(gmailOAuthAuthUrl());
  url.searchParams.set("client_id", creds.clientId);
  url.searchParams.set("redirect_uri", gmailRedirectUri());
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", GMAIL_READONLY_SCOPE);
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "true");
  url.searchParams.set("state", state);
  return url.toString();
}

function parseTokenPayload(data: unknown): GmailTokenResponse {
  if (!data || typeof data !== "object") throw new GmailOAuthError("Unexpected token response.");
  const raw = data as Record<string, unknown>;
  if (typeof raw.access_token !== "string" || !raw.access_token) {
    throw new GmailOAuthError("Token response did not include an access token.");
  }
  const expiresIn =
    typeof raw.expires_in === "number" && Number.isFinite(raw.expires_in) && raw.expires_in > 0 ? raw.expires_in : 3600;
  const refreshToken = typeof raw.refresh_token === "string" && raw.refresh_token ? raw.refresh_token : null;
  const scope = typeof raw.scope === "string" ? raw.scope : undefined;
  return { accessToken: raw.access_token, refreshToken, expiresIn, scope };
}

/** Exchanges an OAuth authorization code for access and refresh tokens. */
export async function exchangeGmailCode(code: string): Promise<GmailTokenResponse> {
  const creds = googleClientCredentials();
  if (!creds) throw new GmailOAuthError("Google OAuth is not configured.");
  const body = new URLSearchParams({
    code,
    client_id: creds.clientId,
    client_secret: creds.clientSecret,
    redirect_uri: gmailRedirectUri(),
    grant_type: "authorization_code",
  });
  const res = await fetch(gmailOAuthTokenUrl(), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
  });
  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }
  if (!res.ok) throw new GmailOAuthError(`Google token exchange failed (${res.status}).`);
  return parseTokenPayload(payload);
}

/** Refreshes an access token using a stored refresh token. Throws `GmailExpiredError` on `invalid_grant` / `401`. */
export async function refreshGmailToken(refreshToken: string): Promise<GmailTokenResponse> {
  const creds = googleClientCredentials();
  if (!creds) throw new GmailOAuthError("Google OAuth is not configured.");
  const body = new URLSearchParams({
    refresh_token: refreshToken,
    client_id: creds.clientId,
    client_secret: creds.clientSecret,
    grant_type: "refresh_token",
  });
  const res = await fetch(gmailOAuthTokenUrl(), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
  });
  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }
  if (!res.ok) {
    const errCode =
      payload && typeof payload === "object" && typeof (payload as Record<string, unknown>).error === "string"
        ? (payload as Record<string, string>).error
        : null;
    if (res.status === 401 || errCode === "invalid_grant") {
      throw new GmailExpiredError();
    }
    throw new GmailOAuthError(`Google token refresh failed (${res.status}).`);
  }
  return parseTokenPayload(payload);
}

/** Best-effort token revocation with Google; never throws or logs tokens. */
export async function revokeGmailToken(token: string): Promise<boolean> {
  if (!token) return false;
  try {
    const body = new URLSearchParams({ token });
    const res = await fetch(gmailOAuthRevokeUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
    });
    return res.ok;
  } catch {
    return false;
  }
}
