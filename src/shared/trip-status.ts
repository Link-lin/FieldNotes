import type { DashboardStatusDTO, DashboardStatusEventDTO, PlanItemDTO, TripSummaryDTO } from "./dto";
import { isInPlan, isOpen } from "./outcome";
import { addDays } from "./time";

/** "20:00", or "20:00 Los Angeles time" for an event or departure in another zone than the trip's. */
export function itemStartTime(item: PlanItemDTO, tripZone: string): string | null {
  const f = item.flightDetails;
  const at = f ? f.departure.localDateTime?.slice(11) : item.localTime;
  if (!item.sortInstant || !at) return null;
  const zone = f ? f.departure.timeZone : item.timeZone;
  return zone && zone !== tripZone ? `${at} ${zone.split("/").pop()!.replace(/_/g, " ")} time` : at;
}

/** The dated flights as one route line, "SFO → HNL → OGG"; a gap between segments starts a new run. */
export function flightRoute(items: PlanItemDTO[]): string | null {
  const runs: string[][] = [];
  for (const i of items.filter(isInPlan)) {
    const dep = i.flightDetails?.departure.airportCode;
    const arr = i.flightDetails?.arrival.airportCode;
    if (!i.timelineDate || !dep || !arr) continue;
    const run = runs[runs.length - 1];
    if (run && run[run.length - 1] === dep) run.push(arr);
    else runs.push([dep, arr]);
  }
  return runs.length ? runs.map((run) => run.join(" → ")).join(" · ") : null;
}

/** TRIP-4: the Up next card's timing wording, identical in every theme ("Leaves in 14 days", "Day 3 of 8", "Ended 9 days ago"). */
export function tripTiming(
  trip: Pick<TripSummaryDTO, "status" | "daysToStart" | "dayIndex" | "dayCount" | "daysSinceEnd">,
): string {
  if (trip.status === "upcoming") {
    const n = Math.max(1, trip.daysToStart ?? 1);
    return `Leaves in ${n} ${n === 1 ? "day" : "days"}`;
  }
  if (trip.status === "ongoing") {
    return `Day ${trip.dayIndex ?? 1} of ${trip.dayCount}`;
  }
  const n = trip.daysSinceEnd;
  if (n === null || n <= 0) return "Ended";
  return `Ended ${n} ${n === 1 ? "day" : "days"} ago`;
}

/**
 * True when an event on `today` has not yet started (or is date-only, or before client hydration).
 * Shared by StatusCard (`pickNextTodayEvent`) and the trip header Up next card (`selectUpNextItem`).
 */
export function isAheadToday(sortInstant: string | null, now: number | null): boolean {
  if (now === null || !sortInstant) return true;
  return Date.parse(sortInstant) >= now;
}

/**
 * Picks the event the trip header's Up next card shows (trip-page-v1 item 1):
 * - upcoming: first dated event on or after today;
 * - ongoing: next event today (skipping ones that have started) or else tomorrow's first;
 * - past: null.
 */
export function selectUpNextItem(
  trip: Pick<TripSummaryDTO, "status"> & { today: string },
  items: PlanItemDTO[],
  now: number | null,
): PlanItemDTO | null {
  if (trip.status === "past") return null;
  const open = items.filter(isOpen);
  if (trip.status === "ongoing") {
    const tomorrow = addDays(trip.today, 1);
    return (
      open.find((i) => i.timelineDate === trip.today && isAheadToday(i.sortInstant, now)) ??
      open.find((i) => i.timelineDate === tomorrow) ??
      null
    );
  }
  return (
    open.find((i) => {
      if (!i.timelineDate || i.timelineDate < trip.today) return false;
      if (i.timelineDate > trip.today) return true;
      return isAheadToday(i.sortInstant, now);
    }) ?? null
  );
}

/** DASH-7 / TRIP-5: ongoing trip (earliest start), else next upcoming trip (earliest start), else null. */
export function selectStatusTrip(trips: TripSummaryDTO[]): TripSummaryDTO | null {
  const byStart = (a: TripSummaryDTO, b: TripSummaryDTO) =>
    a.startDate < b.startDate ? -1 : a.startDate > b.startDate ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  const ongoing = trips.filter((t) => t.status === "ongoing").sort(byStart)[0];
  if (ongoing) return ongoing;
  return trips.filter((t) => t.status === "upcoming").sort(byStart)[0] ?? null;
}

/** Builds the dashboard status card DTO for a selected trip from its timeline-ordered items. */
export function buildStatusTrip(trip: TripSummaryDTO, items: PlanItemDTO[], today: string): DashboardStatusDTO | null {
  if (trip.status === "ongoing") {
    const todayEvents: DashboardStatusEventDTO[] = items
      .filter((i) => i.timelineDate === today && isOpen(i))
      .map((i) => ({
        id: i.id,
        title: i.title,
        time: itemStartTime(i, trip.timeZone),
        sortInstant: i.sortInstant,
      }));
    return {
      kind: "ongoing",
      tripId: trip.id,
      title: trip.title,
      dayIndex: trip.dayIndex ?? 1,
      dayCount: trip.dayCount,
      today,
      todayEvents,
    };
  }
  if (trip.status === "upcoming") {
    return {
      kind: "upcoming",
      tripId: trip.id,
      title: trip.title,
      daysToStart: trip.daysToStart ?? 0,
      flightRoute: flightRoute(items),
    };
  }
  return null;
}

/**
 * Picks the next event remaining today for an ongoing trip's status card.
 * Uses `isAheadToday` so timed events that have started are skipped once `now` is known;
 * date-only events remain eligible all day. Returns null when nothing is left today.
 */
export function pickNextTodayEvent(
  todayEvents: DashboardStatusEventDTO[],
  now: number | null,
): DashboardStatusEventDTO | null {
  return todayEvents.find((ev) => isAheadToday(ev.sortInstant, now)) ?? null;
}
