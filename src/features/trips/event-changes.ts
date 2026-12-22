import { useToast } from "@/components/ui/Toast/Toast";
import { fmtShort } from "@/lib/format";
import { outbox } from "@/lib/outbox-client";
import { replanned } from "@/lib/outbox-view";
import type { ItemOutcome, PlanItemDTO, TripDetailDTO } from "@/shared/dto";
import type { ReplanChange } from "@/shared/live-day";
import { shiftLocalTime } from "@/shared/quick-add";

export type ChangedTrip = Pick<TripDetailDTO["trip"], "id" | "title" | "timeZone">;

/**
 * PLAN-11, TRIP-13: skipping, finishing, moving and shifting events. Each goes through the queue, so it works without
 * internet, and offers Undo.
 */
export function useEventChanges({ id: tripId, title: tripTitle, timeZone }: ChangedTrip) {
  const toast = useToast();

  async function replan(item: PlanItemDTO, to: Omit<ReplanChange, "id" | "expected">, done: string) {
    const { localDate, localTime, outcome } = item;
    const change: ReplanChange = { id: item.id, expected: { localDate, localTime, outcome }, ...to };
    const { id } = await outbox.add({
      tripId,
      tripTitle,
      label: done,
      change: { kind: "replan", changes: [change], before: [item], after: [replanned(item, change, timeZone)] },
    });
    toast({ message: done, actionLabel: "Undo", onAction: () => void outbox.undo(id) });
  }

  return {
    setOutcome(item: PlanItemDTO, outcome: ItemOutcome | null) {
      const said =
        outcome === "skipped"
          ? `Skipped "${item.title}".`
          : outcome === "done"
            ? `"${item.title}" is done.`
            : `"${item.title}" is back in the plan.`;
      return replan(item, { outcome }, said);
    },
    moveToDay(item: PlanItemDTO, date: string | null) {
      if (item.flightDetails || item.localDate === date) return;
      return replan(
        item,
        { localDate: date, localTime: date ? item.localTime : null, timeDisambiguation: null },
        `Moved "${item.title}" to ${date ? fmtShort(date) : "Undated"}.`,
      );
    },
    shift(item: PlanItemDTO, minutes: number) {
      if (item.flightDetails || !item.localDate || !item.localTime) return;
      const localTime = shiftLocalTime(item.localTime, minutes);
      if (!localTime) return void toast({ message: "Can’t shift past midnight on the same day." });
      return replan(item, { localTime, timeDisambiguation: null }, `Shifted "${item.title}" to ${localTime}.`);
    },
  };
}
