"use client";

import type { PlanItemDTO, TripDetailDTO } from "@/shared/dto";
import { shiftLocalTime } from "@/shared/quick-add";
import { Button } from "@/components/ui/Button/Button";
import { EditSection } from "@/components/ui/EditSection/EditSection";
import { fmtDay, fmtShort } from "@/lib/format";
import { useInlineField } from "@/lib/use-inline-field";
import { dayTag, eventTimeText } from "../../trip-days";
import { saveEventFields, saveFailure, whenDraftOf, whenFields, type WhenDraft } from "../event-edit";
import { WhenFields } from "../WhenFields/WhenFields";
import styles from "./WhenSection.module.css";

type Props = { trip: TripDetailDTO["trip"]; item: PlanItemDTO; canEdit: boolean; onSaved: (item: PlanItemDTO) => void };

/** When a non-flight event happens, edited in place as one section (TRIP-10, PLAN-10). Moves and nudges offer Undo. */
export function WhenSection({ trip, item, canEdit, onSaved }: Props) {
  const save = async (next: WhenDraft, start: WhenDraft) => {
    const r = await saveEventFields(trip.id, item.id, whenFields(next), whenFields(start));
    if (!r.ok) return saveFailure(r);
    onSaved(r.item);
    return r;
  };
  const field = useInlineField<WhenDraft>({
    read: () => whenDraftOf(item),
    save: async (next, start) => {
      const r = await save(next, start);
      if (!r.ok) return r;
      const from = whenFields(start);
      const to = whenFields(next);
      if (from.localDate !== to.localDate) {
        return {
          ok: true,
          note: to.localDate ? `Moved to ${fmtShort(to.localDate)}.` : "Moved to Undated.",
          undo: () => save(start, next),
        };
      }
      if (from.localTime !== to.localTime && to.localTime) {
        return {
          ok: true,
          note: `Shifted to ${to.localTime}.`,
          undo: () => save(start, next),
        };
      }
      return { ok: true };
    },
  });

  const date = item.localDate;
  const minus30 = item.localTime ? shiftLocalTime(item.localTime, -30) : null;
  const plus30 = item.localTime ? shiftLocalTime(item.localTime, 30) : null;
  const nudgeBusy = field.status.state === "saving";

  function nudge(delta: number) {
    if (!item.localTime || nudgeBusy) return;
    const shifted = shiftLocalTime(item.localTime, delta);
    if (!shifted) return;
    const current = whenDraftOf(item);
    void field.saveNow({ ...current, time: shifted, choice: "" });
  }

  return (
    <EditSection
      title="When"
      canEdit={canEdit}
      editing={field.editing}
      onEdit={field.open}
      onCancel={field.cancel}
      onSave={() => void field.commit()}
      status={field.status}
      onUndo={() => void field.undo()}
      view={
        <div className={styles.lines}>
          <p>{date ? `${dayTag(trip, date)} · ${fmtDay(date)}` : "No date yet. It's listed under Undated."}</p>
          {date ? <p className={styles.sub}>{eventTimeText(item, trip.timeZone)}</p> : null}
          {canEdit && date && item.localTime ? (
            <div className={styles.nudges}>
              <Button
                variant="quiet"
                className={styles.nudgeBtn}
                disabled={nudgeBusy || !minus30}
                data-when-nudge="-30"
                onClick={() => nudge(-30)}
              >
                −30m
              </Button>
              <Button
                variant="quiet"
                className={styles.nudgeBtn}
                disabled={nudgeBusy || !plus30}
                data-when-nudge="+30"
                onClick={() => nudge(30)}
              >
                +30m
              </Button>
            </div>
          ) : null}
        </div>
      }
    >
      <WhenFields
        value={field.draft}
        onChange={(patch) => field.setDraft((d) => ({ ...d, ...patch }))}
        tripZone={trip.timeZone}
        tripDates={trip}
        currentZone={item.timeZone}
        itemType={item.type}
        error={field.error}
      />
    </EditSection>
  );
}
