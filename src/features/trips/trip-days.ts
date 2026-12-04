import type { LatLon, PlanItemDTO, TripDetailDTO } from "@/shared/dto";
import { haversineKm } from "@/shared/map-links";
import { addDays, dateRange } from "@/shared/time";
import { durationText, continuingLodgingForDate, type LodgingNight } from "@/shared/trip-insights";
import { flightRoute, selectUpNextItem } from "@/shared/trip-status";
import { fmtDay } from "@/lib/format";

export { flightRoute };

type Trip = TripDetailDTO["trip"];

/** A numbered map stop. Numbers run across the whole trip, so a day tab shows the same ones. */
/** `airport` is set when a flight's pin comes from the bundled airport list; the road map names it. */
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
/** 1-based day number from the trip start date. */
export const dayNumber = (trip: Trip, d: string) =>
  Math.round((Date.parse(d) - Date.parse(trip.startDate)) / 86_400_000) + 1;
export const dayTag = (trip: Trip, d: string) =>
  isOutside(trip, d) ? "Outside trip dates" : `Day ${pad2(dayNumber(trip, d))}`;

/** Items by timeline date, the trip's own dates, and every tab date (TRIP-2: trip range plus any item date outside it). */
export function tripDays(trip: Trip, items: PlanItemDTO[]) {
  const byDate = new Map<string, PlanItemDTO[]>();
  for (const i of items) if (i.timelineDate) byDate.set(i.timelineDate, [...(byDate.get(i.timelineDate) ?? []), i]);
  const inRange = dateRange(trip.startDate, trip.endDate);
  const days = [...new Set([...inRange, ...byDate.keys()])].sort();
  return { byDate, inRange, days };
}

function stopLabel(item: PlanItemDTO): string {
  if (item.flightDetails) return `Arrive ${item.flightDetails.arrival.airportCode}`;
  const firstSegment = item.location?.split(",")[0]?.trim() ?? "";
  if (!firstSegment || /^\d+\s/.test(firstSegment)) return item.title;
  return firstSegment;
}

/** Stops in timeline order (timed, then unscheduled; undated items are not on the map). */
export function tripStops(trip: Trip, byDate: Map<string, PlanItemDTO[]>, days: string[]): Stop[] {
  const out: Stop[] = [];
  for (const d of days)
    for (const i of byDate.get(d) ?? [])
      if (i.coordinates)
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

/** Straight-line distance between consecutive non-flight stops of the same day (MAP-4). */
export function straightLineKm(stops: Stop[]): number {
  let km = 0;
  stops.forEach((s, i) => {
    const p = stops[i - 1];
    if (p && p.day === s.day && !p.flight && !s.flight) km += haversineKm([p.lat, p.lon], [s.lat, s.lon]);
  });
  return km;
}

/**
 * PLAN-6 / MAP-3: on single-day views, prepends the continuing hotel stay (with coordinates) as a
 * non-event origin anchor so morning ground routing starts from where the traveler is staying,
 * unless the day already includes that stay, begins with a flight arrival, or starts within 0.03 km.
 */
export function withDayStayAnchor(
  dayStops: readonly Stop[],
  day: string,
  allItems: readonly PlanItemDTO[],
  lodgingByNight: ReadonlyMap<string, LodgingNight[]>,
  allStops: readonly Stop[],
): Stop[] {
  const continuing = continuingLodgingForDate(lodgingByNight, day);
  if (continuing.length === 0) return [...dayStops];

  const stayItem = continuing
    .map((stay) => allItems.find((item) => item.id === stay.itemId))
    .find((item): item is PlanItemDTO & { coordinates: NonNullable<PlanItemDTO["coordinates"]> } =>
      Boolean(item?.coordinates),
    );
  if (!stayItem) return [...dayStops];

  const first = dayStops[0];
  if (
    dayStops.some((s) => s.id === stayItem.id) ||
    first?.flight === true ||
    (first !== undefined &&
      haversineKm([first.lat, first.lon], [stayItem.coordinates.latitude, stayItem.coordinates.longitude]) <= 0.03)
  ) {
    return [...dayStops];
  }

  const anchor: Stop = {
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
  };
  return [anchor, ...dayStops];
}

function itemFallbackCoord(item: PlanItemDTO): LatLon | null {
  if (item.coordinates) return { latitude: item.coordinates.latitude, longitude: item.coordinates.longitude };
  return item.flightDetails?.arrival.coordinates ?? item.flightDetails?.departure.coordinates ?? null;
}

/**
 * Resolves a day-aware fallback center for interactive pin placement: prefers pinned ground items
 * on `targetDate`, then any pinned/airport coordinate on `targetDate`, then trip-wide pins,
 * falling back to the trip's globe anchor.
 */
export function fallbackPinCenter(
  items: readonly PlanItemDTO[],
  targetDate: string | null | undefined,
  atlasLocation: LatLon | null,
): LatLon | null {
  if (targetDate) {
    const dayItems = items.filter((item) => item.timelineDate === targetDate);
    for (const item of dayItems) {
      if (item.type !== "flight" && item.coordinates) {
        return { latitude: item.coordinates.latitude, longitude: item.coordinates.longitude };
      }
    }
    for (const item of dayItems) {
      const coord = itemFallbackCoord(item);
      if (coord) return coord;
    }
  }
  for (const item of items) {
    if (item.type !== "flight" && item.coordinates) {
      return { latitude: item.coordinates.latitude, longitude: item.coordinates.longitude };
    }
  }
  for (const item of items) {
    const coord = itemFallbackCoord(item);
    if (coord) return coord;
  }
  return atlasLocation;
}

/** Whether an event has a clock time: a flight's departure time, or an event's local time. */
export const hasTime = (item: PlanItemDTO) =>
  !!(item.flightDetails ? item.flightDetails.departure.localDateTime : item.localTime);

/** A flight title that only restates its airports ("SFO → HNL", "SFO to HNL") adds nothing beside the route. */
export function titleRestatesRoute(title: string, departure: string | null, arrival: string | null): boolean {
  if (!departure || !arrival) return false;
  return (
    title
      .toUpperCase()
      .replace(/\bTO\b/g, "")
      .replace(/[^A-Z0-9]/g, "") === `${departure}${arrival}`
  );
}

/** The time shown for an event: its local time (and zone when not the trip's), or why there is none. */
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

/**
 * The event the header's Up next card shows (trip-page-v1 item 1): before the trip, the first
 * dated event from today; during it, the next event today (skipping started timed events once
 * `now` is known) or else tomorrow's first; after it, none.
 */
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
