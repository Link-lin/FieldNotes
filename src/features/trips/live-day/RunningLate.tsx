"use client";

import { useState } from "react";
import type { PlanItemDTO } from "@/shared/dto";
import {
  delayChanges,
  estimateTravelMinutes,
  openSlots,
  planDelay,
  type ReplanChange,
  type TravelMinutes,
} from "@/shared/live-day";
import { eventHours, hoursSentence } from "@/shared/opening-hours";
import { addDays, timeInZone } from "@/shared/time";
import { cx } from "@/lib/cx";
import { plural } from "@/lib/format";
import { lasting, type LiveContext } from "./sky";
import type { useEventChanges } from "../event-changes";
import styles from "./SkyCard.module.css";

const AMOUNTS = [
  [15, "15 min"],
  [30, "30 min"],
  [60, "1 hour"],
] as const;

type Step = [PlanItemDTO, Omit<ReplanChange, "id" | "expected">];

const minutesBetween = (from: string, to: string) => {
  const of = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  return of(to) - of(from);
};

/** PLAN-11: what running late does to the rest of the day, worked out as soon as an amount is picked. */
export function RunningLate({
  context,
  start,
  changes,
  onClose,
}: {
  context: LiveContext;
  /** The amount already said, if any. */
  start: number | null;
  changes: ReturnType<typeof useEventChanges>;
  onClose: () => void;
}) {
  const { live, nowMs, today, trip, routed, openingHours = {} } = context;
  const [delay, setDelay] = useState(start);
  const [skip, setSkip] = useState<PlanItemDTO | null>(null);
  const [tomorrow, setTomorrow] = useState<ReadonlySet<string>>(new Set());
  const [said, setSaid] = useState(start);
  if (said !== start) {
    // Said again with another amount while this was open.
    setSaid(start);
    setDelay(start);
    setSkip(null);
    setTomorrow(new Set());
  }

  const travel: TravelMinutes = (a, b) => routed?.get(`${a.id}->${b.id}`) ?? estimateTravelMinutes(a, b);
  const slots = openSlots(live);
  const plan = delay === null ? null : planDelay(slots, delay, nowMs, { travel, skip: skip?.id });
  const startOf = (item: PlanItemDTO) => timeInZone(trip.timeZone, slots.find((s) => s.item.id === item.id)!.startMs);
  const nextDay = addDays(today, 1);
  const canPostpone = nextDay <= trip.endDate;
  const postponed = plan?.overflow.filter((i) => tomorrow.has(i.id)) ?? [];
  const moved = (plan?.moves.length ?? 0) + postponed.length;
  const nothing = plan && !skip && !plan.moves.length && !plan.clashes.length && !plan.overflow.length;
  // PLAN-13: what would land on a time its place is not listed as open.
  const newTimes = new Map(plan ? delayChanges(plan).map(({ id, localTime }) => [id, localTime]) : []);
  const closed = [
    ...(plan?.moves.map(({ item }) => ({ item, date: today, time: newTimes.get(item.id)! })) ?? []),
    ...postponed.map((item) => ({ item, date: nextDay, time: item.localTime })),
  ].flatMap(({ item, date, time }) => {
    const said = eventHours(openingHours, item, { date, time });
    return said ? [{ item, text: hoursSentence(said.name, said.note) }] : [];
  });

  function choose(minutes: number) {
    setDelay(minutes);
    setSkip(null);
    setTomorrow(new Set());
  }

  function apply() {
    if (!plan) return;
    const byId = new Map(slots.map((s) => [s.item.id, s.item]));
    const steps: Step[] = delayChanges(plan).map(({ id, localTime }) => [byId.get(id)!, { localTime }]);
    if (skip) steps.push([skip, { outcome: "skipped" }]);
    for (const item of postponed) steps.push([item, { localDate: nextDay, timeDisambiguation: null }]);
    const upTo = Math.max(0, ...plan.moves.map((m) => minutesBetween(m.from, m.to)));
    const shifted = moved ? `${plural(moved, "event")}${upTo ? ` by up to ${lasting(upTo)}` : ""}` : "";
    const done = skip ? `Skipped "${skip.title}"${shifted ? ` and moved ${shifted}` : ""}.` : `Moved ${shifted}.`;
    void changes.replanMany(steps, done);
    onClose();
  }

  return (
    <div
      className={styles.late}
      data-running-late
      role="group"
      aria-label="Running late"
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        onClose();
      }}
    >
      <p className={styles.lateAsk}>How late are you?</p>
      <div className={styles.actions}>
        {AMOUNTS.map(([minutes, label]) => (
          <button
            key={minutes}
            type="button"
            className={cx(styles.button, delay === minutes && styles.solid)}
            aria-pressed={delay === minutes}
            data-late={minutes}
            autoFocus={delay === null && minutes === 15}
            onClick={() => choose(minutes)}
          >
            {label}
          </button>
        ))}
        {delay !== null && !AMOUNTS.some(([m]) => m === delay) ? (
          <span className={cx(styles.button, styles.solid)}>{lasting(delay)}</span>
        ) : null}
      </div>
      <div aria-live="polite">
        {plan ? (
          <ul className={styles.result}>
            {nothing ? <li>You have enough slack. Nothing needs to move.</li> : null}
            {skip ? (
              <li>
                {skip.title} is skipped.{" "}
                <button type="button" className={styles.inline} onClick={() => setSkip(null)}>
                  Keep it
                </button>
              </li>
            ) : null}
            {plan.moves.map((m) => (
              <li key={m.item.id} data-late-move={m.item.id}>
                {m.item.title} {m.from} → {m.to}
              </li>
            ))}
            {closed.map(({ item, text }) => (
              <li key={item.id} className={styles.clash} data-late-listed={item.id}>
                {text}
                <button type="button" className={styles.button} data-late-skip-listed onClick={() => setSkip(item)}>
                  Skip {item.title}
                  {skip ? " instead" : ""}
                </button>
              </li>
            ))}
            {plan.held.map((item) => (
              <li key={item.id}>
                {item.title} stays at {startOf(item)} ({item.type === "flight" ? "flight" : "booked"})
              </li>
            ))}
            {plan.clashes.map(({ item, lateByMinutes, because }) => (
              <li key={item.id} className={styles.clash} data-late-clash={item.id}>
                You would reach {item.title} {lasting(lateByMinutes)} late.
                {because ? (
                  <button type="button" className={styles.button} data-late-skip onClick={() => setSkip(because)}>
                    Skip {because.title} instead
                  </button>
                ) : null}
              </li>
            ))}
            {plan.overflow.map((item) => (
              <li key={item.id} className={styles.clash}>
                {item.title} would run past midnight{tomorrow.has(item.id) ? " and moves to tomorrow." : "."}
                {canPostpone ? (
                  <button
                    type="button"
                    className={styles.button}
                    aria-pressed={tomorrow.has(item.id)}
                    onClick={() =>
                      setTomorrow((now) => {
                        const next = new Set(now);
                        if (!next.delete(item.id)) next.add(item.id);
                        return next;
                      })
                    }
                  >
                    Move to tomorrow
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      <div className={styles.actions}>
        {moved || skip ? (
          <button type="button" className={cx(styles.button, styles.solid)} data-late-apply onClick={apply}>
            {moved ? `Move ${plural(moved, "event")}` : `Skip ${skip!.title}`}
          </button>
        ) : null}
        <button type="button" className={styles.button} data-late-cancel onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}
