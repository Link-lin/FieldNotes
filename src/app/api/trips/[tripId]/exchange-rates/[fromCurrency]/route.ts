import { route } from "@/server/core/http/route";
import { deleteTripExchangeRate } from "@/server/modules/trips/trips.service";

type P = { tripId: string; fromCurrency: string };

/** BUDGET-10: owner-only removal of a saved per-trip display exchange rate. */
export const DELETE = route<P>({}, ({ db, actor, params }) =>
  deleteTripExchangeRate(db, actor, params.tripId, params.fromCurrency),
);
