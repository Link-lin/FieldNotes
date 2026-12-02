import { currentActor } from "@/server/auth/session";
import { appOrigin } from "@/server/core/env";
import { errorTag, json } from "@/server/core/http/respond";
import {
  buildGmailAuthUrl,
  createGmailStateCookie,
  gmailOAuthConfigured,
  safeGmailReturnTo,
} from "@/server/modules/gmail/oauth";

const NO_STORE = "private, no-store";

function redirect302(location: string, cookie?: string): Response {
  const headers = new Headers({
    Location: location,
    "Cache-Control": NO_STORE,
  });
  if (cookie) headers.set("Set-Cookie", cookie);
  return new Response(null, { status: 302, headers });
}

/** GMAIL-1: starts the incremental Google OAuth flow for read-only Gmail access. */
export async function GET(req: Request): Promise<Response> {
  const origin = appOrigin();
  const url = new URL(req.url);
  const returnTo = safeGmailReturnTo(url.searchParams.get("returnTo"));

  const actor = await currentActor();
  if (!actor) {
    const signIn = new URL(`/sign-in?callbackUrl=${encodeURIComponent(returnTo)}`, origin);
    return redirect302(signIn.toString());
  }

  if (!gmailOAuthConfigured()) {
    return json({ error: { code: "gmail_unavailable", message: "Gmail connection is not configured." } }, 503);
  }

  try {
    const { nonce, cookie } = createGmailStateCookie(origin, actor.userId, returnTo);
    const authUrl = buildGmailAuthUrl(nonce);
    return redirect302(authUrl, cookie);
  } catch (err) {
    console.error(`[gmail] ${errorTag(err)}`);
    return json({ error: { code: "gmail_unavailable", message: "Couldn't start Gmail connection." } }, 500);
  }
}
