import { route } from "@/server/core/http/route";
import { enforceRateLimit } from "@/server/core/rate-limit";
import { getTripForecast } from "@/server/modules/weather/forecast.service";

/** TRIP-20: the forecast for a trip's places. Saving every trip for offline use asks once for each. */
export const GET = route<{ tripId: string }>({}, ({ db, actor, params }) => {
  enforceRateLimit(`weather:${actor.userId}`, 120, 60_000, "forecast requests");
  return getTripForecast(db, actor, params.tripId);
});
