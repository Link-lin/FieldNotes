import type { LatLon, PlanItemDTO, TripDetailDTO } from "@/shared/dto";
import { departurePoint, leaveBy, type LeaveBy, type LiveDay, type LiveSlot } from "@/shared/live-day";
import { isInPlan } from "@/shared/outcome";
import { skyPhase, sunTimes, type SkyPhase } from "@/shared/sun";
import { daysBetween, timeInZone } from "@/shared/time";
import { durationText, type LodgingNight } from "@/shared/trip-insights";

type Trip = TripDetailDTO["trip"];

export type SkyState =
  | { kind: "before"; daysToStart: number; first: PlanItemDTO | null }
  | { kind: "on"; slot: LiveSlot; minutesLeft: number; next: { slot: LiveSlot; leave: LeaveBy | null } | null }
  | { kind: "next"; slot: LiveSlot; minutesUntil: number; leave: LeaveBy | null }
  | { kind: "open"; untimed: PlanItemDTO[] };

export const lasting = (minutes: number) => durationText("activity", minutes)!;
const minutes = (ms: number) => Math.max(1, Math.ceil(ms / 60_000));

export function leaveText(leave: LeaveBy, zone: string): string {
  return leave.overdue ? "Leave now." : `Leave by ${leave.about ? "about " : ""}${timeInZone(zone, leave.atMs)}.`;
}

export type LiveContext = {
  trip: Trip;
  items: readonly PlanItemDTO[];
  live: LiveDay;
  today: string;
  nowMs: number;
  lodgingByNight: ReadonlyMap<string, LodgingNight[]>;
  routed?: ReadonlyMap<string, number>;
};

/** When to set off for `slot`, from wherever the traveler is coming from. */
export function leaveFor(slot: LiveSlot, { live, items, today, nowMs, lodgingByNight, routed }: LiveContext) {
  const yesterday = new Date(Date.parse(today) - 86_400_000).toISOString().slice(0, 10);
  const from = departurePoint(live, items, lodgingByNight.get(yesterday)?.[0]?.itemId ?? null);
  return leaveBy(slot, from, nowMs, routed);
}

/** TRIP-16: what the sky card says; null once the trip is over. */
export function skyState(context: LiveContext): SkyState | null {
  const { trip, items, live, today, nowMs } = context;
  if (today > trip.endDate) return null;
  if (today < trip.startDate) {
    const first = items
      .filter((i) => i.sortInstant && isInPlan(i))
      .sort((a, b) => a.sortInstant!.localeCompare(b.sortInstant!))[0];
    return { kind: "before", daysToStart: daysBetween(today, trip.startDate), first: first ?? null };
  }
  const { current, next } = live;
  if (current)
    return {
      kind: "on",
      slot: current,
      minutesLeft: minutes(current.endMs - nowMs),
      next: next ? { slot: next, leave: leaveFor(next, context) } : null,
    };
  if (next)
    return { kind: "next", slot: next, minutesUntil: minutes(next.startMs - nowMs), leave: leaveFor(next, context) };
  return { kind: "open", untimed: live.flexible };
}

export type SkyLook = {
  phase: SkyPhase;
  /** The next sunrise or sunset today, where the place is known. */
  sun: { label: "Sunrise" | "Sunset"; time: string } | null;
  /** 0 to 1 along the day's arc; below 0 or above 1 is night. */
  now: number;
  dots: Array<{ id: string; at: number }>;
};

const phaseOfHour = (hour: number): SkyPhase =>
  hour < 5 || hour >= 20 ? "night" : hour < 8 ? "dawn" : hour < 17 ? "day" : hour < 19 ? "golden" : "dusk";

/** The sky as it is at the destination now. Without any place to go by, the local hour picks it. */
export function skyLook({ trip, items, live, today, nowMs }: LiveContext): SkyLook {
  const at: LatLon | null =
    [live.current?.item, live.next?.item, ...items].find((i) => i?.coordinates)?.coordinates ?? trip.atlasLocation;
  const clock = timeInZone(trip.timeZone, nowMs);
  const hour = Number(clock.slice(0, 2));
  const sun = at ? sunTimes(nowMs, at) : null;
  // The arc runs sunrise to sunset; six to six where the sun is unknown.
  const nowClockMs = (Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3))) * 60_000;
  const rise = sun?.sunriseMs ?? nowMs - nowClockMs + 6 * 3_600_000;
  const set = sun?.sunsetMs ?? rise + 12 * 3_600_000;
  const along = (ms: number) => (ms - rise) / (set - rise);
  const dots = items.flatMap((i) => {
    if (i.timelineDate !== today || !i.sortInstant || i.outcome === "skipped") return [];
    return [{ id: i.id, at: Math.min(1, Math.max(0, along(Date.parse(i.sortInstant)))) }];
  });
  const upcoming =
    sun && nowMs > sun.sunriseMs && nowMs < sun.sunsetMs
      ? { label: "Sunset" as const, time: timeInZone(trip.timeZone, sun.sunsetMs) }
      : sun
        ? { label: "Sunrise" as const, time: timeInZone(trip.timeZone, sun.sunriseMs) }
        : null;
  return { phase: at ? skyPhase(nowMs, at) : phaseOfHour(hour), sun: upcoming, now: along(nowMs), dots };
}
