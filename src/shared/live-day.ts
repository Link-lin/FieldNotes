import type { ItemOutcome, PlanItemDTO, TripIdeaDTO } from "./dto";
import { haversineKm } from "./map-links";
import { isInPlan, isOpen } from "./outcome";
import { shiftLocalTime } from "./quick-add";
import { addDays, dateInZone, resolveLocal } from "./time";
import { comparePlanItems, lodgingNightsCount, resolveItemEndMs } from "./trip-insights";

const MIN_MS = 60_000;
const STEP_MIN = 5;
/** Breathing room kept between two events when nothing is known about the way between them. */
const UNKNOWN_GAP_MIN = 15;

export type LiveSlot = { item: PlanItemDTO; startMs: number; endMs: number };
export type LiveDay = {
  /** Under way right now. */
  current: LiveSlot | null;
  /** The next event still to start. */
  next: LiveSlot | null;
  /** Everything after `next`. */
  later: LiveSlot[];
  /** Open events without a time. */
  flexible: PlanItemDTO[];
  /** Ended, done or skipped. */
  passed: PlanItemDTO[];
  /** Minutes with nothing planned between now (or the end of `current`) and `next`. */
  openMinutes: number | null;
};

/** How long an event holds the live day. A stay is its check-in, however many nights it covers. */
export const liveEndMs = (item: PlanItemDTO, startMs: number) => resolveItemEndMs(item, startMs, 60, 20_160).endMs;

const minutesUp = (ms: number) => Math.max(1, Math.ceil(ms / MIN_MS));
const ceilStep = (minutes: number) => Math.ceil(minutes / STEP_MIN) * STEP_MIN;

/**
 * PLAN-11: what a day looks like from this minute, leaving out what was done or skipped. This is the one place that
 * says what is on now, what is next and how much time is open: everything that shows or says it reads this.
 */
export function buildLiveDay(items: readonly PlanItemDTO[], today: string, nowMs: number): LiveDay {
  const day: LiveDay = { current: null, next: null, later: [], flexible: [], passed: [], openMinutes: null };
  const slots = items.flatMap((item) => {
    const { timelineDate, sortInstant } = item;
    if (!timelineDate || timelineDate > today) return [];
    const startMs = sortInstant ? Date.parse(sortInstant) : Number.NaN;
    const endMs = Number.isFinite(startMs) ? liveEndMs(item, startMs) : null;
    // From an earlier day, only what is still going on past midnight belongs to this one.
    if (timelineDate < today && !(isOpen(item) && endMs !== null && endMs > nowMs)) return [];
    return [{ item, startMs, endMs }];
  });
  for (const { item, startMs, endMs } of slots.sort((a, b) => comparePlanItems(a.item, b.item))) {
    if (!isOpen(item)) day.passed.push(item);
    else if (endMs === null) day.flexible.push(item);
    else {
      const slot = { item, startMs, endMs };
      if (endMs <= nowMs) day.passed.push(item);
      else if (startMs > nowMs) {
        if (day.next) day.later.push(slot);
        else day.next = slot;
      } else if (day.current) {
        // Two events overlap right now: the one that started last is what the traveler moved on to.
        const [earlier, latest] = day.current.startMs <= startMs ? [day.current, slot] : [slot, day.current];
        day.passed.push(earlier.item);
        day.current = latest;
      } else day.current = slot;
    }
  }
  if (day.next) {
    const freeFrom = Math.max(nowMs, day.current?.endMs ?? nowMs);
    day.openMinutes = Math.max(0, Math.floor((day.next.startMs - freeFrom) / MIN_MS));
  }
  return day;
}

/** The open, timed events from now on, in order. */
export const openSlots = (day: LiveDay): LiveSlot[] =>
  [day.current, day.next, ...day.later].filter((s): s is LiveSlot => s !== null);

export const minutesUntil = (slot: LiveSlot, nowMs: number) => minutesUp(slot.startMs - nowMs);
export const minutesLeft = (slot: LiveSlot, nowMs: number) => minutesUp(slot.endMs - nowMs);

/** A flight or a booked event keeps its time; the rest of the day bends around it. */
export const isHeld = (item: PlanItemDTO) => item.type === "flight" || item.bookingStatus === "booked";

type Placed = Pick<PlanItemDTO, "coordinates">;
export type TravelMinutes = (from: PlanItemDTO, to: PlanItemDTO) => number | null;

