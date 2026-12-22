import type { LatLon, PlanItemDTO, TripDetailDTO } from "@/shared/dto";
import { haversineKm } from "@/shared/map-links";
import { isInPlan } from "@/shared/outcome";
import { addDays, dateRange } from "@/shared/time";
import { durationText, continuingLodgingForDate, type LodgingNight } from "@/shared/trip-insights";
import { flightRoute, selectUpNextItem } from "@/shared/trip-status";
import { fmtDay } from "@/lib/format";

export { flightRoute };

type Trip = TripDetailDTO["trip"];

export type Stop = {
  id: string;
  n: number;
  name: string;
  lat: number;
  lon: number;
  flight: boolean;
  airport: string | null;
  need: boolean;
  day: string;
  dayLabel: string;
  stayAnchor?: boolean;
};

export const pad2 = (n: number) => String(n).padStart(2, "0");
export const isOutside = (trip: Trip, d: string) => d < trip.startDate || d > trip.endDate;
export const dayNumber = (trip: Trip, d: string) =>
  Math.round((Date.parse(d) - Date.parse(trip.startDate)) / 86_400_000) + 1;
export const dayTag = (trip: Trip, d: string) =>
  isOutside(trip, d) ? "Outside trip dates" : `Day ${pad2(dayNumber(trip, d))}`;

export function tripDays(trip: Trip, items: PlanItemDTO[]) {
  const byDate = new Map<string, PlanItemDTO[]>();
  for (const i of items) if (i.timelineDate) byDate.set(i.timelineDate, [...(byDate.get(i.timelineDate) ?? []), i]);
  const inRange = dateRange(trip.startDate, trip.endDate);
  return { byDate, inRange, days: [...new Set([...inRange, ...byDate.keys()])].sort() };
}

function stopLabel(item: PlanItemDTO): string {
  if (item.flightDetails) return `Arrive ${item.flightDetails.arrival.airportCode}`;
  const firstSegment = item.location?.split(",")[0]?.trim() ?? "";
  return !firstSegment || /^\d+\s/.test(firstSegment) ? item.title : firstSegment;
}

export function tripStops(trip: Trip, byDate: Map<string, PlanItemDTO[]>, days: string[]): Stop[] {
  const out: Stop[] = [];
  for (const d of days)
    for (const i of byDate.get(d) ?? [])
      if (i.coordinates && isInPlan(i))
        out.push({
          id: i.id,
          n: out.length + 1,
          name: stopLabel(i),
          lat: i.coordinates.latitude,
          lon: i.coordinates.longitude,
          flight: !!i.flightDetails,
          airport: i.coordinates.source === "airport" ? (i.flightDetails?.arrival.airportCode ?? null) : null,
          need: i.bookingStatus === "needs_booking",
          day: d,
          dayLabel: `${dayTag(trip, d)} · ${fmtDay(d)}`,
        });
  return out;
}

export function straightLineKm(stops: Stop[]): number {
  let km = 0;
  stops.forEach((s, i) => {
    const p = stops[i - 1];
    if (p && p.day === s.day && !p.flight && !s.flight) km += haversineKm([p.lat, p.lon], [s.lat, s.lon]);
  });
  return km;
}

/** Prepends the continuing hotel stay as an origin anchor on single-day views when appropriate. */
export function withDayStayAnchor(
  dayStops: readonly Stop[],
  day: string,
  allItems: readonly PlanItemDTO[],
  lodgingByNight: ReadonlyMap<string, LodgingNight[]>,
  allStops: readonly Stop[],
): Stop[] {
  const continuing = continuingLodgingForDate(lodgingByNight, day);
  const stayItem = continuing
    .map((stay) => allItems.find((item) => item.id === stay.itemId))
    .find((item): item is PlanItemDTO & { coordinates: NonNullable<PlanItemDTO["coordinates"]> } =>
      Boolean(item?.coordinates),
    );
  const first = dayStops[0];
  if (
    !stayItem ||
    dayStops.some((s) => s.id === stayItem.id) ||
    first?.flight === true ||
    (first !== undefined &&
      haversineKm([first.lat, first.lon], [stayItem.coordinates.latitude, stayItem.coordinates.longitude]) <= 0.03)
  ) {
    return [...dayStops];
  }
  return [
    {
      id: stayItem.id,
      n: allStops.find((s) => s.id === stayItem.id)?.n ?? 0,
      name: stopLabel(stayItem),
      lat: stayItem.coordinates.latitude,
      lon: stayItem.coordinates.longitude,
      flight: false,
      airport: null,
      need: stayItem.bookingStatus === "needs_booking",
      day,
      dayLabel: first?.dayLabel ?? day,
      stayAnchor: true,
    },
    ...dayStops,
  ];
}

function pickCoord(list: readonly PlanItemDTO[]): LatLon | null {
  for (const item of list) {
    if (item.type !== "flight" && item.coordinates)
      return { latitude: item.coordinates.latitude, longitude: item.coordinates.longitude };
  }
  for (const item of list) {
    if (item.coordinates) return { latitude: item.coordinates.latitude, longitude: item.coordinates.longitude };
    const fc = item.flightDetails?.arrival.coordinates ?? item.flightDetails?.departure.coordinates;
    if (fc) return fc;
  }
  return null;
}

export function fallbackPinCenter(
  items: readonly PlanItemDTO[],
  targetDate: string | null | undefined,
  atlasLocation: LatLon | null,
): LatLon | null {
  return (
    (targetDate ? pickCoord(items.filter((i) => i.timelineDate === targetDate)) : null) ??
    pickCoord(items) ??
    atlasLocation
  );
}

export const hasTime = (item: PlanItemDTO) =>
  !!(item.flightDetails ? item.flightDetails.departure.localDateTime : item.localTime);

export function titleRestatesRoute(title: string, departure: string | null, arrival: string | null): boolean {
  return Boolean(
    departure &&
    arrival &&
    title
      .toUpperCase()
      .replace(/\bTO\b/g, "")
      .replace(/[^A-Z0-9]/g, "") === `${departure}${arrival}`,
  );
}

export function eventTimeText(item: PlanItemDTO, tripZone: string): string {
  if (item.flightDetails) {
    const d = item.flightDetails.departure;
    if (d.localDateTime)
      return `${d.localDateTime.slice(11)}${d.timeZone && d.timeZone !== tripZone ? ` (${d.timeZone})` : ""}`;
    return item.timelineDate ? "Time not set" : "No date";
  }
  if (!item.localDate) return "No date";
  if (!item.localTime) return "Time not set";
  const length = durationText(item.type, item.durationMinutes);
  return `${item.localTime}${item.timeZone && item.timeZone !== tripZone ? ` (${item.timeZone})` : ""}${length ? ` · ${length}` : ""}`;
}

export function upNext(
  trip: Trip,
  items: PlanItemDTO[],
  now: number | null,
): { item: PlanItemDTO; label: string } | null {
  const item = selectUpNextItem(trip, items, now);
  if (!item) return null;
  const date = item.timelineDate!;
  return { item, label: date === trip.today ? "Today" : date === addDays(trip.today, 1) ? "Tomorrow" : fmtDay(date) };
}
