import type { PlanItemDTO } from "@/shared/dto";
import { liveEndMs } from "@/shared/live-day";

export type RowState = "now" | "past" | "done" | "skipped" | null;

/** PLAN-11: how a timeline row reads at this moment. */
export function rowState(
  item: PlanItemDTO,
  today: string,
  nowMs: number | null,
  /** What `buildLiveDay` says is on now. */
  currentId?: string,
): RowState {
  if (item.outcome) return item.outcome;
  if (!item.timelineDate) return null;
  const startMs = item.sortInstant ? Date.parse(item.sortInstant) : Number.NaN;
  if (nowMs !== null && Number.isFinite(startMs)) {
    if (item.id === currentId) return "now";
    return liveEndMs(item, startMs) <= nowMs ? "past" : null;
  }
  return item.timelineDate < today ? "past" : null;
}
