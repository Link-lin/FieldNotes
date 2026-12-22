"use client";

import { useEffect, useRef, useState } from "react";
import type { TripIdeaDTO } from "@/shared/dto";
import { freeMinutes, ideasThatFit, MIN_FREE_MINUTES, nextStartTime, type FittingIdea } from "@/shared/live-day";
import { timeInZone } from "@/shared/time";
import { herePlace, isIndoors, placeForecast, rainTimes, rainWindows, rainWord } from "@/shared/weather";
import { Button } from "@/components/ui/Button/Button";
import { Field } from "@/components/ui/Field/Field";
import { SidePanel } from "@/components/ui/SidePanel/SidePanel";
import { prefersReducedMotion } from "@/lib/dom";
import { lasting, type LiveContext } from "./sky";
import type { useEventChanges } from "../event-changes";
import styles from "./SomethingElse.module.css";

const SHUFFLE = { step: 90, steps: 8 };

/** One of them at random, the more starred the likelier. */
function pickByStars(fitting: readonly FittingIdea[]): FittingIdea {
  let at = Math.random() * fitting.reduce((sum, f) => sum + f.idea.starCount + 1, 0);
  return fitting.find((f) => (at -= f.idea.starCount + 1) < 0) ?? fitting[0]!;
}

/** PLAN-11: what else to do with the time there is. Everything but asking the AI works without a connection. */
export function SomethingElse({
  context,
  ideas,
  changes,
  onPromoteIdea,
  onAskForOptions,
  onClose,
}: {
  context: LiveContext;
  ideas: readonly TripIdeaDTO[];
  changes: ReturnType<typeof useEventChanges>;
  onPromoteIdea: (idea: TripIdeaDTO, date: string, time: string) => Promise<string | null>;
  onAskForOptions?: (question: string) => void;
  onClose: () => void;
}) {
  const { live, today, nowMs, trip } = context;
  const { next, openMinutes } = live;
  const [picked, setPicked] = useState<{ shown: FittingIdea; settled: boolean } | null>(null);
  const [clash, setClash] = useState<FittingIdea | null>(null);
  const [did, setDid] = useState("");
  const [error, setError] = useState<string | null>(null);
  const shuffle = useRef<number | null>(null);
  useEffect(() => () => window.clearInterval(shuffle.current ?? undefined), []);

  const clock = timeInZone(trip.timeZone, nowMs);
  const start = nextStartTime(clock);
  const free = freeMinutes(live, clock);
  // Rain due in the open time: what is known to be indoors goes first.
  const { forecast, items } = context;
  const here = forecast ? placeForecast(forecast, herePlace(trip, items, today, nowMs)) : null;
  const rain = here && rainWindows(here, forecast!.from, nowMs, nowMs + free * 60_000)[0];
  const indoors = new Set(rain ? ideas.filter((i) => isIndoors(i.title, i.location, i.notes)).map((i) => i.id) : []);
  const all = ideasThatFit(ideas, free, ideas.length).sort(
    (a, b) => Number(indoors.has(b.idea.id)) - Number(indoors.has(a.idea.id)),
  );
  const fitting = all.slice(0, 3);
  const under = all.filter((f) => indoors.has(f.idea.id));
  const title =
    next && openMinutes !== null && openMinutes >= MIN_FREE_MINUTES
      ? `You have ${lasting(openMinutes)} before ${next.item.title}`
      : next
        ? `${next.item.title} is next`
        : "The rest of today is open";

  async function place(idea: TripIdeaDTO, skipNext: boolean) {
    if (skipNext && next) void changes.setOutcome(next.item, "skipped");
    const refused = await onPromoteIdea(idea, today, start!);
    if (refused) setError(refused);
    else onClose();
  }

  function doNow({ idea, minutes }: FittingIdea) {
    if (next && start) {
      const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
      const startsMs = nowMs + (minutesOf(start) - minutesOf(clock)) * 60_000;
      if (startsMs + minutes * 60_000 > next.startMs) return setClash({ idea, minutes });
    }
    void place(idea, false);
  }

  function pick() {
    setClash(null);
    const pool = under.length >= 2 ? under : all;
    const chosen = pickByStars(pool);
    if (prefersReducedMotion()) return setPicked({ shown: chosen, settled: true });
    let step = 0;
    window.clearInterval(shuffle.current ?? undefined);
    shuffle.current = window.setInterval(() => {
      step += 1;
      const settled = step >= SHUFFLE.steps;
      if (settled) window.clearInterval(shuffle.current!);
      setPicked({ shown: settled ? chosen : pool[step % pool.length]!, settled });
    }, SHUFFLE.step);
  }

  const row = (f: FittingIdea, key: string) => (
    <li key={key} className={styles.idea}>
      <span>
        <strong>{f.idea.title}</strong>{" "}
        <span className={styles.length}>
          {indoors.has(f.idea.id) ? "Indoors · " : null}about {lasting(f.minutes)}
        </span>
      </span>
      <Button variant="fill" disabled={!start} data-do-now={f.idea.id} onClick={() => doNow(f)}>
        Do this now
      </Button>
    </li>
  );

  return (
    <SidePanel
      open
      size="sheet"
      labelledBy="else-title"
      closeLabel="Close"
      onClose={onClose}
      bar={
        <h2 className={styles.title} id="else-title">
          {title}
        </h2>
      }
      triggerSelector='[data-sky-action="else"]'
    >
      <div className={styles.body} data-something-else>
        {start ? null : <p>It’s too late in the day to start something new.</p>}
        {error ? <p role="alert">{error}</p> : null}
        {clash && next ? (
          <div className={styles.clash} role="alert">
            <p>Skip {next.item.title}?</p>
            <div className={styles.row}>
              <Button variant="fill" data-clash-skip onClick={() => void place(clash.idea, true)}>
                Skip it and do this
              </Button>
              <Button variant="quiet" data-clash-keep onClick={() => void place(clash.idea, false)}>
                Keep both
              </Button>
            </div>
          </div>
        ) : null}
        <section>
          <h3 className={styles.heading}>From your ideas</h3>
          {rain ? (
            <p className={styles.rain} data-else-rain>
              {rainWord(rain.kind)} likely {rainTimes([rain], today, trip.timeZone, nowMs)}
              {under.length ? ", so indoor ideas come first." : "."}
            </p>
          ) : null}
          {fitting.length ? (
            <ul className={styles.ideas}>{fitting.map((f) => row(f, f.idea.id))}</ul>
          ) : (
            <p className={styles.length}>No saved idea fits this time.</p>
          )}
          {all.length > 1 ? (
            <Button data-pick onClick={pick}>
              {picked ? "Pick again" : "Pick for us"}
            </Button>
          ) : null}
          {picked ? (
            <ul className={styles.picked} aria-live="polite">
              {picked.settled ? (
                row(picked.shown, "picked")
              ) : (
                <li className={styles.idea}>{picked.shown.idea.title}</li>
              )}
            </ul>
          ) : null}
        </section>
        <form
          className={styles.row}
          onSubmit={(e) => {
            e.preventDefault();
            if (!did.trim()) return;
            void changes.logDone(did.trim().slice(0, 200), today, clock);
            onClose();
          }}
        >
          <Field label="What did you do instead?" htmlFor="else-did" className={styles.field}>
            <input
              id="else-did"
              value={did}
              maxLength={200}
              data-did-instead
              onChange={(e) => setDid(e.target.value)}
            />
          </Field>
          <Button type="submit" variant="fill" disabled={!did.trim()}>
            Log it
          </Button>
        </form>
        {onAskForOptions ? (
          <Button
            variant="outline"
            data-ask-options
            onClick={() => {
              onClose();
              onAskForOptions(`${title}. What are one or two good options for that time?`);
            }}
          >
            Ask for options
          </Button>
        ) : null}
      </div>
    </SidePanel>
  );
}
