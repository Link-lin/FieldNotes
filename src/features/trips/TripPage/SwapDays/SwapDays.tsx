"use client";

import { useId, useState } from "react";
import type { PlanItemDTO, TripDayNoteDTO } from "@/shared/dto";
import { planSwap, type SwapMove, type SwapStay } from "@/shared/live-day";
import { eventHours, hoursSentence, type OpeningHoursDTO } from "@/shared/opening-hours";
import { Button } from "@/components/ui/Button/Button";
import { Field } from "@/components/ui/Field/Field";
import { Modal, ModalActions } from "@/components/ui/Modal/Modal";
import { fmtDay, fmtShort } from "@/lib/format";
import type { useEventChanges } from "../../event-changes";
import { eventTimeText } from "../../trip-days";
import styles from "./SwapDays.module.css";

const WHY: Record<SwapStay, string> = {
  flight: "flight",
  booked: "booked",
  stay: "stay",
  done: "done",
  skipped: "skipped",
  started: "already started",
  no_such_time: "the clocks skip that time on the other day",
};

/** PLAN-12: pick the other day, see what trades places and what stays, then swap. */
export function SwapDays({
  from,
  initial,
  choices,
  items,
  dayNotes,
  tripZone,
  nowMs,
  listed,
  changes,
  onClose,
}: {
  from: string;
  /** The day chosen to begin with, when the panel was opened for one. */
  initial?: string;
  /** The days it can trade with. */
  choices: readonly string[];
  items: readonly PlanItemDTO[];
  dayNotes: Record<string, TripDayNoteDTO>;
  tripZone: string;
  nowMs: number;
  listed: OpeningHoursDTO;
  changes: ReturnType<typeof useEventChanges>;
  onClose: () => void;
}) {
  const id = useId();
  const [other, setOther] = useState(() => initial ?? choices.find((d) => d > from) ?? choices[0]!);
  const plan = planSwap(items, [from, other], tripZone, nowMs);
  const moving = (to: string) => plan.moves.filter((m) => m.to === to);
  const notes = [from, other].flatMap((date) => {
    const { title, note } = dayNotes[date] ?? {};
    const said = [title, note].filter(Boolean).join(" · ");
    return said ? [{ date, said }] : [];
  });

  function swap() {
    const byId = new Map(items.map((i) => [i.id, i]));
    void changes.replanMany(
      plan.changes.map(({ id, localDate, timeDisambiguation }) => [byId.get(id)!, { localDate, timeDisambiguation }]),
      `Swapped ${fmtShort(from)} and ${fmtShort(other)}.`,
      { whole: true },
    );
    onClose();
  }

  const row = ({ item, to, twice, past }: SwapMove) => {
    const closed = eventHours(listed, item, { date: to, time: item.localTime });
    return (
      <li key={item.id} data-swap-move={item.id}>
        {item.title} <span className="muted">{eventTimeText(item, tripZone)}</span>
        {twice ? <span className={styles.warn}>That time happens twice there; the first is used.</span> : null}
        {past ? <span className={styles.warn}>That time has already passed.</span> : null}
        {closed ? (
          <span className={styles.warn} data-swap-listed={item.id}>
            {hoursSentence(closed.name, closed.note)}
          </span>
        ) : null}
      </li>
    );
  };

  return (
    <Modal title="Swap days" onClose={onClose} triggerSelector={`[data-day-menu="${from}"]`}>
      {(close) => (
        <div className={styles.swap} data-swap-days>
          <Field label={`Swap ${fmtDay(from)} with`} htmlFor={id}>
            <select id={id} value={other} onChange={(e) => setOther(e.target.value)}>
              {choices.map((d) => (
                <option key={d} value={d}>
                  {fmtDay(d)}
                </option>
              ))}
            </select>
          </Field>
          <div className={styles.result} aria-live="polite">
            {[[other, moving(other)] as const, [from, moving(from)] as const].map(([to, list]) =>
              list.length ? (
                <section key={to}>
                  <h3>Moves to {fmtDay(to)}</h3>
                  <ul>{list.map(row)}</ul>
                </section>
              ) : null,
            )}
            {plan.moves.length ? null : <p>Nothing on these two days can move.</p>}
            {plan.stays.length ? (
              <section>
                <h3>Stays where it is</h3>
                <ul>
                  {plan.stays.map(({ item, why }) => (
                    <li key={item.id} data-swap-stay={item.id}>
                      {item.title}{" "}
                      <span className="muted">
                        {item.timelineDate ? `${fmtShort(item.timelineDate)} · ` : ""}
                        {WHY[why]}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            {plan.overlaps.length ? (
              <section className={styles.warn}>
                <h3>Overlaps</h3>
                <ul>
                  {plan.overlaps.map(({ item, other: blocker }) => (
                    <li key={`${item.id} ${blocker.id}`} data-swap-overlap={item.id}>
                      {item.title} would overlap {blocker.title}.
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            {notes.length ? (
              <section data-swap-notes>
                <h3>Day titles and notes stay with their day</h3>
                <ul>
                  {notes.map(({ date, said }) => (
                    <li key={date}>
                      <span className="muted">{fmtShort(date)}</span> {said}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </div>
          <ModalActions>
            <Button type="button" variant="quiet" onClick={close}>
              Cancel
            </Button>
            <Button type="button" variant="fill" data-swap-apply disabled={!plan.moves.length} onClick={swap}>
              Swap days
            </Button>
          </ModalActions>
        </div>
      )}
    </Modal>
  );
}
