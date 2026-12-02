import { currentActor } from "@/server/auth/session";
import { getDb } from "@/server/core/db/client";
import { appOrigin } from "@/server/core/env";
import { errorTag } from "@/server/core/http/respond";
import { connectGmailFromCallback } from "@/server/modules/gmail/gmail.service";
import { clearGmailStateCookie, verifyGmailStateCookie, withGmailQuery } from "@/server/modules/gmail/oauth";

const NO_STORE = "private, no-store";

function redirectClearCookie(origin: string, path: string): Response {
  const headers = new Headers({
    Location: new URL(path, origin).toString(),
    "Cache-Control": NO_STORE,
    "Set-Cookie": clearGmailStateCookie(origin),
  });
  return new Response(null, { status: 302, headers });
}

/** GMAIL-1, GMAIL-2: completes the incremental Gmail OAuth callback, verifying CSRF state and account binding. */
export async function GET(req: Request): Promise<Response> {
  const origin = appOrigin();
  const actor = await currentActor();
  if (!actor) {
    return redirectClearCookie(origin, "/sign-in?callbackUrl=%2Fsettings");
  }

  const url = new URL(req.url);
  const stateParam = url.searchParams.get("state");
  const errorParam = url.searchParams.get("error");
  const codeParam = url.searchParams.get("code");

  const verified = verifyGmailStateCookie(req.headers.get("cookie"), actor.userId, stateParam);
  if (!verified) {
    return redirectClearCookie(origin, withGmailQuery("/settings", "error"));
  }

  if (errorParam) {
    const flag = errorParam === "access_denied" ? "cancelled" : "error";
    return redirectClearCookie(origin, withGmailQuery(verified.returnTo, flag));
  }

  if (!codeParam) {
    return redirectClearCookie(origin, withGmailQuery(verified.returnTo, "error"));
  }

  try {
    await connectGmailFromCallback(getDb(), actor.userId, codeParam);
    return redirectClearCookie(origin, withGmailQuery(verified.returnTo, "connected"));
  } catch (err) {
    console.error(`[gmail] ${errorTag(err)}`);
    return redirectClearCookie(origin, withGmailQuery(verified.returnTo, "error"));
  }
}
