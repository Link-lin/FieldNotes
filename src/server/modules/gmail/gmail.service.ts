import "server-only";
import type { Kysely } from "kysely";
import type { DB } from "@/server/core/db/schema";
import type { GmailConnectionState, GmailStatusDTO } from "@/shared/dto";
import { decryptToken, encryptToken } from "./crypto";
import {
  deleteGmailConnection,
  findGmailConnection,
  markGmailConnectionExpired,
  touchGmailLastUsed,
  updateGmailAccessToken,
  upsertGmailConnection,
} from "./gmail.repository";
import {
  exchangeGmailCode,
  gmailApiBaseUrl,
  GmailExpiredError,
  gmailOAuthConfigured,
  GmailOAuthError,
  refreshGmailToken,
  revokeGmailToken,
} from "./oauth";
import { extractPdfText, MAX_PDF_EXTRACT_BYTES, MAX_PDF_TEXT_CHARS } from "./pdf-text";
import {
  decodeHtmlEntities,
  extractPdfAttachmentTargets,
  extractPlainText,
  scrubSensitiveText,
  type GmailHeader,
  type GmailMessagePart,
  type GmailPdfAttachment,
} from "./scrub";

export { GmailExpiredError, GmailOAuthError };

const GMAIL_API_TIMEOUT_MS = 15_000;
const REFRESH_BUFFER_MS = 60_000;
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

export type { GmailConnectionState, GmailStatusDTO };

export type GmailMessageSummary = {
  messageId: string;
  subject: string;
  sender: string;
  date: string;
  snippet: string;
};

export type GmailMessageDetail = {
  messageId: string;
  subject: string;
  sender: string;
  date: string;
  body: string;
  pdfAttachments: GmailPdfAttachment[];
};

const MAX_SUBJECT_CHARS = 300;
const MAX_SENDER_CHARS = 200;
const MAX_DATE_CHARS = 100;
const MAX_SNIPPET_CHARS = 500;
const MAX_COMBINED_PDF_TEXT_CHARS = 6_000;

function readHeader(headers: GmailHeader[] | undefined, name: string): string {
  if (!headers) return "";
  const target = name.toLowerCase();
  for (const h of headers) {
    if (h.name?.toLowerCase() === target && typeof h.value === "string") return h.value.trim();
  }
  return "";
}

function scrubAndClamp(raw: string, maxChars: number): string {
  if (!raw) return "";
  return scrubSensitiveText(raw).slice(0, maxChars).trim();
}

/** GMAIL-1: returns the caller's Gmail connection status for `/settings` and AI Planner controls. */
export async function getGmailStatus(db: Kysely<DB>, userId: string): Promise<GmailStatusDTO> {
  const available = gmailOAuthConfigured();
  const row = await findGmailConnection(db, userId);
  if (!row) {
    return { available, status: "disconnected", email: null, connectedAt: null, lastUsedAt: null };
  }
  return {
    available,
    status: row.status === "expired" ? "expired" : "connected",
    email: row.gmail_email,
    connectedAt: row.connected_at.toISOString(),
    lastUsedAt: row.last_used_at ? row.last_used_at.toISOString() : null,
  };
}

/**
 * GMAIL-1, GMAIL-2: exchanges the OAuth callback code, fetches the user's Gmail address,
 * encrypts access and refresh tokens with AES-256-GCM, and upserts `user_gmail_connections`.
 */
