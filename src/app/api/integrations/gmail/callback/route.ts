import { currentActor } from "@/server/auth/session";
import { getDb } from "@/server/core/db/client";
import { appOrigin } from "@/server/core/env";
import { errorTag, redirect302 } from "@/server/core/http/respond";
import { connectGmailFromCallback } from "@/server/modules/gmail/gmail.service";
import { clearGmailStateCookie, verifyGmailStateCookie, withGmailQuery } from "@/server/modules/gmail/oauth";

/** GMAIL-1, GMAIL-2: completes the incremental Gmail OAuth callback, verifying CSRF state and account binding. */
export async function GET(req: Request): Promise<Response> {
  const [origin, actor] = [appOrigin(), await currentActor()];
  const go = (path: string) => redirect302(new URL(path, origin).toString(), clearGmailStateCookie(origin));
  if (!actor) return go("/sign-in?callbackUrl=%2Fsettings");

  const sp = new URL(req.url).searchParams;
  const verified = verifyGmailStateCookie(req.headers.get("cookie"), actor.userId, sp.get("state"));
  if (!verified) return go(withGmailQuery("/settings", "error"));
  const errParam = sp.get("error");
  if (errParam) return go(withGmailQuery(verified.returnTo, errParam === "access_denied" ? "cancelled" : "error"));
  const code = sp.get("code");
  if (!code) return go(withGmailQuery(verified.returnTo, "error"));

  try {
    await connectGmailFromCallback(getDb(), actor.userId, code);
    return go(withGmailQuery(verified.returnTo, "connected"));
  } catch (err) {
    console.error(`[gmail] ${errorTag(err)}`);
    return go(withGmailQuery(verified.returnTo, "error"));
  }
}
