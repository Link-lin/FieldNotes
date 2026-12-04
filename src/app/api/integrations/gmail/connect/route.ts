import { currentActor } from "@/server/auth/session";
import { appOrigin } from "@/server/core/env";
import { errorTag, json, redirect302 } from "@/server/core/http/respond";
import {
  buildGmailAuthUrl,
  createGmailStateCookie,
  gmailOAuthConfigured,
  safeGmailReturnTo,
} from "@/server/modules/gmail/oauth";

/** GMAIL-1: starts the incremental Google OAuth flow for read-only Gmail access. */
export async function GET(req: Request): Promise<Response> {
  const origin = appOrigin();
  const returnTo = safeGmailReturnTo(new URL(req.url).searchParams.get("returnTo"));
  const actor = await currentActor();
  if (!actor) return redirect302(new URL(`/sign-in?callbackUrl=${encodeURIComponent(returnTo)}`, origin).toString());
  if (!gmailOAuthConfigured())
    return json({ error: { code: "gmail_unavailable", message: "Gmail connection is not configured." } }, 503);

  try {
    const { nonce, cookie } = createGmailStateCookie(origin, actor.userId, returnTo);
    return redirect302(buildGmailAuthUrl(nonce), cookie);
  } catch (err) {
    console.error(`[gmail] ${errorTag(err)}`);
    return json({ error: { code: "gmail_unavailable", message: "Couldn't start Gmail connection." } }, 500);
  }
}
