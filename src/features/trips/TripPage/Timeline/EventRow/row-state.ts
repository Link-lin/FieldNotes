import type { PlanItemDTO } from "@/shared/dto";
import { resolveItemEndMs } from "@/shared/trip-insights";

export type RowState = "now" | "past" | "done" | "skipped" | null;

/** PLAN-11: how a timeline row reads at this moment. */
export function rowState(item: PlanItemDTO, today: string, nowMs: number | null): RowState {
  if (item.outcome) return item.outcome;
  if (!item.timelineDate) return null;
  const startMs = item.sortInstant ? Date.parse(item.sortInstant) : Number.NaN;
  if (nowMs !== null && Number.isFinite(startMs)) {
    if (resolveItemEndMs(item, startMs, 720, 20_160).endMs <= nowMs) return "past";
    if (startMs <= nowMs) return "now";
    return null;
  }
  return item.timelineDate < today ? "past" : null;
}
