"use client";

import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { PlanItemDTO, TripIdeaDTO } from "@/shared/dto";
import { hoursClaim, hoursText, type ListedProblem } from "@/shared/opening-hours";
import { stayName } from "@/shared/stay";
import { WarnIcon } from "@/components/ui/Icon/icons";
import { cx } from "@/lib/cx";
import { canShowCard, ShowCard } from "../ShowCard/ShowCard";
import { directionsTo } from "./directions";
import { RunningLate } from "./RunningLate";
import { skyLook, skyState, skyWords, type LiveContext } from "./sky";
import { SkyArc, SkyFade, SkyPlaceholder, SkyTop } from "./SkyParts";
import { SomethingElse } from "./SomethingElse";
import { WeatherLine } from "../weather/WeatherLine";
import type { CardWeather } from "../weather/words";
import type { LiveDayState } from "./use-live-day";
import type { useEventChanges } from "../event-changes";
import styles from "./SkyCard.module.css";

/** A second tap arrives after the card has moved on, and would act on the next event. */
const AGAIN_MS = 700;

/** What the card says on the day shown, or "all"; null where it doesn't show. */
export function skyCardState(context: LiveContext, day: string) {
  const state = skyState(context);
  return state && (day === "all" || (state.kind !== "before" && day === context.today)) ? state : null;
}

