import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sql, type Kysely } from "kysely";
import * as m0016 from "../../db/migrations/0016_gmail_connections";
import type { Actor } from "@/server/auth/actor";
import { deleteAccount } from "@/server/modules/account/account.service";
import {
  getGmailStatus,
  GmailExpiredError,
  readGmailMessage,
  searchGmailBookings,
} from "@/server/modules/gmail/gmail.service";
import { makeActor, reset, testDb } from "./helpers";

const session = vi.hoisted(() => ({ actor: null as Actor | null }));
vi.mock("@/server/auth/session", async () => {
  const { HttpError } = await import("@/server/core/http/errors");
  return {
    currentActor: async () => session.actor,
    requireActor: async () => {
      if (!session.actor) throw new HttpError(401, "unauthenticated", "Sign in to continue.");
      return session.actor;
    },
  };
});

const connectRoute = await import("@/app/api/integrations/gmail/connect/route");
const callbackRoute = await import("@/app/api/integrations/gmail/callback/route");
const disconnectRoute = await import("@/app/api/integrations/gmail/route");

const ORIGIN = "http://localhost:3000";
const b64url = (text: string) => Buffer.from(text, "utf8").toString("base64url");

type MockState = {
  profileEmail: string;
  validAccessToken: string;
  nextAccessToken: string;
  refreshMode: "ok" | "invalid_grant";
  revokeMode: "ok" | "fail";
  revokedTokens: string[];
  refreshCalls: number;
  lastSearchUrl: string | null;
};

let server: Server;
let mockOrigin = "";
let mock: MockState;

