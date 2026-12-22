import { useToast } from "@/components/ui/Toast/Toast";
import { fmtShort } from "@/lib/format";
import { outbox } from "@/lib/outbox-client";
import { newDeviceId } from "@/lib/device-id";
import { itemFromInput, replanned } from "@/lib/outbox-view";
import type { ItemOutcome, PlanItemDTO, TripDetailDTO } from "@/shared/dto";
import type { ReplanChange } from "@/shared/live-day";
import { shiftLocalTime } from "@/shared/quick-add";

type Step = Omit<ReplanChange, "id" | "expected">;
export type ChangedTrip = Pick<TripDetailDTO["trip"], "id" | "title" | "timeZone">;

/**
 * PLAN-11, TRIP-13: skipping, finishing, moving and shifting events. Each goes through the queue, so it works without
 * internet, and offers Undo.
 */
export function useEventChanges({ id: tripId, title: tripTitle, timeZone }: ChangedTrip) {
  const toast = useToast();

  async function replanMany(
    steps: ReadonlyArray<readonly [PlanItemDTO, Step]>,
    done: string,
    { whole }: { whole?: boolean } = {},
  ) {
    const changes: ReplanChange[] = steps.map(([{ id, localDate, localTime, outcome }, to]) => ({
      id,
      expected: { localDate, localTime, outcome },
      ...to,
    }));
    const { id } = await outbox.add({
      tripId,
      tripTitle,
      label: done,
      change: {
        kind: "replan",
        changes,
        before: steps.map(([item]) => item),
        after: steps.map(([item], i) => replanned(item, changes[i]!, timeZone)),
        whole,
      },
    });
    toast({ message: done, actionLabel: "Undo", onAction: () => void outbox.undo(id) });
  }
  const replan = (item: PlanItemDTO, to: Step, done: string) => replanMany([[item, to]], done);

  /** What was done instead of the plan: an event at this time, already done. */
  async function logDone(title: string, localDate: string, localTime: string) {
    const item = {
      id: newDeviceId(),
      type: "activity" as const,
      title,
      location: null,
      notes: null,
      links: [],
      mapUrl: null,
      bookingStatus: "not_required" as const,
      bookingDueDate: null,
      plannedPrice: null,
      paidPrice: null,
      confirmationRef: null,
      localDate,
      localTime,
      timeZone: null,
      timeDisambiguation: null,
      durationMinutes: null,
    };
    const added = itemFromInput(item, timeZone, new Date().toISOString());
    const about = { tripId, tripTitle };
    await outbox.add({ ...about, label: `Add "${title}"`, change: { kind: "addEvent", item } });
    const change: ReplanChange = { id: item.id, expected: { localDate, localTime, outcome: null }, outcome: "done" };
    await outbox.add({
      ...about,
      label: `"${title}" is done.`,
      change: { kind: "replan", changes: [change], before: [added], after: [replanned(added, change, timeZone)] },
    });
    toast({ message: `Added "${title}" as done.`, quiet: true });
  }

  return {
    replanMany,
    logDone,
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