export async function connectGmailFromCallback(
  db: Kysely<DB>,
  userId: string,
  code: string,
): Promise<{ email: string }> {
  const tokens = await exchangeGmailCode(code);
  const profileRes = await fetch(`${gmailApiBaseUrl()}/users/me/profile`, {
    headers: { Authorization: `Bearer ${tokens.accessToken}` },
    signal: AbortSignal.timeout(GMAIL_API_TIMEOUT_MS),
  });
  if (!profileRes.ok) {
    throw new GmailApiError(`Failed to load Gmail profile (${profileRes.status}).`);
  }
  const profile = (await profileRes.json()) as { emailAddress?: unknown };
  const emailAddress = typeof profile.emailAddress === "string" ? profile.emailAddress.trim() : "";
  if (emailAddress.length < 3 || emailAddress.length > 320) {
    throw new GmailApiError("Gmail profile did not return a valid email address.");
  }

  let refreshTokenEnc: string;
  if (tokens.refreshToken) {
    refreshTokenEnc = encryptToken(tokens.refreshToken);
  } else {
    const existing = await findGmailConnection(db, userId);
    if (existing && existing.gmail_email.toLowerCase() === emailAddress.toLowerCase() && existing.refresh_token_enc) {
      refreshTokenEnc = existing.refresh_token_enc;
    } else {
      throw new GmailOAuthError("Google did not return a refresh token. Please reconnect and grant consent.");
    }
  }

  const accessTokenEnc = encryptToken(tokens.accessToken);
  const now = new Date();
  const accessExpiresAt = new Date(now.getTime() + Math.max(60, tokens.expiresIn) * 1000);
  await upsertGmailConnection(db, {
    userId,
    gmailEmail: emailAddress,
    accessTokenEnc,
    refreshTokenEnc,
    accessExpiresAt,
    connectedAt: now,
  });
  return { email: emailAddress };
}

/** Best-effort Google token revocation from an encrypted connection row; never throws. */
export async function revokeGmailTokensBestEffort(
  row: { access_token_enc: string; refresh_token_enc: string } | null | undefined,
): Promise<void> {
  if (!row) return;
  let tokenToRevoke: string | null = null;
  try {
    if (row.refresh_token_enc) tokenToRevoke = decryptToken(row.refresh_token_enc);
  } catch {
    tokenToRevoke = null;
  }
  if (!tokenToRevoke && row.access_token_enc) {
    try {
      tokenToRevoke = decryptToken(row.access_token_enc);
    } catch {
      tokenToRevoke = null;
    }
  }
  if (tokenToRevoke) {
    try {
      await revokeGmailToken(tokenToRevoke);
    } catch {
      // Best-effort revocation must never block disconnect or account deletion.
    }
  }
}

/** GMAIL-1, GMAIL-2: revokes stored tokens best-effort with Google and removes the DB row. */
export async function disconnectGmail(db: Kysely<DB>, userId: string): Promise<void> {
  const existing = await findGmailConnection(db, userId);
  await revokeGmailTokensBestEffort(existing);
  await deleteGmailConnection(db, userId);
}

async function forceRefreshAccessToken(db: Kysely<DB>, userId: string, refreshTokenEnc: string): Promise<string> {
  let refreshToken: string;
  try {
    refreshToken = decryptToken(refreshTokenEnc);
  } catch {
    await markGmailConnectionExpired(db, userId);
    throw new GmailExpiredError();
  }
  try {
    const refreshed = await refreshGmailToken(refreshToken);
    const accessTokenEnc = encryptToken(refreshed.accessToken);
    const nextRefreshEnc = refreshed.refreshToken ? encryptToken(refreshed.refreshToken) : undefined;
    const accessExpiresAt = new Date(Date.now() + Math.max(60, refreshed.expiresIn) * 1000);
    await updateGmailAccessToken(db, userId, {
      accessTokenEnc,
      accessExpiresAt,
      refreshTokenEnc: nextRefreshEnc,
    });
    return refreshed.accessToken;
  } catch (err) {
    if (err instanceof GmailExpiredError) {
      await markGmailConnectionExpired(db, userId);
    }
    throw err;
  }
}

type GmailTokenSession = {
  accessToken: string;
  refreshTokenEnc: string;
  refreshed: boolean;
  inflightRefresh?: Promise<string>;
};

