import { later } from "@/server/core/later";
import { route } from "@/server/core/http/route";
import { enforceRateLimit } from "@/server/core/rate-limit";
import { queueTripLookups } from "@/server/modules/places/lookups.service";

/** MAP-2 and PLAN-13: looks up, in the background, the pins and listed hours a trip is still missing. */
export const POST = route<{ tripId: string }>({}, ({ db, actor, params }) => {
  enforceRateLimit(`place-lookups:${actor.userId}`, 15, 60_000, "place lookup requests");
  return queueTripLookups(db, actor, params.tripId, later);
});