/** TRIP-16: the sky at the destination right now, what is on or next, and what to do when the day changes. */
export function SkyCard({
  expected,
  day,
  live,
  ideas,
  canEdit,
  changes,
  onOpen,
  onPromoteIdea,
  onAskForOptions,
  weather,
  listed,
  nextListed,
  underway,
  tonight: stayTonight,
}: {
  /** Whether the card will show, as far as the server knew. */
  expected: boolean;
  /** The day shown, or "all". */
  day: string;
  live: LiveDayState;
  ideas: readonly TripIdeaDTO[];
  canEdit: boolean;
  changes: ReturnType<typeof useEventChanges>;
  onOpen: (item: PlanItemDTO, trigger: string) => void;
  onPromoteIdea: (idea: TripIdeaDTO, date: string, time: string) => Promise<string | null>;
  /** Absent without the AI or a connection. */
  onAskForOptions?: (question: string) => void;
  /** Absent where the trip has no weather; null until there is something to say. */
  weather?: CardWeather | null;
  /** PLAN-13: what an event's listed hours have against its time, by event id. */
  listed: ReadonlyMap<string, ListedProblem>;
  /** Whether that was so of what is next, as far as the server knew. */
  nextListed: boolean;
  /** Whether the trip is on, and has a stay tonight, as far as the server knew: they shape the card's place. */
  underway: boolean;
  tonight: boolean;
}) {
  const { context, late, setLate } = live;
  const card = useRef<HTMLElement>(null);
  const acted = useRef(Number.NEGATIVE_INFINITY);
  // Kept from shrinking when what it shows moves on, so the page doesn't jump under a finger.
  const [held, setHeld] = useState<number>();
  const [elseOpen, setElseOpen] = useState(false);
  const [showing, setShowing] = useState<PlanItemDTO | null>(null);

  // Until the browser knows the minute, hold the card's place so the plan doesn't jump under it.
  if (!context)
    return expected ? (
      <SkyPlaceholder weather={weather !== undefined} listed={nextListed} tonight={underway && stayTonight}>
        {underway ? (
          <div className={styles.actions}>
            {/* As many rows as the card's buttons take on a phone. */}
            <div className={styles.row}>
              <span className={styles.button} />
            </div>
            {canEdit ? (
              <div className={styles.row}>
                <span className={styles.button} />
              </div>
            ) : null}
          </div>
        ) : null}
      </SkyPlaceholder>
    ) : null;
  const { today, items, lodgingByNight } = context;
  const state = skyCardState(context, day);
  if (!state) return null;

  const look = skyLook(context);
  const said = skyWords(state, context, ideas);
  const tonight = state.kind === "before" ? undefined : lodgingByNight.get(today)?.[0];
  const stay = tonight ? items.find((i) => i.id === tonight.itemId) : undefined;
  const heading = state.kind === "before" ? null : said.item;
  const going = heading ?? stay;
  const directions = state.kind === "before" || !going ? null : directionsTo(going);
  const slots = state.kind === "on" || state.kind === "next";
  const upNext = state.kind === "next" ? state.slot : state.kind === "on" ? state.next?.slot : undefined;
  const closed = upNext && listed.get(upNext.item.id);

  function finish(item: PlanItemDTO, outcome: "skipped" | "done", tappedAt: number) {
    if (tappedAt - acted.current < AGAIN_MS) return;
    acted.current = tappedAt;
    setHeld(card.current?.offsetHeight);
    void changes.setOutcome(item, outcome);
  }

  return (
    <section
      ref={card}
      className={styles.card}
      style={{ minHeight: held }}
      data-phase={look.phase}
      data-sky-card={state.kind}
      aria-label="Today"
      data-print-hide
    >
      <SkyFade phase={look.phase} />
      <SkyTop context={context} look={look} />
      <h2 className={styles.title}>
        {heading ? (
          <button type="button" data-sky-event={heading.id} onClick={() => onOpen(heading, "[data-sky-event]")}>
            {said.title}
          </button>
        ) : (
          said.title
        )}
      </h2>
      <p className={styles.when}>{said.when}</p>
      {said.then ? <p className={styles.then}>{said.then}</p> : null}
      {closed ? (
        <p className={styles.listed} data-sky-listed>
          <WarnIcon />
          {/* While something is on, the card's title is not the place this is about. */}
          <span>
            {state.kind === "on" ? hoursClaim(closed.name, closed.note) : hoursText(closed.note)}. Check before you go.
          </span>
        </p>
      ) : null}
      {weather === undefined ? null : <WeatherLine weather={weather} />}
      {stay ? (
        <button type="button" className={styles.tonight} data-sky-stay onClick={() => onOpen(stay, "[data-sky-stay]")}>
          Tonight: {stayName(stay.title)}
        </button>
      ) : null}

      {late && slots && canEdit ? (
        <RunningLate
          context={context}
          start={late.minutes}
          changes={changes}
          onClose={() => {
            // The button it came from returns with the close: focus goes back to it at once.
            flushSync(() => setLate(null));
            document.querySelector<HTMLElement>("[data-sky-action='late']")?.focus();
          }}
        />
      ) : state.kind === "before" || (!directions && !canEdit) ? null : (
        <div className={styles.actions}>
          {/* Getting there, then the day: a row each on a phone. */}
          <div className={styles.row}>
            {directions ? (
              <a
                className={cx(styles.button, styles.solid, styles.directions)}
                href={directions}
                target="_blank"
                rel="noopener noreferrer"
                data-sky-action="directions"
              >
                <span>{heading ? "Directions" : `Directions to ${stayName(going!.title)}`}</span>
              </a>
            ) : null}
            {directions && canShowCard(going!) ? (
              <button type="button" className={styles.button} data-sky-action="show" onClick={() => setShowing(going!)}>
                Show to a driver
              </button>
            ) : null}
          </div>
          <div className={styles.row}>
            {canEdit && slots ? (
              <button
                type="button"
                className={styles.button}
                data-sky-action="late"
                onClick={() => setLate({ minutes: null })}
              >
                Running late
              </button>
            ) : null}
            {canEdit && state.kind === "on" ? (
              <button
                type="button"
                className={styles.button}
                data-sky-action="done"
                onClick={(e) => finish(state.slot.item, "done", e.timeStamp)}
              >
                Done
              </button>
            ) : null}
            {canEdit && state.kind === "next" ? (
              <button
                type="button"
                className={styles.button}
                data-sky-action="skip"
                onClick={(e) => finish(state.slot.item, "skipped", e.timeStamp)}
              >
                Skip
              </button>
            ) : null}
            {canEdit ? (
              <button type="button" className={styles.button} data-sky-action="else" onClick={() => setElseOpen(true)}>
                Something else
              </button>
            ) : null}
          </div>
        </div>
      )}
      <SkyArc look={look} rain={weather?.rain} />
      {showing ? (
        <ShowCard item={showing} triggerSelector="[data-sky-action='show']" onClose={() => setShowing(null)} />
      ) : null}
      {elseOpen ? (
        <SomethingElse
          context={context}
          ideas={ideas}
          changes={changes}
          onPromoteIdea={onPromoteIdea}
          onAskForOptions={onAskForOptions}
          onClose={() => setElseOpen(false)}
        />
      ) : null}
    </section>
  );
}
