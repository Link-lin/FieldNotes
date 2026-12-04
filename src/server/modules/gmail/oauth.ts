import "server-only";
import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { appOrigin } from "@/server/core/env";
import { safePath } from "@/shared/safe-path";

export const GMAIL_READONLY_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
export const GMAIL_STATE_COOKIE = "gmail_oauth_state";
export const GMAIL_STATE_TTL_SECONDS = 10 * 60;
const OAUTH_TIMEOUT_MS = 15_000;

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

export type GmailOAuthState = { nonce: string; userId: string; returnTo: string; exp: number };
export type GmailTokenResponse = {
  accessToken: string;
  refreshToken: string | null;
  expiresIn: number;
  scope?: string;
};

const envUrl = (key: string, fallback: string) => process.env[key]?.trim() || fallback;
export const gmailOAuthAuthUrl = () => envUrl("GMAIL_OAUTH_AUTH_URL", "https://accounts.google.com/o/oauth2/v2/auth");
export const gmailOAuthTokenUrl = () => envUrl("GMAIL_OAUTH_TOKEN_URL", "https://oauth2.googleapis.com/token");
export const gmailOAuthRevokeUrl = () => envUrl("GMAIL_OAUTH_REVOKE_URL", "https://oauth2.googleapis.com/revoke");
export const gmailApiBaseUrl = () =>
  envUrl("GMAIL_API_BASE_URL", "https://gmail.googleapis.com/gmail/v1").replace(/\/+$/, "");

