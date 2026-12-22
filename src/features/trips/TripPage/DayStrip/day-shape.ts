import type { PlanItemDTO } from "@/shared/dto";
import { resolveItemEndMs } from "@/shared/trip-insights";
import { liveEndMs } from "@/shared/live-day";

/** The line under a day in the strip runs from 06:00 to 24:00. */
const FROM_MIN = 6 * 60;
const TO_MIN = 24 * 60;
export const SHAPE_WIDTH = 68;
const MIN_BAR = 5;

export type ShapeBar = { id: string; x: number; width: number; state: "past" | "now" | "ahead" | "skipped" };

const startClock = (item: PlanItemDTO) =>
  item.flightDetails ? item.flightDetails.departure.localDateTime?.slice(11, 16) : item.localTime;

/** TRIP-2: one bar for each timed event of a day, where it is on the clock and as wide as it is long. */
export function dayShape(
  items: readonly PlanItemDTO[],
  nowMs: number | null,
  /** What `buildLiveDay` says is on now. */
  currentId?: string,
): ShapeBar[] {
  const perMinute = SHAPE_WIDTH / (TO_MIN - FROM_MIN);
  return items.flatMap((item) => {
    const clock = startClock(item);
    const startMs = item.sortInstant ? Date.parse(item.sortInstant) : Number.NaN;
    if (!clock || !Number.isFinite(startMs)) return [];
    const startMin = Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
    const { endMs } = resolveItemEndMs(item, startMs, 60, TO_MIN - FROM_MIN);
    const width = Math.max(MIN_BAR, Math.min(SHAPE_WIDTH, ((endMs - startMs) / 60_000) * perMinute));
    const x = Math.min(SHAPE_WIDTH - width, Math.max(0, (startMin - FROM_MIN) * perMinute));
    const state: ShapeBar["state"] =
      item.outcome === "skipped"
        ? "skipped"
        : item.id === currentId
          ? "now"
          : item.outcome === "done" || (nowMs !== null && liveEndMs(item, startMs) <= nowMs)
            ? "past"
            : "ahead";
    return [{ id: item.id, x, width, state }];
  });
}
