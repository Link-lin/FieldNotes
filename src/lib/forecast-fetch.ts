import { usableForecast, type ForecastAnswer } from "@/shared/weather";
import { api } from "./api";
import { awaitForecast, keptForecast } from "./forecast-store";
import { forgottenAt } from "./offline/device";

/** How a request for a forecast failed: no answer, or an answer that the forecast can't be had now. */
export type ForecastFailure = "network" | "service";

/** TRIP-20: asks the server for a trip's forecast and keeps the answer. */
export async function fetchForecast(tripId: string): Promise<ForecastFailure | null> {
  const keep = awaitForecast(tripId);
  const since = forgottenAt();
  const answer = await api<ForecastAnswer>("GET", `/api/trips/${tripId}/weather`);
  if (!answer.ok) return answer.status === 0 ? "network" : "service";
  const { forecast, unavailable } = answer.data;
  // When the service failed, what was had before beats a part of what was asked for.
  if (unavailable && (!forecast || usableForecast(keptForecast(tripId), Date.now()))) return "service";
  // Signed out in another tab meanwhile: nothing private goes back on the device.
  if (forgottenAt() === since) keep(forecast);
  return unavailable ? "service" : null;
}