function googleCreds(): { clientId: string; clientSecret: string } | null {
  const [clientId, clientSecret] = [process.env.AUTH_GOOGLE_ID?.trim(), process.env.AUTH_GOOGLE_SECRET?.trim()];
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

/** True when Google OAuth client credentials are configured for incremental Gmail access. */
export const gmailOAuthConfigured = (): boolean => googleCreds() !== null;

/** Same-origin return path for Gmail OAuth redirects, defaulting to `/settings`. */
export function safeGmailReturnTo(raw: string | null | undefined): string {
  const trimmed = raw?.trim();
  if (!trimmed) return "/settings";
  const cleaned = safePath(trimmed);
  return cleaned === "/" && trimmed !== "/" ? "/settings" : cleaned;
}

/** Appends or replaces the `?gmail=<status>` query flag on a validated same-origin path. */
export function withGmailQuery(path: string, status: "connected" | "cancelled" | "error"): string {
  const url = new URL(safeGmailReturnTo(path), "http://fieldnotes.invalid");
  url.searchParams.set("gmail", status);
  return url.pathname + url.search + url.hash;
}

function signStatePayload(encoded: string): string {
  const secret = process.env.AUTH_SECRET?.trim() || process.env.TOKEN_ENCRYPTION_KEY?.trim();
  if (!secret) throw new Error("Gmail OAuth state signing requires AUTH_SECRET or TOKEN_ENCRYPTION_KEY.");
  const key = Buffer.from(hkdfSync("sha256", secret, "field-notes-gmail-v1", "oauth-state-hmac", 32));
  return createHmac("sha256", key).update(encoded, "utf8").digest("base64url");
}

function secureEqual(a: string, b: string): boolean {
  const [bufA, bufB] = [Buffer.from(a, "utf8"), Buffer.from(b, "utf8")];
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

const formatStateCookie = (origin: string, value: string, maxAge: number) =>
  `${GMAIL_STATE_COOKIE}=${value}; Path=/api/integrations/gmail; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${origin.startsWith("https:") ? "; Secure" : ""}`;

/** Creates an HMAC-SHA256 signed state cookie binding nonce, signed-in userId, returnTo, and 10-min expiry. */
export function createGmailStateCookie(origin: string, userId: string, rawReturnTo?: string | null, now = Date.now()) {
  const nonce = randomBytes(32).toString("base64url");
  const payload: GmailOAuthState = {
    nonce,
    userId,
    returnTo: safeGmailReturnTo(rawReturnTo),
    exp: now + GMAIL_STATE_TTL_SECONDS * 1000,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return {
    nonce,
    cookie: formatStateCookie(origin, `${encoded}.${signStatePayload(encoded)}`, GMAIL_STATE_TTL_SECONDS),
  };
}

export const clearGmailStateCookie = (origin: string) => formatStateCookie(origin, "", 0);

function extractCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq >= 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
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
  const dot = raw ? raw.indexOf(".") : -1;
  if (!raw || dot <= 0 || raw.indexOf(".", dot + 1) !== -1) return null;
  const [encoded, sig] = [raw.slice(0, dot), raw.slice(dot + 1)];
  if (!encoded || !sig) return null;

  try {
    if (!secureEqual(sig, signStatePayload(encoded))) return null;
    const p = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as Partial<GmailOAuthState>;
    const ok =
      typeof p?.nonce === "string" &&
      Boolean(p.nonce) &&
      typeof p.userId === "string" &&
      Boolean(p.userId) &&
      typeof p.returnTo === "string" &&
      typeof p.exp === "number" &&
      Number.isFinite(p.exp) &&
      p.exp > now &&
      secureEqual(p.userId, expectedUserId) &&
      secureEqual(p.nonce, stateParam);
    return ok ? { nonce: p.nonce!, userId: p.userId!, returnTo: safeGmailReturnTo(p.returnTo), exp: p.exp! } : null;
  } catch {
    return null;
  }
}

export const gmailRedirectUri = () => `${appOrigin()}/api/integrations/gmail/callback`;

/** Builds the incremental Google OAuth authorization URL for read-only Gmail access. */
export function buildGmailAuthUrl(state: string): string {
  const creds = googleCreds();
  if (!creds) throw new GmailOAuthError("Google OAuth is not configured.");
  const url = new URL(gmailOAuthAuthUrl());
  const params = {
    client_id: creds.clientId,
    redirect_uri: gmailRedirectUri(),
    response_type: "code",
    scope: GMAIL_READONLY_SCOPE,
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  };
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.toString();
}

async function postTokenForm(
  extraParams: Record<string, string>,
  onError: (status: number, errCode: string | null) => never,
): Promise<GmailTokenResponse> {
  const creds = googleCreds();
  if (!creds) throw new GmailOAuthError("Google OAuth is not configured.");
  const res = await fetch(gmailOAuthTokenUrl(), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...extraParams, client_id: creds.clientId, client_secret: creds.clientSecret }),
    signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
  });
  const payload: unknown = await res.json().catch(() => null);
  const rec = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;
  if (!res.ok) onError(res.status, typeof rec?.error === "string" ? rec.error : null);
  if (!rec || typeof rec.access_token !== "string" || !rec.access_token)
    throw new GmailOAuthError(!rec ? "Unexpected token response." : "Token response did not include an access token.");
  return {
    accessToken: rec.access_token,
    refreshToken: typeof rec.refresh_token === "string" && rec.refresh_token ? rec.refresh_token : null,
    expiresIn:
      typeof rec.expires_in === "number" && Number.isFinite(rec.expires_in) && rec.expires_in > 0
        ? rec.expires_in
        : 3600,
    scope: typeof rec.scope === "string" ? rec.scope : undefined,
  };
}

/** Exchanges an OAuth authorization code for access and refresh tokens. */
export const exchangeGmailCode = (code: string) =>
  postTokenForm({ code, redirect_uri: gmailRedirectUri(), grant_type: "authorization_code" }, (status) => {
    throw new GmailOAuthError(`Google token exchange failed (${status}).`);
  });

/** Refreshes an access token using a stored refresh token. Throws `GmailExpiredError` on `invalid_grant` / `401`. */
export const refreshGmailToken = (refreshToken: string) =>
  postTokenForm({ refresh_token: refreshToken, grant_type: "refresh_token" }, (status, errCode) => {
    if (status === 401 || errCode === "invalid_grant") throw new GmailExpiredError();
    throw new GmailOAuthError(`Google token refresh failed (${status}).`);
  });

/** Best-effort token revocation with Google; never throws or logs tokens. */
export async function revokeGmailToken(token: string): Promise<boolean> {
  if (!token) return false;
  try {
    const res = await fetch(gmailOAuthRevokeUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }),
      signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
    });
    return res.ok;
  } catch {
    return false;
  }
}
