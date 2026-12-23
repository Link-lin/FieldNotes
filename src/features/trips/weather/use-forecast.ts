import { useEffect, useRef } from "react";
import type { PlanItemDTO } from "@/shared/dto";
import { forecastDates, forecastPlaces, usableForecast, type ForecastTrip, type TripForecast } from "@/shared/weather";
import { useOnline } from "@/lib/connection";
import { fetchForecast } from "@/lib/forecast-fetch";
import { useKeptForecast } from "@/lib/forecast-store";
import { useMinute } from "../use-live-trip-today";

const [AGAIN_MS, RETRY_MS] = [3_600_000, 5 * 60_000];

/** The places a trip wants a forecast for, as one string that changes when they do; null when it wants none. */
export function wantedPlaces(trip: ForecastTrip, items: readonly PlanItemDTO[], today: string): string | null {
  if (!forecastDates(trip, today).length) return null;
  const places = forecastPlaces(trip, items, today);
  return places.length ? places.map((p) => `${p.latitude},${p.longitude}`).join(";") : null;
}

/**
 * TRIP-20: a trip's forecast. The one kept on the device shows at once; a new one is asked for when there is a
 * connection, every hour the page is in view, and when the trip's places change.
 */
export function useForecast(tripId: string, places: string | null): TripForecast | null {
  const online = useOnline();
  const nowMs = useMinute();
  const kept = useKeptForecast(tripId);
  const asked = useRef<{ places: string; again: number } | null>(null);

  useEffect(() => {
    if (places === null || !online || document.visibilityState !== "visible") return;
    if (asked.current?.places === places && Date.now() < asked.current.again) return;
    const ask = { places, again: Date.now() + AGAIN_MS };
    asked.current = ask;
    void fetchForecast(tripId).then((failed) => {
      // No answer says nothing about the forecast: ask again as soon as the connection is back.
      if (failed) ask.again = failed === "network" ? 0 : Date.now() + RETRY_MS;
    });
    // The minute is what brings the next hour round.
  }, [tripId, places, online, nowMs]);

  return places === null || nowMs === null ? null : usableForecast(kept, nowMs);
}