function resetMockState() {
  mock = {
    profileEmail: "traveler@gmail.com",
    validAccessToken: "ya29.initial-access-token",
    nextAccessToken: "ya29.refreshed-access-token",
    refreshMode: "ok",
    revokeMode: "ok",
    revokedTokens: [],
    refreshCalls: 0,
    lastSearchUrl: null,
  };
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

async function tableExists(name: string): Promise<boolean> {
  const row = await sql<{ exists: boolean }>`
    select exists (
      select 1 from information_schema.tables where table_schema = 'public' and table_name = ${name}
    ) as exists
  `.execute(testDb());
  return row.rows[0]?.exists === true;
}

function extractCookiePair(setCookie: string | null): string {
  if (!setCookie) throw new Error("Expected Set-Cookie header");
  return setCookie.split(";")[0]!;
}

beforeAll(async () => {
  resetMockState();
  server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", mockOrigin || "http://127.0.0.1");

    if (req.method === "POST" && url.pathname === "/token") {
      const form = new URLSearchParams(await readBody(req));
      const grantType = form.get("grant_type");
      if (grantType === "authorization_code") {
        if (form.get("code") !== "valid-auth-code") {
          sendJson(res, 400, { error: "invalid_grant" });
          return;
        }
        sendJson(res, 200, {
          access_token: mock.validAccessToken,
          refresh_token: "1//mock-refresh-token-secret",
          expires_in: 3600,
          scope: "https://www.googleapis.com/auth/gmail.readonly",
        });
        return;
      }
      if (grantType === "refresh_token") {
        mock.refreshCalls += 1;
        if (mock.refreshMode === "invalid_grant") {
          sendJson(res, 400, { error: "invalid_grant", error_description: "Token has been expired or revoked." });
          return;
        }
        mock.validAccessToken = mock.nextAccessToken;
        sendJson(res, 200, {
          access_token: mock.nextAccessToken,
          expires_in: 3600,
        });
        return;
      }
      sendJson(res, 400, { error: "unsupported_grant_type" });
      return;
    }

    if (req.method === "POST" && url.pathname === "/revoke") {
      const form = new URLSearchParams(await readBody(req));
      const tok = form.get("token");
      if (tok) mock.revokedTokens.push(tok);
      if (mock.revokeMode === "fail") {
        res.writeHead(500);
        res.end("upstream error");
        return;
      }
      res.writeHead(200);
      res.end("");
      return;
    }

    // All Gmail API endpoints require the current valid Bearer token
    const auth = req.headers.authorization;
    if (auth !== `Bearer ${mock.validAccessToken}`) {
      sendJson(res, 401, { error: { code: 401, message: "Invalid Credentials" } });
      return;
    }

    if (req.method === "GET" && url.pathname === "/gmail/v1/users/me/profile") {
      sendJson(res, 200, { emailAddress: mock.profileEmail });
      return;
    }

    if (req.method === "GET" && url.pathname === "/gmail/v1/users/me/messages") {
      mock.lastSearchUrl = url.pathname + url.search;
      sendJson(res, 200, {
        messages: [{ id: "msg_flight_1" }, { id: "msg_hotel_2" }],
      });
      return;
    }

    if (req.method === "GET" && url.pathname === "/gmail/v1/users/me/messages/msg_flight_1") {
      const format = url.searchParams.get("format");
      if (format === "metadata") {
        sendJson(res, 200, {
          id: "msg_flight_1",
          snippet: "You&#39;re booked on NH7 &amp; confirmed (H8K2QP)",
          payload: {
            headers: [
              { name: "Subject", value: "ANA Flight NH7 Confirmation" },
              { name: "From", value: "ANA Reservations <confirm@ana.co.jp>" },
              { name: "Date", value: "Tue, 10 Nov 2026 09:15:00 -0800" },
            ],
          },
        });
        return;
      }
      sendJson(res, 200, {
        id: "msg_flight_1",
        snippet: "Flight confirmation",
        payload: {
          mimeType: "multipart/mixed",
          headers: [
            { name: "Subject", value: "ANA Flight NH7 Confirmation" },
            { name: "From", value: "ANA Reservations <confirm@ana.co.jp>" },
            { name: "Date", value: "Tue, 10 Nov 2026 09:15:00 -0800" },
          ],
          parts: [
            {
              mimeType: "text/html",
              body: {
                data: b64url(
                  "<html><body><p>Confirmation: H8K2QP</p><p>Card: 4532-0151-1283-0366</p><p>Passport No: A12345678</p><p>SSN: 123-45-6789</p></body></html>",
                ),
              },
            },
            {
              mimeType: "application/pdf",
              filename: "eticket.pdf",
              body: { attachmentId: "att_1" },
            },
          ],
        },
      });
      return;
    }

    if (req.method === "GET" && url.pathname === "/gmail/v1/users/me/messages/msg_hotel_2") {
      sendJson(res, 200, {
        id: "msg_hotel_2",
        snippet: "Hotel Okura Kyoto reservation #48291042",
        payload: {
          headers: [
            { name: "Subject", value: "Hotel Okura Kyoto Booking Confirmed" },
            { name: "From", value: "reservations@okura.jp" },
            { name: "Date", value: "Wed, 11 Nov 2026 11:00:00 +0900" },
          ],
        },
      });
      return;
    }

    res.writeHead(404);
    res.end("not found");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as AddressInfo;
  mockOrigin = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
});

let userA: Actor;
let userB: Actor;

beforeEach(async () => {
  await reset();
  resetMockState();
  userA = await makeActor("owner@example.com", "Link");
  userB = await makeActor("friend@example.com", "Sam");
  session.actor = null;

  vi.stubEnv("APP_ORIGIN", ORIGIN);
  vi.stubEnv("AUTH_SECRET", "db-test-auth-secret-material-32bytes");
  vi.stubEnv("TOKEN_ENCRYPTION_KEY", "");
  vi.stubEnv("AUTH_GOOGLE_ID", "mock-google-client-id");
  vi.stubEnv("AUTH_GOOGLE_SECRET", "mock-google-client-secret");
  vi.stubEnv("GMAIL_OAUTH_AUTH_URL", `${mockOrigin}/oauth/auth`);
  vi.stubEnv("GMAIL_OAUTH_TOKEN_URL", `${mockOrigin}/token`);
  vi.stubEnv("GMAIL_OAUTH_REVOKE_URL", `${mockOrigin}/revoke`);
  vi.stubEnv("GMAIL_API_BASE_URL", `${mockOrigin}/gmail/v1`);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function connectUser(actor: Actor, returnTo = "/settings") {
  session.actor = actor;
  const start = await connectRoute.GET(
    new Request(`${ORIGIN}/api/integrations/gmail/connect?returnTo=${encodeURIComponent(returnTo)}`),
  );
  expect(start.status).toBe(302);
  const authLocation = new URL(start.headers.get("location")!);
  const state = authLocation.searchParams.get("state")!;
  const cookie = extractCookiePair(start.headers.get("set-cookie"));

  const cb = await callbackRoute.GET(
    new Request(`${ORIGIN}/api/integrations/gmail/callback?code=valid-auth-code&state=${encodeURIComponent(state)}`, {
      headers: { cookie },
    }),
  );
  return { start, cb, authLocation, state, cookie };
}

describe("0016_gmail_connections migration", () => {
  it("supports clean down() and up() and enforces constraints & cascade delete on User", async () => {
    const rawDb = testDb() as unknown as Kysely<unknown>;
    expect(await tableExists("user_gmail_connections")).toBe(true);

    await m0016.down(rawDb);
    try {
      expect(await tableExists("user_gmail_connections")).toBe(false);
    } finally {
      await m0016.up(rawDb);
    }
    expect(await tableExists("user_gmail_connections")).toBe(true);

    // Invalid status rejected
    await expect(
      sql`insert into user_gmail_connections (user_id, gmail_email, access_token_enc, refresh_token_enc, access_expires_at, status)
          values (${userA.userId}, 'a@b.com', 'v1:x', 'v1:y', now(), 'revoked')`.execute(testDb()),
    ).rejects.toMatchObject({ code: "23514" });

    // Too-short email rejected
    await expect(
      sql`insert into user_gmail_connections (user_id, gmail_email, access_token_enc, refresh_token_enc, access_expires_at)
          values (${userA.userId}, 'ab', 'v1:x', 'v1:y', now())`.execute(testDb()),
    ).rejects.toMatchObject({ code: "23514" });

    // Valid row cascades on User deletion (ACCESS-10 / GMAIL-2)
    await testDb()
      .insertInto("user_gmail_connections")
      .values({
        user_id: userA.userId,
        gmail_email: "traveler@gmail.com",
        access_token_enc: "v1:a:b:c",
        refresh_token_enc: "v1:d:e:f",
        access_expires_at: new Date(Date.now() + 3600_000),
      })
      .execute();

    await testDb().deleteFrom("User").where("id", "=", userA.userId).execute();
    const remaining = await testDb().selectFrom("user_gmail_connections").select("user_id").execute();
    expect(remaining).toEqual([]);
  });
});

describe("Gmail OAuth connect/callback/disconnect & Gmail API service", () => {
  it("degrades cleanly when Google OAuth env vars are unset and redirects unauthenticated callers", async () => {
    // Unauthenticated connect redirects to /sign-in with no-store
    const unauth = await connectRoute.GET(new Request(`${ORIGIN}/api/integrations/gmail/connect?returnTo=/settings`));
    expect(unauth.status).toBe(302);
    expect(unauth.headers.get("location")).toBe(`${ORIGIN}/sign-in?callbackUrl=%2Fsettings`);
    expect(unauth.headers.get("cache-control")).toBe("private, no-store");

    // Unconfigured Google OAuth returns available: false and 503
    vi.stubEnv("AUTH_GOOGLE_ID", "");
    vi.stubEnv("AUTH_GOOGLE_SECRET", "");
    session.actor = userA;
    expect(await getGmailStatus(testDb(), userA.userId)).toEqual({
      available: false,
      status: "disconnected",
      email: null,
      connectedAt: null,
      lastUsedAt: null,
    });
    const unconf = await connectRoute.GET(new Request(`${ORIGIN}/api/integrations/gmail/connect`));
    expect(unconf.status).toBe(503);
    expect(unconf.headers.get("cache-control")).toBe("private, no-store");
  });

  it("rejects CSRF state mismatches, cross-user callbacks, and open-redirect returnTo values", async () => {
    session.actor = userA;
    const start = await connectRoute.GET(
      new Request(`${ORIGIN}/api/integrations/gmail/connect?returnTo=https://evil.example/steal`),
    );
    expect(start.status).toBe(302);
    expect(start.headers.get("cache-control")).toBe("private, no-store");
    const setCookie = start.headers.get("set-cookie")!;
    expect(setCookie).toContain("gmail_oauth_state=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Path=/api/integrations/gmail");
    const cookie = extractCookiePair(setCookie);
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;

    // Wrong state parameter rejected
    const badState = await callbackRoute.GET(
      new Request(`${ORIGIN}/api/integrations/gmail/callback?code=valid-auth-code&state=wrong-nonce`, {
        headers: { cookie },
      }),
    );
    expect(badState.status).toBe(302);
    expect(badState.headers.get("location")).toBe(`${ORIGIN}/settings?gmail=error`);
    expect(badState.headers.get("set-cookie")).toContain("Max-Age=0");

    // Different signed-in user rejected (account binding)
    session.actor = userB;
    const wrongUser = await callbackRoute.GET(
      new Request(`${ORIGIN}/api/integrations/gmail/callback?code=valid-auth-code&state=${encodeURIComponent(state)}`, {
        headers: { cookie },
      }),
    );
    expect(wrongUser.status).toBe(302);
    expect(wrongUser.headers.get("location")).toBe(`${ORIGIN}/settings?gmail=error`);

    // User cancellation redirects to safe /settings (NOT evil.example!) with ?gmail=cancelled
    session.actor = userA;
    const cancelled = await callbackRoute.GET(
      new Request(`${ORIGIN}/api/integrations/gmail/callback?error=access_denied&state=${encodeURIComponent(state)}`, {
        headers: { cookie },
      }),
    );
    expect(cancelled.status).toBe(302);
    expect(cancelled.headers.get("location")).toBe(`${ORIGIN}/settings?gmail=cancelled`);

    // Still nothing stored in DB
    expect(await testDb().selectFrom("user_gmail_connections").selectAll().execute()).toEqual([]);
  });

  it("connects via OAuth, encrypts tokens at rest, searches and reads scrubbed messages, refreshes, expires on invalid_grant, and disconnects", async () => {
    const { start, cb, authLocation } = await connectUser(userA, "/trips/123?view=itinerary");

    // Verify OAuth authorization URL params
    expect(authLocation.origin + authLocation.pathname).toBe(`${mockOrigin}/oauth/auth`);
    expect(authLocation.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/gmail.readonly");
    expect(authLocation.searchParams.get("access_type")).toBe("offline");
    expect(authLocation.searchParams.get("prompt")).toBe("consent");
    expect(authLocation.searchParams.get("include_granted_scopes")).toBe("true");
    expect(authLocation.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/api/integrations/gmail/callback`);
    expect(start.headers.get("cache-control")).toBe("private, no-store");

    // Verify callback response
    expect(cb.status).toBe(302);
    expect(cb.headers.get("location")).toBe(`${ORIGIN}/trips/123?view=itinerary&gmail=connected`);
    expect(cb.headers.get("cache-control")).toBe("private, no-store");
    expect(cb.headers.get("set-cookie")).toContain("Max-Age=0");

    // Verify raw DB row stores ONLY AES-256-GCM ciphertext (never plaintext tokens!)
    const row = await testDb()
      .selectFrom("user_gmail_connections")
      .selectAll()
      .where("user_id", "=", userA.userId)
      .executeTakeFirstOrThrow();
    expect(row.gmail_email).toBe("traveler@gmail.com");
    expect(row.status).toBe("active");
    expect(row.access_token_enc.startsWith("v1:")).toBe(true);
    expect(row.refresh_token_enc.startsWith("v1:")).toBe(true);
    expect(row.access_token_enc).not.toContain("ya29.initial-access-token");
    expect(row.refresh_token_enc).not.toContain("1//mock-refresh-token-secret");

    // Account isolation: userA is connected, userB is disconnected
    const statusA = await getGmailStatus(testDb(), userA.userId);
    expect(statusA.available).toBe(true);
    expect(statusA.status).toBe("connected");
    expect(statusA.email).toBe("traveler@gmail.com");
    expect(statusA.lastUsedAt).toBeNull();
    expect((await getGmailStatus(testDb(), userB.userId)).status).toBe("disconnected");

    // Search Gmail bookings (maxResults clamped to 15)
    const searchRes = await searchGmailBookings(testDb(), userA.userId, { query: "Tokyo flight", maxResults: 50 });
    expect(mock.lastSearchUrl).toContain("maxResults=15");
    expect(searchRes.messages).toHaveLength(2);
    expect(searchRes.messages[0]).toEqual({
      messageId: "msg_flight_1",
      subject: "ANA Flight NH7 Confirmation",
      sender: "ANA Reservations <confirm@ana.co.jp>",
      date: "Tue, 10 Nov 2026 09:15:00 -0800",
      snippet: "You're booked on NH7 & confirmed (H8K2QP)",
    });

    // Read Gmail message: HTML stripped, PII scrubbed, confirmation code preserved, last_used_at updated
    const detail = await readGmailMessage(testDb(), userA.userId, "msg_flight_1");
    expect(detail.subject).toBe("ANA Flight NH7 Confirmation");
    expect(detail.sender).toBe("ANA Reservations <confirm@ana.co.jp>");
    expect(detail.body).toContain("Confirmation: H8K2QP");
    expect(detail.body).toContain("[redacted card]");
    expect(detail.body).toContain("passport: [redacted]");
    expect(detail.body).toContain("[redacted id]");
    expect(detail.body).not.toContain("4532-0151-1283-0366");
    expect(detail.body).not.toContain("A12345678");
    expect(detail.body).not.toContain("123-45-6789");

    // Invalid messageId rejected
    await expect(readGmailMessage(testDb(), userA.userId, "../profile")).rejects.toThrow(/Invalid Gmail message ID/);

    const afterRead = await getGmailStatus(testDb(), userA.userId);
    expect(afterRead.lastUsedAt).not.toBeNull();

    // Force near-expiry access token -> auto-refreshes transparently
    await testDb()
      .updateTable("user_gmail_connections")
      .set({ access_expires_at: new Date(Date.now() + 10_000) })
      .where("user_id", "=", userA.userId)
      .execute();

    const afterRefresh = await searchGmailBookings(testDb(), userA.userId, { query: "hotel", maxResults: 5 });
    expect(mock.refreshCalls).toBe(1);
    expect(afterRefresh.messages).toHaveLength(2);

    const refreshedRow = await testDb()
      .selectFrom("user_gmail_connections")
      .selectAll()
      .where("user_id", "=", userA.userId)
      .executeTakeFirstOrThrow();
    expect(refreshedRow.access_token_enc).not.toBe(row.access_token_enc);
    expect(refreshedRow.access_token_enc).not.toContain(mock.nextAccessToken);

    // Simulate invalid_grant (7-day Testing-mode refresh token expiry)
    mock.refreshMode = "invalid_grant";
    await testDb()
      .updateTable("user_gmail_connections")
      .set({ access_expires_at: new Date(Date.now() - 5_000) })
      .where("user_id", "=", userA.userId)
      .execute();

    await expect(searchGmailBookings(testDb(), userA.userId, { query: "flight" })).rejects.toBeInstanceOf(
      GmailExpiredError,
    );

    const expiredRow = await testDb()
      .selectFrom("user_gmail_connections")
      .selectAll()
      .where("user_id", "=", userA.userId)
      .executeTakeFirstOrThrow();
    expect(expiredRow.status).toBe("expired");
    expect(expiredRow.access_token_enc).toBe("");
    expect((await getGmailStatus(testDb(), userA.userId)).status).toBe("expired");

    // DELETE /api/integrations/gmail requires Origin & session, revokes token best-effort, deletes row
    session.actor = null;
    const unauthDel = await disconnectRoute.DELETE(
      new Request(`${ORIGIN}/api/integrations/gmail`, { method: "DELETE", headers: { origin: ORIGIN } }),
    );
    expect(unauthDel.status).toBe(401);

    session.actor = userA;
    const badOriginDel = await disconnectRoute.DELETE(
      new Request(`${ORIGIN}/api/integrations/gmail`, {
        method: "DELETE",
        headers: { origin: "https://evil.example" },
      }),
    );
    expect(badOriginDel.status).toBe(403);

    const okDel = await disconnectRoute.DELETE(
      new Request(`${ORIGIN}/api/integrations/gmail`, { method: "DELETE", headers: { origin: ORIGIN } }),
    );
    expect(okDel.status).toBe(204);
    expect(okDel.headers.get("cache-control")).toBe("private, no-store");
    expect(mock.revokedTokens).toContain("1//mock-refresh-token-secret");
    expect((await getGmailStatus(testDb(), userA.userId)).status).toBe("disconnected");

    // Reconnect and verify disconnect STILL succeeds even when Google revoke fails (500)
    mock.validAccessToken = "ya29.second-access-token";
    mock.refreshMode = "ok";
    mock.revokeMode = "fail";
    await connectUser(userA, "/settings");
    expect((await getGmailStatus(testDb(), userA.userId)).status).toBe("connected");

    const delWhenRevokeFails = await disconnectRoute.DELETE(
      new Request(`${ORIGIN}/api/integrations/gmail`, { method: "DELETE", headers: { origin: ORIGIN } }),
    );
    expect(delWhenRevokeFails.status).toBe(204);
    expect((await getGmailStatus(testDb(), userA.userId)).status).toBe("disconnected");
  });

  it("revokes the stored Gmail grant best-effort on account deletion without blocking deletion when revoke fails", async () => {
    await connectUser(userA, "/settings");
    expect((await getGmailStatus(testDb(), userA.userId)).status).toBe("connected");

    await deleteAccount(testDb(), userA);
    expect(mock.revokedTokens).toContain("1//mock-refresh-token-secret");
    expect(
      await testDb().selectFrom("user_gmail_connections").selectAll().where("user_id", "=", userA.userId).execute(),
    ).toEqual([]);

    // Also verify account deletion still succeeds even when Google's revoke endpoint errors (500)
    mock.revokeMode = "fail";
    await connectUser(userB, "/settings");
    await deleteAccount(testDb(), userB);
    expect(
      await testDb().selectFrom("user_gmail_connections").selectAll().where("user_id", "=", userB.userId).execute(),
    ).toEqual([]);
  });
});
