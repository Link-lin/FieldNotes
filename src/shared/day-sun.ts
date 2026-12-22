import type { LatLon, PlanItemDTO } from "./dto";
import { isInPlan } from "./outcome";
import { sunTimes, type SunTimes } from "./sun";
import { timeInZone } from "./time";
import { comparePlanItems } from "./trip-insights";

export type SunMark = { label: "Sunrise" | "Sunset"; time: string };

/**
 * Where a day's sun is read from: the first place on that day's plan, else anywhere in the trip, else the trip's own
 * point. The timeline and the sky card both ask here, so their sunrise and sunset agree.
 */
export function sunPlace(items: readonly PlanItemDTO[], date: string, fallback: LatLon | null): LatLon | null {
  const mapped = items.filter((i) => isInPlan(i) && i.type !== "flight" && i.coordinates).sort(comparePlanItems);
  return (mapped.find((i) => i.timelineDate === date) ?? mapped[0])?.coordinates ?? fallback;
}

/** The sunrise and sunset of a calendar day at a place. */
export function sunOfDay(date: string, place: LatLon): SunTimes | null {
  // Noon by the sun at this longitude is close enough to pick the right day's sunrise and sunset.
  return sunTimes(Date.parse(`${date}T12:00:00Z`) - (place.longitude / 360) * 86_400_000, place);
}

/** TRIP-2: that day's sunrise and sunset on the wall clock of the trip's time zone. */
export function daySun(date: string, zone: string, place: LatLon): SunMark[] {
  const sun = sunOfDay(date, place);
  if (!sun) return [];
  return [
    { label: "Sunrise", time: timeInZone(zone, sun.sunriseMs) },
    { label: "Sunset", time: timeInZone(zone, sun.sunsetMs) },
  ];
}
