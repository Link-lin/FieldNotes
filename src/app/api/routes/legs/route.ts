import { HttpError } from "@/server/core/http/errors";
import { route } from "@/server/core/http/route";
import { rateLimit } from "@/server/core/rate-limit";
import { resolveRouteLegs } from "@/server/modules/places/routing.service";
import { routeLegsPostSchema } from "@/shared/route-geometry";

const ROUTE_RATE_LIMIT = 60;
const ROUTE_RATE_WINDOW_MS = 60_000;

/**
 * Privacy-safe server-cached street routing for anonymous `[lat, lon]` leg pairs.
 * Allows any signed-in user (including trip viewers) with Origin check, rate limit, and no-store caching.
 */
export const POST = route({ body: routeLegsPostSchema }, async ({ actor, body }) => {
  const rl = rateLimit(`routes-legs:${actor.userId}`, ROUTE_RATE_LIMIT, ROUTE_RATE_WINDOW_MS);
  if (!rl.ok) {
    throw new HttpError(429, "rate_limited", `Too many route requests. Try again in ${rl.retryAfterSeconds} seconds.`);
  }
  const legs = await resolveRouteLegs(body.mode, body.legs);
  return { mode: body.mode, legs };
});
