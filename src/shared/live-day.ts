import type { ItemOutcome, PlanItemDTO, TripIdeaDTO } from "./dto";
import { haversineKm } from "./map-links";
import { isOpen } from "./outcome";
import { shiftLocalTime } from "./quick-add";
import { comparePlanItems, resolveItemEndMs } from "./trip-insights";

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

const minutesUp = (ms: number) => Math.max(1, Math.ceil(ms / MIN_MS));
const ceilStep = (minutes: number) => Math.ceil(minutes / STEP_MIN) * STEP_MIN;

/** PLAN-11: what a day looks like from this minute, leaving out what was done or skipped. */
export function buildLiveDay(items: readonly PlanItemDTO[], today: string, nowMs: number): LiveDay {
  const day: LiveDay = { current: null, next: null, later: [], flexible: [], passed: [], openMinutes: null };
  for (const item of items.filter((i) => i.timelineDate === today).sort(comparePlanItems)) {
    const startMs = item.sortInstant ? Date.parse(item.sortInstant) : Number.NaN;
    if (!isOpen(item)) day.passed.push(item);
    else if (!Number.isFinite(startMs)) day.flexible.push(item);
    else {
      const slot = { item, startMs, endMs: resolveItemEndMs(item, startMs, 720, 20_160).endMs };
      if (slot.endMs <= nowMs) day.passed.push(item);
      else if (startMs > nowMs) {
        if (day.next) day.later.push(slot);
        else day.next = slot;
      } else if (day.current) {
        // Two events overlap right now: the one that started last is what the traveler moved on to.
        day.passed.push(day.current.item);
        day.current = slot;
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

const IDEA_MINUTES: Record<TripIdeaDTO["type"], number> = {
  meal: 75,
  activity: 90,
  transport: 30,
  lodging: 60,
  other: 60,
};
export type FittingIdea = { idea: TripIdeaDTO; minutes: number };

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