async function resolveAccessToken(db: Kysely<DB>, userId: string): Promise<GmailTokenSession> {
  const row = await findGmailConnection(db, userId);
  if (!row) throw new GmailNotConnectedError();
  if (row.status === "expired") throw new GmailExpiredError();

  const needsRefresh = !row.access_token_enc || row.access_expires_at.getTime() <= Date.now() + REFRESH_BUFFER_MS;
  if (!needsRefresh) {
    try {
      return {
        accessToken: decryptToken(row.access_token_enc),
        refreshTokenEnc: row.refresh_token_enc,
        refreshed: false,
      };
    } catch {
      // Fall through to refresh if the cached access token cannot be decrypted.
    }
  }
  const accessToken = await forceRefreshAccessToken(db, userId, row.refresh_token_enc);
  return { accessToken, refreshTokenEnc: row.refresh_token_enc, refreshed: true };
}

async function refreshTokenOnce(db: Kysely<DB>, userId: string, tokenSession: GmailTokenSession): Promise<string> {
  if (!tokenSession.inflightRefresh) {
    tokenSession.inflightRefresh = forceRefreshAccessToken(db, userId, tokenSession.refreshTokenEnc).then(
      (nextToken) => {
        tokenSession.accessToken = nextToken;
        tokenSession.refreshed = true;
        return nextToken;
      },
    );
  }
  return tokenSession.inflightRefresh;
}

async function gmailApiGet<T>(
  db: Kysely<DB>,
  userId: string,
  path: string,
  sharedSession?: GmailTokenSession,
): Promise<T> {
  const tokenSession = sharedSession ?? (await resolveAccessToken(db, userId));
  const url = `${gmailApiBaseUrl()}${path}`;

  let res = await fetch(url, {
    headers: { Authorization: `Bearer ${tokenSession.accessToken}` },
    signal: AbortSignal.timeout(GMAIL_API_TIMEOUT_MS),
  });

  if (res.status === 401 && !tokenSession.refreshed) {
    const nextToken = await refreshTokenOnce(db, userId, tokenSession);
    res = await fetch(url, {
      headers: { Authorization: `Bearer ${nextToken}` },
      signal: AbortSignal.timeout(GMAIL_API_TIMEOUT_MS),
    });
  }

  if (res.status === 401) {
    await markGmailConnectionExpired(db, userId);
    throw new GmailExpiredError();
  }
  if (!res.ok) {
    throw new GmailApiError(`Gmail API returned ${res.status}.`);
  }
  return (await res.json()) as T;
}

type GmailListResponse = {
  messages?: Array<{ id?: unknown }>;
};

type GmailMetadataResponse = {
  id?: unknown;
  snippet?: unknown;
  payload?: { headers?: GmailHeader[] };
};

type GmailFullMessageResponse = {
  id?: unknown;
  snippet?: unknown;
  payload?: GmailMessagePart;
};

/**
 * GMAIL-3: searches the caller's Gmail inbox for booking messages and returns verified metadata headers + snippets.
 * Scoped strictly to `userId` and bounded to 1–15 results.
 */
export async function searchGmailBookings(
  db: Kysely<DB>,
  userId: string,
  options: { query: string; maxResults?: number },
): Promise<{ messages: GmailMessageSummary[] }> {
  const maxResults = Math.min(15, Math.max(1, Math.floor(options.maxResults ?? 10)));
  const params = new URLSearchParams({
    q: options.query,
    maxResults: String(maxResults),
  });

  // Resolve/refresh the access token once up front so concurrent metadata fetches share it cleanly.
  const tokenSession = await resolveAccessToken(db, userId);
  const list = await gmailApiGet<GmailListResponse>(
    db,
    userId,
    `/users/me/messages?${params.toString()}`,
    tokenSession,
  );
  const ids = (list.messages ?? [])
    .map((m) => (typeof m.id === "string" ? m.id : ""))
    .filter((id) => MESSAGE_ID_RE.test(id))
    .slice(0, maxResults);

  const details = await Promise.all(
    ids.map(async (id): Promise<GmailMessageSummary> => {
      const meta = await gmailApiGet<GmailMetadataResponse>(
        db,
        userId,
        `/users/me/messages/${id}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date`,
        tokenSession,
      );
      const headers = meta.payload?.headers;
      const rawSnippet = typeof meta.snippet === "string" ? decodeHtmlEntities(meta.snippet).trim() : "";
      return {
        messageId: id,
        subject: scrubAndClamp(readHeader(headers, "Subject"), MAX_SUBJECT_CHARS),
        sender: scrubAndClamp(readHeader(headers, "From"), MAX_SENDER_CHARS),
        date: scrubAndClamp(readHeader(headers, "Date"), MAX_DATE_CHARS),
        snippet: scrubAndClamp(rawSnippet, MAX_SNIPPET_CHARS),
      };
    }),
  );

  await touchGmailLastUsed(db, userId, new Date());
  return { messages: details };
}

