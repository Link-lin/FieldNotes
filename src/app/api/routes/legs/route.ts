import { route } from "@/server/core/http/route";
import { enforceRateLimit } from "@/server/core/rate-limit";
import { resolveRouteLegs } from "@/server/modules/places/routing.service";
import { routeLegsPostSchema } from "@/shared/route-geometry";

/**
 * Privacy-safe server-cached street routing for anonymous `[lat, lon]` leg pairs.
 * Allows any signed-in user (including trip viewers) with Origin check, rate limit, and no-store caching.
 */
export const POST = route({ body: routeLegsPostSchema }, async ({ actor, body }) => {
  enforceRateLimit(`routes-legs:${actor.userId}`, 60, 60_000, "route requests");
  return { mode: body.mode, legs: await resolveRouteLegs(body.mode, body.legs) };
});
