import { route } from "@/server/core/http/route";
import { setTripExchangeRates } from "@/server/modules/trips/trips.service";
import { exchangeRatesPutSchema } from "@/shared/schemas";

type P = { tripId: string };

/** BUDGET-10: owner-only upsert of manual per-trip display exchange rates. */
export const PUT = route<P, typeof exchangeRatesPutSchema>(
  { body: exchangeRatesPutSchema },
  ({ db, actor, params, body }) => setTripExchangeRates(db, actor, params.tripId, body),
);