function decodeBase64UrlBytes(data: string): Buffer {
  return Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

/**
 * GMAIL-3, GMAIL-5, GMAIL-7: fetches a single Gmail message by ID, extracts plain text,
 * fetches & extracts in-memory text from up to 3 eligible PDF attachments (<= 2 MB each),
 * scrubs sensitive payment/ID PII from headers, body, and PDF text, and returns verified metadata + text.
 */
export async function readGmailMessage(db: Kysely<DB>, userId: string, messageId: string): Promise<GmailMessageDetail> {
  if (!MESSAGE_ID_RE.test(messageId)) {
    throw new GmailApiError("Invalid Gmail message ID.");
  }
  const tokenSession = await resolveAccessToken(db, userId);
  const data = await gmailApiGet<GmailFullMessageResponse>(
    db,
    userId,
    `/users/me/messages/${messageId}?format=full`,
    tokenSession,
  );
  const headers = data.payload?.headers;
  const extracted = extractPlainText(data.payload);
  const rawBody = extracted || (typeof data.snippet === "string" ? decodeHtmlEntities(data.snippet).trim() : "");
  const body = scrubSensitiveText(rawBody);
  const { attachments: pdfAttachments, targets } = extractPdfAttachmentTargets(data.payload, MAX_PDF_EXTRACT_BYTES);

  let remainingChars = MAX_COMBINED_PDF_TEXT_CHARS;
  for (const target of targets) {
    if (remainingChars <= 0) break;
    try {
      let pdfBytes: Buffer | null = null;
      if (target.inlineData) {
        pdfBytes = decodeBase64UrlBytes(target.inlineData);
      } else if (target.attachmentId) {
        const att = await gmailApiGet<{ data?: unknown }>(
          db,
          userId,
          `/users/me/messages/${messageId}/attachments/${target.attachmentId}`,
          tokenSession,
        );
        if (typeof att?.data === "string" && att.data.length > 0) {
          pdfBytes = decodeBase64UrlBytes(att.data);
        }
      }
      if (!pdfBytes || pdfBytes.byteLength === 0 || pdfBytes.byteLength > MAX_PDF_EXTRACT_BYTES) {
        continue;
      }
      const rawText = extractPdfText(pdfBytes, { maxChars: MAX_PDF_TEXT_CHARS + 200 });
      if (!rawText) continue;
      const scrubbed = scrubSensitiveText(rawText).trim();
      if (!scrubbed) continue;
      const cap = Math.min(MAX_PDF_TEXT_CHARS, remainingChars);
      const clamped = scrubbed.length <= cap ? scrubbed : scrubbed.slice(0, cap).trimEnd();
      if (clamped) {
        pdfAttachments[target.index]!.extractedText = clamped;
        remainingChars -= clamped.length;
      }
    } catch {
      // A failed attachment fetch/decode/parse must never fail readGmailMessage.
    }
  }

  await touchGmailLastUsed(db, userId, new Date());
  return {
    messageId,
    subject: scrubAndClamp(readHeader(headers, "Subject"), MAX_SUBJECT_CHARS),
    sender: scrubAndClamp(readHeader(headers, "From"), MAX_SENDER_CHARS),
    date: scrubAndClamp(readHeader(headers, "Date"), MAX_DATE_CHARS),
    body,
    pdfAttachments,
  };
}