/** Rough door-to-door minutes: a walk up to about a mile, otherwise a drive with time to park. */
export function estimateTravelMinutes(from: Placed, to: Placed): number | null {
  if (!from.coordinates || !to.coordinates) return null;
  const straight = haversineKm(
    [from.coordinates.latitude, from.coordinates.longitude],
    [to.coordinates.latitude, to.coordinates.longitude],
  );
  if (straight < 0.1) return 0;
  const road = straight * 1.3;
  if (road <= 1.5) return ceilStep((road / 4.8) * 60);
  const kmh = road < 10 ? 28 : road < 40 ? 45 : 65;
  return ceilStep((road / kmh) * 60 + 5);
}

/** Where the traveler is coming from: what is on, else the last place they were today, else where they slept. */
export function departurePoint(
  day: LiveDay,
  items: readonly PlanItemDTO[],
  sleptAt: string | null,
): PlanItemDTO | null {
  if (day.current) return day.current.item;
  const been = [...day.passed].reverse().find((i) => i.coordinates && isInPlan(i));
  return been ?? items.find((i) => i.id === sleptAt) ?? null;
}

export type LeaveBy = { atMs: number; about: boolean; overdue: boolean };

/**
 * PLAN-11: when to set off for an event. `routed` is the map's driving time where it has one; without it the time is
 * an estimate. Nothing when either end has no place, or they are the same place.
 */
export function leaveBy(
  to: LiveSlot,
  from: PlanItemDTO | null,
  nowMs: number,
  routed?: ReadonlyMap<string, number>,
): LeaveBy | null {
  if (!from || from.id === to.item.id) return null;
  const known = routed?.get(`${from.id}->${to.item.id}`);
  const minutes = known ?? estimateTravelMinutes(from, to.item);
  if (!minutes) return null;
  const atMs = to.startMs - minutes * MIN_MS;
  return { atMs, about: known === undefined, overdue: atMs <= nowMs };
}

export type DelayMove = { item: PlanItemDTO; from: string; to: string };
export type DelayClash = {
  item: PlanItemDTO;
  lateByMinutes: number;
  /** The movable event that runs into it; skipping that one would make it fit. */
  because: PlanItemDTO | null;
};
export type DelayPlan = {
  moves: DelayMove[];
  held: PlanItemDTO[];
  clashes: DelayClash[];
  /** Would slip past midnight, so it needs another day. */
  overflow: PlanItemDTO[];
};

/**
 * PLAN-11: pushes a day back by `delayMinutes`. Free time soaks up the delay before anything moves, a movable
 * event slides only as far as the one before it forces it to, and a held event stays put and reports a clash.
 * `skip` works the plan out again without that event.
 */
export function planDelay(
  slots: readonly LiveSlot[],
  delayMinutes: number,
  nowMs: number,
  { travel = estimateTravelMinutes, skip }: { travel?: TravelMinutes; skip?: string } = {},
): DelayPlan {
  const plan: DelayPlan = { moves: [], held: [], clashes: [], overflow: [] };
  // Checking in later is fine, so a stay neither moves nor blocks.
  const chain = slots.filter((s) => s.item.type !== "lodging");
  let prev: { item: PlanItemDTO; plannedEndMs: number; endMs: number; skippable: boolean } | null = null;

  for (const slot of chain) {
    const { item } = slot;
    if (item.id === skip) {
      // It takes no time, but a day that was to start with it is still behind from that start.
      prev ??= { item, plannedEndMs: slot.startMs, endMs: slot.startMs + delayMinutes * MIN_MS, skippable: false };
      continue;
    }
    let lateMin: number;
    if (!prev) {
      if (slot.startMs <= nowMs) {
        prev = { item, plannedEndMs: slot.endMs, endMs: slot.endMs + delayMinutes * MIN_MS, skippable: false };
        continue;
      }
      lateMin = delayMinutes;
    } else {
      const plannedGap = (slot.startMs - prev.plannedEndMs) / MIN_MS;
      const neededGap = Math.min(plannedGap, travel(prev.item, slot.item) ?? UNKNOWN_GAP_MIN);
      lateMin = Math.max(0, Math.ceil((prev.endMs - slot.startMs) / MIN_MS + neededGap));
    }

    if (isHeld(slot.item)) {
      if (lateMin > 0)
        plan.clashes.push({
          item: slot.item,
          lateByMinutes: lateMin,
          because: prev?.skippable ? prev.item : null,
        });
      else plan.held.push(slot.item);
      prev = { item, plannedEndMs: slot.endMs, endMs: slot.endMs, skippable: false };
      continue;
    }

    const shift = ceilStep(lateMin);
    if (shift > 0 && slot.item.localTime) {
      const to = shiftLocalTime(slot.item.localTime, shift);
      if (to) plan.moves.push({ item: slot.item, from: slot.item.localTime, to });
      else {
        plan.overflow.push(slot.item);
        continue;
      }
    }
    prev = { item, plannedEndMs: slot.endMs, endMs: slot.endMs + shift * MIN_MS, skippable: true };
  }
  return plan;
}

