import "server-only";
import type { Kysely } from "kysely";
import type { DB } from "@/server/core/db/schema";
import type { GmailConnectionState, GmailStatusDTO } from "@/shared/dto";
import { decryptToken, encryptToken } from "./crypto";
import * as repo from "./gmail.repository";
import * as oauth from "./oauth";
import { GmailExpiredError, GmailOAuthError } from "./oauth";
import { extractPdfText, MAX_PDF_EXTRACT_BYTES, MAX_PDF_TEXT_CHARS } from "./pdf-text";
import * as scrub from "./scrub";

export { GmailExpiredError, GmailOAuthError };
export type { GmailConnectionState, GmailStatusDTO };

const GMAIL_API_TIMEOUT_MS = 15_000;
const REFRESH_BUFFER_MS = 60_000;
const MAX_COMBINED_PDF_CHARS = 6_000;
export const MESSAGE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export class GmailNotConnectedError extends Error {
  readonly code = "gmail_not_connected";
  constructor(message = "Gmail is not connected for this account.") {
    super(message);
    this.name = "GmailNotConnectedError";
  }
}

export class GmailApiError extends Error {
  readonly code = "gmail_api_error";
  constructor(message = "Gmail API request failed.") {
    super(message);
    this.name = "GmailApiError";
  }
}

export type GmailMessageSummary = { messageId: string; subject: string; sender: string; date: string; snippet: string };
export type GmailMessageDetail = {
  messageId: string;
  subject: string;
  sender: string;
  date: string;
  body: string;
  pdfAttachments: scrub.GmailPdfAttachment[];
};

const clampScrub = (raw: string, maxChars: number) =>
  raw ? scrub.scrubSensitiveText(raw).slice(0, maxChars).trim() : "";
const scrubHeadersMeta = (headers: scrub.GmailHeader[] | undefined) => {
  const get = (n: string) =>
    headers?.find((h) => h.name?.toLowerCase() === n && typeof h.value === "string")?.value?.trim() ?? "";
  return {
    subject: clampScrub(get("subject"), 300),
    sender: clampScrub(get("from"), 200),
    date: clampScrub(get("date"), 100),
  };
};
const expiryFromSecs = (secs: number) => new Date(Date.now() + Math.max(60, secs) * 1000);

/** GMAIL-1: returns the caller's Gmail connection status for `/settings` and AI Planner controls. */
export async function getGmailStatus(db: Kysely<DB>, userId: string): Promise<GmailStatusDTO> {
  const [available, row] = [oauth.gmailOAuthConfigured(), await repo.findGmailConnection(db, userId)];
  return !row
    ? { available, status: "disconnected", email: null, connectedAt: null, lastUsedAt: null }
    : {
        available,
        status: row.status === "expired" ? "expired" : "connected",
        email: row.gmail_email,
        connectedAt: row.connected_at.toISOString(),
        lastUsedAt: row.last_used_at?.toISOString() ?? null,
      };
}

/** GMAIL-1, GMAIL-2: exchanges OAuth callback code, fetches email, encrypts tokens, and upserts connection. */
export async function connectGmailFromCallback(db: Kysely<DB>, userId: string, code: string) {
  const tokens = await oauth.exchangeGmailCode(code);
  const res = await fetch(`${oauth.gmailApiBaseUrl()}/users/me/profile`, {
    headers: { Authorization: `Bearer ${tokens.accessToken}` },
    signal: AbortSignal.timeout(GMAIL_API_TIMEOUT_MS),
  });
  if (!res.ok) throw new GmailApiError(`Failed to load Gmail profile (${res.status}).`);
  const profile = (await res.json()) as { emailAddress?: unknown };
  const email = typeof profile.emailAddress === "string" ? profile.emailAddress.trim() : "";
  if (email.length < 3 || email.length > 320)
    throw new GmailApiError("Gmail profile did not return a valid email address.");

  let refreshTokenEnc = tokens.refreshToken ? encryptToken(tokens.refreshToken) : "";
  if (!refreshTokenEnc) {
    const existing = await repo.findGmailConnection(db, userId);
    if (existing?.gmail_email.toLowerCase() === email.toLowerCase() && existing.refresh_token_enc)
      refreshTokenEnc = existing.refresh_token_enc;
    else throw new GmailOAuthError("Google did not return a refresh token. Please reconnect and grant consent.");
  }

  const now = new Date();
  await repo.upsertGmailConnection(db, {
    userId,
    gmailEmail: email,
    accessTokenEnc: encryptToken(tokens.accessToken),
    refreshTokenEnc,
    accessExpiresAt: expiryFromSecs(tokens.expiresIn),
    connectedAt: now,
  });
  return { email };
}

