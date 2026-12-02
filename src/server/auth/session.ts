import "server-only";
import { cache } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/server/auth/auth";
import { actorFor, type Actor } from "@/server/auth/actor";
import { getDb } from "@/server/core/db/client";
import { HttpError } from "@/server/core/http/errors";
import { errorTag } from "@/server/core/http/respond";
import { getAccountTheme } from "@/server/modules/account/account.service";
import { safePath } from "@/shared/safe-path";
import { DEFAULT_THEME, type Theme } from "@/shared/theme";

/**
 * The session, looked up once per server render: the layout, the page and its metadata share it.
 * Outside a render (Route Handlers) React's cache does not memoize, so each request reads it again.
 */
export const currentSession = cache(() => auth());

/** One Actor object per render, so request-scoped caches keyed by it are shared too. */
export const currentActor = cache(async (): Promise<Actor | null> => {
  const session = await currentSession();
  const user = session?.user;
  if (!user?.id) return null;
  return actorFor({ id: user.id, email: user.email ?? null });
});

export async function requireActor(): Promise<Actor> {
  const actor = await currentActor();
  if (!actor) throw new HttpError(401, "unauthenticated", "Sign in to continue.");
  return actor;
}

/** The requested path and query (set by src/proxy.ts), kept as the post-sign-in destination. */
export async function returnPath(): Promise<string> {
  return safePath((await headers()).get("x-return-path"));
}

/** For server pages and layouts: a signed-out request goes to sign-in (never throws a 401 into the page). */
export async function pageActor(): Promise<Actor> {
  const actor = await currentActor();
  if (!actor) redirect(`/sign-in?callbackUrl=${encodeURIComponent(await returnPath())}`);
  return actor;
}

/**
 * THEME-1: resolves the request's theme once per server render. Signed-out pages and any error
 * fall back to Instrument so the root layout never breaks and never flashes another theme.
 */
export const currentTheme = cache(async (): Promise<Theme> => {
  try {
    const actor = await currentActor();
    if (!actor) return DEFAULT_THEME;
    return await getAccountTheme(getDb(), actor.userId);
  } catch (err) {
    // Prerendering static pages (e.g. /_not-found) throws DYNAMIC_SERVER_USAGE when reading cookies.
    const digest = typeof err === "object" && err !== null && "digest" in err ? err.digest : null;
    if (digest !== "DYNAMIC_SERVER_USAGE") {
      // Log error class/SQLSTATE only (never message or account data) when falling back to Instrument.
      console.error(`[theme] ${errorTag(err)}`);
    }
    return DEFAULT_THEME;
  }
});