type Start = Pick<PlanItemDTO, "localDate" | "localTime" | "timeDisambiguation" | "outcome">;

export type ReplanChange = {
  id: string;
  /** What the person saw. The change applies while this still holds, whatever else was edited since. */
  expected: { localDate?: string | null; localTime?: string | null; outcome: ItemOutcome | null };
  localDate?: string | null;
  localTime?: string | null;
  timeDisambiguation?: PlanItemDTO["timeDisambiguation"];
  outcome?: ItemOutcome | null;
};

/**
 * PLAN-11: what a change still has to do to an event. Comparing values makes sending it twice harmless, and only
 * a change to the same thing by someone else is a conflict. A new start also clears the outcome, so it counts.
 */
export function replanStep(current: Start, change: ReplanChange) {
  const differs = <K extends keyof Start>(k: K) => change[k] !== undefined && change[k] !== current[k];
  const moves = differs("localDate") || differs("localTime") || differs("timeDisambiguation");
  const marks = differs("outcome");
  const conflict =
    (["localDate", "localTime"] as const).some((k) => differs(k) && change.expected[k] !== current[k]) ||
    ((marks || (moves && change.outcome === undefined)) && change.expected.outcome !== current.outcome);
  return { moves, marks, conflict };
}

const seen = ({ localDate, localTime, outcome }: PlanItemDTO) => ({ localDate, localTime, outcome });

export const delayChanges = (plan: DelayPlan): ReplanChange[] =>
  plan.moves.map((m) => ({ id: m.item.id, expected: seen(m.item), localTime: m.to }));

/** Puts events back as they were before a replan, expecting to find them as the replan left them. */
export function undoChanges(before: readonly PlanItemDTO[], saved: readonly PlanItemDTO[]): ReplanChange[] {
  const after = new Map(saved.map((s) => [s.id, s]));
  return before.flatMap((item) => {
    const now = after.get(item.id);
    if (!now) return [];
    const { id, outcome, localDate, localTime, timeDisambiguation } = item;
    const moved =
      localDate !== now.localDate || localTime !== now.localTime || timeDisambiguation !== now.timeDisambiguation;
    if (!moved && outcome === now.outcome) return [];
    const expected = item.type === "flight" ? { outcome: now.outcome } : seen(now);
    return [{ id, expected, outcome, ...(moved ? { localDate, localTime, timeDisambiguation } : {}) }];
  });
}

/** Why an event of one of two swapped days keeps its date. */
export type SwapStay = "flight" | "booked" | "stay" | "done" | "skipped" | "started" | "no_such_time";
export type SwapMove = {
  item: PlanItemDTO;
  to: string;
  /** When it would start there; nothing for an event without a time. */
  startMs: number | null;
  /** The clock reads this time twice on the new day, so it is taken as the first. */
  twice: boolean;
  /** The new start is already behind us. */
  past: boolean;
};
export type SwapPlan = {
  moves: SwapMove[];
  stays: { item: PlanItemDTO; why: SwapStay }[];
  /** A moved event that would run into another one. */
  overlaps: { item: PlanItemDTO; other: PlanItemDTO }[];
  changes: ReplanChange[];
};

const coversNight = (stay: PlanItemDTO, date: string) =>
  stay.localDate !== null &&
  stay.localDate <= date &&
  date < addDays(stay.localDate, lodgingNightsCount(stay.durationMinutes));

/**
 * PLAN-12: two days trade their events. Flights, stays and booked events keep their date, and so does whatever has
 * already happened; everything else moves and keeps its time. A day that is over takes no part.
 */
