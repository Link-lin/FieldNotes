import { MIN_FREE_MINUTES } from "@/shared/live-day";
import type { DayFreeWindow } from "@/shared/trip-insights";
import type { SunMark } from "@/shared/day-sun";

export type GapLine =
  { kind: "sun"; time: string; mark: SunMark } | { kind: "free"; time: string; window: DayFreeWindow };

const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

/** What is left of a free window at `now` (a wall clock, only for today), or null when too little is. */
export function freeFrom(window: DayFreeWindow, now: string | null): DayFreeWindow | null {
  if (!now || now <= window.startLocalTime) return window;
  return minutesOf(window.endLocalTime) - minutesOf(now) >= MIN_FREE_MINUTES
    ? { ...window, startLocalTime: now }
    : null;
}

/**
 * The quiet lines between a day's rows, in the order they happen: keyed by the row they come before, or the number of
 * rows for those after the last. `rows` are the rows' ids and wall clocks, in order.
 */
export function gapLines(
  rows: readonly { id: string | null; clock: string | null }[],
  sun: readonly SunMark[],
  freeWindows: readonly DayFreeWindow[],
  now: string | null,
): Map<number, GapLine[]> {
  const places = new Map<number, GapLine[]>();
  const put = (at: number, line: GapLine) => places.set(at, [...(places.get(at) ?? []), line]);
  for (const mark of sun) {
    const later = rows.findIndex((row) => row.clock && row.clock > mark.time);
    const at = later < 0 ? rows.length : later;
    // A sunrise before everything planned divides nothing.
    if (mark.label === "Sunrise" && at === 0) continue;
    put(at, { kind: "sun", time: mark.time, mark });
  }
  for (const window of freeWindows) {
    const after = rows.findIndex((row) => row.id === window.afterItemId);
    const left = freeFrom(window, now);
    if (after >= 0 && left) put(after + 1, { kind: "free", time: left.startLocalTime, window: left });
  }
  for (const lines of places.values()) lines.sort((a, b) => a.time.localeCompare(b.time));
  return places;
}
