import { later } from "@/server/core/later";
import { route } from "@/server/core/http/route";
import { enforceRateLimit } from "@/server/core/rate-limit";
import { queueTripAutoPinBackfill } from "@/server/modules/places/auto-pin.service";

/** MAP-2: backfill automatic pins in the background for existing unpinned events on a trip. */
export const POST = route<{ tripId: string }>({}, ({ db, actor, params }) => {
  enforceRateLimit(`auto-pin:${actor.userId}`, 15, 60_000, "auto-pin requests");
  return queueTripAutoPinBackfill(db, actor, params.tripId, later);
});
