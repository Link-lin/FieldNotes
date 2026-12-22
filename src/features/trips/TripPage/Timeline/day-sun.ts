import type { LatLon } from "@/shared/dto";
import { sunTimes } from "@/shared/sun";

export type SunMark = { label: "Sunrise" | "Sunset"; time: string };

/** TRIP-2: the day's sunrise and sunset at a place, on the wall clock of the trip's time zone. */
export function daySun(date: string, zone: string, place: LatLon): SunMark[] {
  // Noon by the sun at this longitude is close enough to pick the right day's sunrise and sunset.
  const sun = sunTimes(Date.parse(`${date}T12:00:00Z`) - (place.longitude / 360) * 86_400_000, place);
  if (!sun) return [];
  const clock = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return [
    { label: "Sunrise", time: clock.format(sun.sunriseMs) },
    { label: "Sunset", time: clock.format(sun.sunsetMs) },
  ];
}
