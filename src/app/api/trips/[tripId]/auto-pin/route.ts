import { HttpError } from "@/server/core/http/errors";
import { later } from "@/server/core/later";
import { route } from "@/server/core/http/route";
import { rateLimit } from "@/server/core/rate-limit";
import { queueTripAutoPinBackfill } from "@/server/modules/places/auto-pin.service";

const AUTO_PIN_RATE_LIMIT = 15;
const AUTO_PIN_RATE_WINDOW_MS = 60_000;

/** MAP-2: backfill automatic pins in the background for existing unpinned events on a trip. */
export const POST = route<{ tripId: string }>({}, async ({ db, actor, params }) => {
  const rl = rateLimit(`auto-pin:${actor.userId}`, AUTO_PIN_RATE_LIMIT, AUTO_PIN_RATE_WINDOW_MS);
  if (!rl.ok) {
    throw new HttpError(
      429,
      "rate_limited",
      `Too many auto-pin requests. Try again in ${rl.retryAfterSeconds} seconds.`,
    );
  }
  return queueTripAutoPinBackfill(db, actor, params.tripId, later);
});
