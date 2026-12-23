import { sunOfDay, sunPlace } from "@/shared/day-sun";
import type { OpeningHoursDTO } from "@/shared/opening-hours";
import type { PlanItemDTO, TripIdeaDTO, TripSummaryDTO } from "@/shared/dto";
import {
  departurePoint,
  freeMinutes,
  ideasThatFit,
  leaveBy,
  type LeaveBy,
  type LiveDay,
  type LiveSlot,
} from "@/shared/live-day";
import { isInPlan } from "@/shared/outcome";
import { skyPhase, type SkyPhase } from "@/shared/sun";
import { addDays, daysBetween, timeInZone } from "@/shared/time";
import type { TripForecast } from "@/shared/weather";
import { fmtShort } from "@/lib/format";
import { durationText, type LodgingNight } from "@/shared/trip-insights";

type Trip = Pick<TripSummaryDTO, "startDate" | "endDate" | "timeZone" | "destination" | "atlasLocation">;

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
  forecast?: TripForecast | null;
  openingHours?: OpeningHoursDTO;
};

/** When to set off for `slot`, from wherever the traveler is coming from. */
export function leaveFor(slot: LiveSlot, { live, items, today, nowMs, lodgingByNight, routed }: LiveContext) {
  const yesterday = addDays(today, -1);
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

/** What the card says, on the trip page and on the dashboard. */
export function skyWords(state: SkyState, context: LiveContext, ideas: readonly TripIdeaDTO[]) {
  const zone = context.trip.timeZone;
  const at = (ms: number) => timeInZone(zone, ms);
  if (state.kind === "before") {
    const { first, daysToStart } = state;
    const time = first?.sortInstant ? ` at ${at(Date.parse(first.sortInstant))}` : "";
    return {
      item: first,
      title: daysToStart === 1 ? "Tomorrow" : `In ${daysToStart} days`,
      when: first ? `First: ${first.title}, ${fmtShort(first.timelineDate!)}${time}` : "Nothing is timed yet.",
      then: null,
    };
  }
  if (state.kind === "on") {
    const { slot, next } = state;
    return {
      item: slot.item,
      title: slot.item.title,
      when: `Until ${at(slot.endMs)}, ${lasting(state.minutesLeft)} left`,
      then: next
        ? `Next: ${next.slot.item.title} at ${at(next.slot.startMs)}.${next.leave ? ` ${leaveText(next.leave, zone)}` : ""}`
        : null,
    };
  }
  if (state.kind === "next")
    return {
      item: state.slot.item,
      title: state.slot.item.title,
      when: `In ${lasting(state.minutesUntil)}.${state.leave ? ` ${leaveText(state.leave, zone)}` : ""}`,
      then: null,
    };
  const fitting = ideasThatFit(ideas, freeMinutes(context.live, at(context.nowMs))).map((f) => f.idea.title);
  return {
    item: null,
    title: "The rest of today is open",
    when: state.untimed.length
      ? `Any time today: ${state.untimed.map((i) => i.title).join(", ")}`
      : "Nothing else is timed today.",
    then: fitting.length ? `From your ideas: ${fitting.join(", ")}` : null,
  };
}

export type SkyLook = {
  phase: SkyPhase;
  /** The next sunrise or sunset, where the place is known. */
  sun: { label: "Sunrise" | "Sunset"; time: string } | null;
  /** 0 to 1 along the day's arc; below 0 or above 1 is night. */
  now: number;
  dots: Array<{ id: string; at: number }>;
  /** Where an instant falls on that arc. */
  along: (ms: number) => number;
};

const phaseOfHour = (hour: number): SkyPhase =>
  hour < 5 || hour >= 20 ? "night" : hour < 8 ? "dawn" : hour < 17 ? "day" : hour < 19 ? "golden" : "dusk";

/** The sky as it is at the destination now. Without any place to go by, the local hour picks it. */
export function skyLook({ trip, items, today, nowMs }: LiveContext): SkyLook {
  const at = sunPlace(items, today, trip.atlasLocation);
  const clock = timeInZone(trip.timeZone, nowMs);
  const hour = Number(clock.slice(0, 2));
  const sun = at ? sunOfDay(today, at) : null;
  // The arc runs sunrise to sunset; six to six where the sun is unknown.
  const nowClockMs = (Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3))) * 60_000;
  const rise = sun?.sunriseMs ?? nowMs - nowClockMs + 6 * 3_600_000;
  const set = sun?.sunsetMs ?? rise + 12 * 3_600_000;
  const along = (ms: number) => (ms - rise) / (set - rise);
  const dots = items.flatMap((i) => {
    if (i.timelineDate !== today || !i.sortInstant || i.outcome === "skipped") return [];
    return [{ id: i.id, at: Math.min(1, Math.max(0, along(Date.parse(i.sortInstant)))) }];
  });
  const next = () => {
    if (!sun) return null;
    if (nowMs < sun.sunriseMs) return { label: "Sunrise" as const, ms: sun.sunriseMs };
    if (nowMs < sun.sunsetMs) return { label: "Sunset" as const, ms: sun.sunsetMs };
    const tomorrow = addDays(today, 1);
    const morning = sunOfDay(tomorrow, sunPlace(items, tomorrow, trip.atlasLocation)!);
    return morning && { label: "Sunrise" as const, ms: morning.sunriseMs };
  };
  const upcoming = next();
  return {
    phase: at ? skyPhase(nowMs, at) : phaseOfHour(hour),
    sun: upcoming && { label: upcoming.label, time: timeInZone(trip.timeZone, upcoming.ms) },
    now: along(nowMs),
    dots,
    along,
  };
}