/** Best-effort Google token revocation from an encrypted connection row; never throws. */
export async function revokeGmailTokensBestEffort(
  row: { access_token_enc: string; refresh_token_enc: string } | null | undefined,
) {
  for (const enc of row ? [row.refresh_token_enc, row.access_token_enc] : []) {
    if (!enc) continue;
    try {
      await oauth.revokeGmailToken(decryptToken(enc)).catch(() => {});
      return;
    } catch {}
  }
}

/** GMAIL-1, GMAIL-2: revokes stored tokens best-effort with Google and removes the DB row. */
export const disconnectGmail = async (db: Kysely<DB>, userId: string): Promise<void> => {
  await revokeGmailTokensBestEffort(await repo.findGmailConnection(db, userId));
  await repo.deleteGmailConnection(db, userId);
};

async function forceRefreshAccessToken(db: Kysely<DB>, userId: string, refreshTokenEnc: string): Promise<string> {
  let refreshToken: string;
  try {
    refreshToken = decryptToken(refreshTokenEnc);
  } catch {
    await repo.markGmailConnectionExpired(db, userId);
    throw new GmailExpiredError();
  }
  try {
    const refreshed = await oauth.refreshGmailToken(refreshToken);
    await repo.updateGmailAccessToken(db, userId, {
      accessTokenEnc: encryptToken(refreshed.accessToken),
      accessExpiresAt: expiryFromSecs(refreshed.expiresIn),
      refreshTokenEnc: refreshed.refreshToken ? encryptToken(refreshed.refreshToken) : undefined,
    });
    return refreshed.accessToken;
  } catch (err) {
    if (err instanceof GmailExpiredError) await repo.markGmailConnectionExpired(db, userId);
    throw err;
  }
}

type TokenSession = {
  accessToken: string;
  refreshTokenEnc: string;
  refreshed: boolean;
  inflightRefresh?: Promise<string>;
};

async function resolveAccessToken(db: Kysely<DB>, userId: string): Promise<TokenSession> {
  const row = await repo.findGmailConnection(db, userId);
  if (!row) throw new GmailNotConnectedError();
  if (row.status === "expired") throw new GmailExpiredError();
  if (row.access_token_enc && row.access_expires_at.getTime() > Date.now() + REFRESH_BUFFER_MS) {
    try {
      return {
        accessToken: decryptToken(row.access_token_enc),
        refreshTokenEnc: row.refresh_token_enc,
        refreshed: false,
      };
    } catch {
      // Fall through to refresh.
    }
  }
  return {
    accessToken: await forceRefreshAccessToken(db, userId, row.refresh_token_enc),
    refreshTokenEnc: row.refresh_token_enc,
    refreshed: true,
  };
}

async function gmailApiGet<T>(db: Kysely<DB>, userId: string, path: string, session: TokenSession): Promise<T> {
  const callApi = (tok: string) =>
    fetch(`${oauth.gmailApiBaseUrl()}${path}`, {
      headers: { Authorization: `Bearer ${tok}` },
      signal: AbortSignal.timeout(GMAIL_API_TIMEOUT_MS),
    });
  let res = await callApi(session.accessToken);
  if (res.status === 401 && !session.refreshed) {
    session.inflightRefresh ??= forceRefreshAccessToken(db, userId, session.refreshTokenEnc).then(
      (next) => ((session.accessToken = next), (session.refreshed = true), next),
    );
    res = await callApi(await session.inflightRefresh);
  }
  if (res.status === 401) {
    await repo.markGmailConnectionExpired(db, userId);
    throw new GmailExpiredError();
  }
  if (!res.ok) throw new GmailApiError(`Gmail API returned ${res.status}.`);
  return (await res.json()) as T;
}