export function planSwap(
  items: readonly PlanItemDTO[],
  days: readonly [string, string],
  zone: string,
  nowMs: number,
): SwapPlan {
  const plan: SwapPlan = { moves: [], stays: [], overlaps: [], changes: [] };
  const [first, second] = days;
  const today = dateInZone(zone, nowMs);
  if (first === second || first < today || second < today) return plan;
  const starts = new Map<string, number>();
  for (const item of [...items].sort(comparePlanItems)) {
    const date = item.timelineDate;
    const onDay = date === first || date === second;
    if (item.type === "lodging") {
      if (onDay || days.some((d) => coversNight(item, d))) plan.stays.push({ item, why: "stay" });
      continue;
    }
    if (!onDay) continue;
    const startMs = item.sortInstant ? Date.parse(item.sortInstant) : null;
    const why: SwapStay | null =
      item.type === "flight"
        ? "flight"
        : item.outcome
          ? item.outcome
          : startMs !== null && startMs <= nowMs
            ? "started"
            : isHeld(item)
              ? "booked"
              : null;
    if (why) {
      plan.stays.push({ item, why });
      continue;
    }
    const to = date === first ? second : first;
    let timeDisambiguation = item.timeDisambiguation;
    let twice = false;
    if (item.localTime) {
      const at = item.timeZone ?? zone;
      let start = resolveLocal(to, item.localTime, at, null);
      if (!start.ok && start.reason === "gap") {
        plan.stays.push({ item, why: "no_such_time" });
        continue;
      }
      if (start.ok) timeDisambiguation = null;
      else {
        twice = !timeDisambiguation;
        timeDisambiguation ??= "earlier";
        start = resolveLocal(to, item.localTime, at, timeDisambiguation);
      }
      if (start.ok) starts.set(item.id, start.epochMs);
    }
    const newStart = starts.get(item.id);
    plan.moves.push({ item, to, startMs: newStart ?? null, twice, past: newStart !== undefined && newStart <= nowMs });
    plan.changes.push({ id: item.id, expected: seen(item), localDate: to, timeDisambiguation });
  }

  const moving = new Map(plan.moves.map((m) => [m.item.id, m]));
  const span = (item: PlanItemDTO) => {
    const startMs = starts.get(item.id) ?? (moving.has(item.id) ? Number.NaN : Date.parse(item.sortInstant ?? ""));
    return Number.isFinite(startMs) ? { startMs, endMs: liveEndMs(item, startMs) } : null;
  };
  const paired = new Set<string>();
  for (const { item } of plan.moves) {
    const mine = span(item);
    if (!mine) continue;
    for (const other of items) {
      // Events that moved together keep the distance they had. Checking in late is fine, so a stay is never in the way.
      if (other.id === item.id || other.type === "lodging" || !isInPlan(other)) continue;
      if (moving.get(other.id)?.to === moving.get(item.id)!.to || paired.has(`${other.id} ${item.id}`)) continue;
      const theirs = span(other);
      if (!theirs || theirs.startMs >= mine.endMs || mine.startMs >= theirs.endMs) continue;
      paired.add(`${item.id} ${other.id}`);
      plan.overlaps.push({ item, other });
    }
  }
  return plan;
}

const IDEA_MINUTES: Record<TripIdeaDTO["type"], number> = {
  meal: 75,
  activity: 90,
  transport: 30,
  lodging: 60,
  other: 60,
};
/** Less open time than the shortest idea takes is not free time. */
export const MIN_FREE_MINUTES = Math.min(...Object.values(IDEA_MINUTES));
export type FittingIdea = { idea: TripIdeaDTO; minutes: number };

/** The open time that starts now or when the current event ends: up to the next event, else to midnight. */
export function freeMinutes(day: LiveDay, nowHhmm: string): number {
  const [h, m] = nowHhmm.split(":").map(Number) as [number, number];
  return day.openMinutes ?? 1440 - (h * 60 + m);
}

/** Saved ideas that fit the open time, the ones people starred most first. */
export function ideasThatFit(ideas: readonly TripIdeaDTO[], openMinutes: number | null, limit = 3): FittingIdea[] {
  return ideas
    .filter((i) => i.type !== "lodging" && !i.id.startsWith("opt-"))
    .map((idea) => ({ idea, minutes: IDEA_MINUTES[idea.type] }))
    .filter(({ minutes }) => openMinutes === null || minutes <= openMinutes)
    .sort((a, b) => b.idea.starCount - a.idea.starCount || (a.idea.createdAt < b.idea.createdAt ? -1 : 1))
    .slice(0, limit);
}

/** "14:40" now becomes "15:00": the next quarter hour that leaves ten minutes to get going. */
export function nextStartTime(nowHhmm: string): string | null {
  const [h, m] = nowHhmm.split(":").map(Number) as [number, number];
  const at = Math.ceil((h * 60 + m + 10) / 15) * 15;
  return at < 1440 ? `${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")}` : null;
}
