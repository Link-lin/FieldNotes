"use client";

import { useRouter } from "next/navigation";
import type { TripSummaryDTO } from "@/shared/dto";
import { EditSection } from "@/components/ui/EditSection/EditSection";
import { DateRangeField } from "@/components/ui/DateRangeField/DateRangeField";
import { dayRangeLabel, plural } from "@/lib/format";
import { useInlineField } from "@/lib/use-inline-field";
import { newlyOutside } from "../date-range";
import { saveTripFields, tripFailure } from "../../trip-edit";

type Dates = { startDate: string; endDate: string };
type Props = {
  tripId: string;
  dates: Dates;
  dayCount: number;
  itemDates: string[];
  onSaved?: (trip: TripSummaryDTO) => void;
};

/** DASH-6: the trip's start and end, edited in place. Events keep their dates; those the new range leaves out are counted. */
export function DatesSection({ tripId, dates, dayCount, itemDates, onSaved }: Props) {
  const router = useRouter();
  const field = useInlineField<Dates>({
    read: () => ({ startDate: dates.startDate, endDate: dates.endDate }),
    save: async (next, start) => {
      const r = await saveTripFields(tripId, next, start);
      if (!r.ok) return tripFailure(r);
      if (onSaved) onSaved(r.trip);
      else router.refresh();
      const out = newlyOutside(itemDates, start, next);
      return {
        ok: true,
        note: out
          ? `Saved. ${plural(out, "event")} now ${out === 1 ? "falls" : "fall"} outside the trip dates; ${out === 1 ? "it stays" : "they stay"} on the trip.`
          : undefined,
      };
    },
  });
  const err = (path: string) => field.error(path);
  const out = field.editing ? newlyOutside(itemDates, dates, field.draft) : 0;

  return (
    <EditSection
      title="Dates"
      canEdit
      editing={field.editing}
      onEdit={field.open}
      onCancel={field.cancel}
      onSave={() => void field.commit()}
      status={field.status}
      view={
        <p>
          {dayRangeLabel(dates)} · {plural(dayCount, "day")}
        </p>
      }
    >
      <DateRangeField
        label="Dates"
        hideLabel
        idPrefix="td-"
        value={field.draft}
        onChange={(patch) => field.setDraft((d) => ({ ...d, ...patch }))}
        startError={err("startDate")}
        endError={err("endDate")}
      />
      {out ? (
        <p className="note" role="status">
          {plural(out, "event")} will fall outside these dates. They stay on the trip, marked as outside the trip dates.
        </p>
      ) : null}
    </EditSection>
  );
}
