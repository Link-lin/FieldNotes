import { HttpError } from "@/server/core/http/errors";
import { route } from "@/server/core/http/route";
import { rateLimit } from "@/server/core/rate-limit";
import { refreshTripExchangeRates } from "@/server/modules/trips/trips.service";
import { exchangeRatesRefreshSchema } from "@/shared/schemas";

const FX_REFRESH_RATE_LIMIT = 20;
const FX_REFRESH_RATE_WINDOW_MS = 60_000;

type P = { tripId: string };

/** BUDGET-10: owner-only privacy-safe reference exchange rate refresh into the trip budget currency. */
export const POST = route<P, typeof exchangeRatesRefreshSchema>(
  { body: exchangeRatesRefreshSchema, optionalBody: true },
  async ({ db, actor, params, body }) => {
    const rl = rateLimit(`fx-refresh:${actor.userId}`, FX_REFRESH_RATE_LIMIT, FX_REFRESH_RATE_WINDOW_MS);
    if (!rl.ok) {
      throw new HttpError(
        429,
        "rate_limited",
        `Too many exchange-rate refreshes. Try again in ${rl.retryAfterSeconds} seconds.`,
      );
    }
    return refreshTripExchangeRates(db, actor, params.tripId, body);
  },
);
