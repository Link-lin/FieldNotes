import { route } from "@/server/core/http/route";
import { enforceRateLimit } from "@/server/core/rate-limit";
import { refreshTripExchangeRates } from "@/server/modules/trips/trips.service";
import { exchangeRatesRefreshSchema } from "@/shared/schemas";

/** BUDGET-10: owner-only privacy-safe reference exchange rate refresh into the trip budget currency. */
export const POST = route<{ tripId: string }, typeof exchangeRatesRefreshSchema>(
  { body: exchangeRatesRefreshSchema, optionalBody: true },
  ({ db, actor, params, body }) => {
    enforceRateLimit(`fx-refresh:${actor.userId}`, 20, 60_000, "exchange-rate refreshes");
    return refreshTripExchangeRates(db, actor, params.tripId, body);
  },
);