/** GMAIL-3: searches the caller's Gmail inbox for booking messages and returns scrubbed metadata + snippets. */
export async function searchGmailBookings(
  db: Kysely<DB>,
  userId: string,
  options: { query: string; maxResults?: number },
) {
  const maxResults = Math.min(15, Math.max(1, Math.floor(options.maxResults ?? 10)));
  const session = await resolveAccessToken(db, userId);
  const get = <T>(p: string) => gmailApiGet<T>(db, userId, p, session);
  const q = new URLSearchParams({ q: options.query, maxResults: String(maxResults) });
  const list = await get<{ messages?: Array<{ id?: unknown }> }>(`/users/me/messages?${q}`);
  const ids = (list.messages ?? [])
    .map((m) => (typeof m.id === "string" ? m.id : ""))
    .filter((id) => MESSAGE_ID_RE.test(id))
    .slice(0, maxResults);
  const messages = await Promise.all(
    ids.map(async (id): Promise<GmailMessageSummary> => {
      const meta = await get<{ snippet?: unknown; payload?: { headers?: scrub.GmailHeader[] } }>(
        `/users/me/messages/${id}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date`,
      );
      const rawSnippet = typeof meta.snippet === "string" ? scrub.decodeHtmlEntities(meta.snippet).trim() : "";
      return { messageId: id, ...scrubHeadersMeta(meta.payload?.headers), snippet: clampScrub(rawSnippet, 500) };
    }),
  );
  await repo.touchGmailLastUsed(db, userId, new Date());
  return { messages };
}

const decodeBase64Url = (d: string) => Buffer.from(d.replace(/-/g, "+").replace(/_/g, "/"), "base64");

/** GMAIL-3, GMAIL-5, GMAIL-7: fetches a Gmail message, extracts plain text & PDF attachments, and scrubs PII. */
export async function readGmailMessage(db: Kysely<DB>, userId: string, messageId: string): Promise<GmailMessageDetail> {
  if (!MESSAGE_ID_RE.test(messageId)) throw new GmailApiError("Invalid Gmail message ID.");
  const session = await resolveAccessToken(db, userId);
  const get = <T>(p: string) => gmailApiGet<T>(db, userId, p, session);
  const data = await get<{ snippet?: unknown; payload?: scrub.GmailMessagePart }>(
    `/users/me/messages/${messageId}?format=full`,
  );
  const rawBody =
    scrub.extractPlainText(data.payload) ||
    (typeof data.snippet === "string" ? scrub.decodeHtmlEntities(data.snippet).trim() : "");
  const { attachments: pdfAttachments, targets } = scrub.extractPdfAttachmentTargets(
    data.payload,
    MAX_PDF_EXTRACT_BYTES,
  );

  let remaining = MAX_COMBINED_PDF_CHARS;
  for (const target of targets) {
    if (remaining <= 0) break;
    try {
      const att =
        !target.inlineData && target.attachmentId
          ? await get<{ data?: unknown }>(`/users/me/messages/${messageId}/attachments/${target.attachmentId}`)
          : null;
      const b64 = target.inlineData ?? (typeof att?.data === "string" ? att.data : "");
      const pdfBytes = b64 ? decodeBase64Url(b64) : null;
      if (!pdfBytes?.byteLength || pdfBytes.byteLength > MAX_PDF_EXTRACT_BYTES) continue;
      const scrubbed = scrub
        .scrubSensitiveText(extractPdfText(pdfBytes, { maxChars: MAX_PDF_TEXT_CHARS + 200 }))
        .trim();
      const cap = Math.min(MAX_PDF_TEXT_CHARS, remaining);
      const clamped = scrubbed.length <= cap ? scrubbed : scrubbed.slice(0, cap).trimEnd();
      if (clamped) {
        pdfAttachments[target.index]!.extractedText = clamped;
        remaining -= clamped.length;
      }
    } catch {
      // Failed attachment fetch/parse must never fail readGmailMessage.
    }
  }

  await repo.touchGmailLastUsed(db, userId, new Date());
  return {
    messageId,
    ...scrubHeadersMeta(data.payload?.headers),
    body: scrub.scrubSensitiveText(rawBody),
    pdfAttachments,
  };
}
