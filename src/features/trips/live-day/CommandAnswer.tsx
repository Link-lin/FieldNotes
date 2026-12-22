"use client";

import { isHeld } from "@/shared/live-day";
import { stayName } from "@/shared/stay";
import { timeInZone } from "@/shared/time";
import { Button, ButtonLink } from "@/components/ui/Button/Button";
import { useCopyFeedback } from "@/lib/clipboard";
import { directionsTo } from "./directions";
import { OpenMeteo } from "../weather/WeatherLine";
import { leaveFor, leaveText } from "./sky";
import type { LiveDayState } from "./use-live-day";
import styles from "./CommandAnswer.module.css";

/** TRIP-17: what the app says back to a sentence it understood, in its own words. */
export function CommandAnswer({ live }: { live: LiveDayState }) {
  const { answer, context, mark, setAnswer } = live;
  const { copyState, copy } = useCopyFeedback<"ref">();
  if (!answer || !context) return null;
  const { trip, items, today, lodgingByNight } = context;
  const { current, next } = context.live;

  let text: string;
  let place = null;
  let choices: React.ReactNode = null;
  if (answer.kind === "next") {
    if (next) {
      const leave = leaveFor(next, context);
      text = `Next: ${next.item.title} at ${timeInZone(trip.timeZone, next.startMs)}.${leave ? ` ${leaveText(leave, trip.timeZone)}` : ""}`;
      place = next.item;
    } else text = current ? `Nothing is timed after ${current.item.title} today.` : "Nothing else is timed today.";
  } else if (answer.kind === "weather") {
    text = answer.text;
  } else if (answer.kind === "stay") {
    const tonight = lodgingByNight.get(today)?.[0];
    place = tonight ? (items.find((i) => i.id === tonight.itemId) ?? null) : null;
    text = place ? `Tonight: ${stayName(place.title)}.` : "No stay is down for tonight.";
  } else {
    const [only, ...others] = answer.matches;
    const verb = answer.outcome === "skipped" ? "Skip" : "Mark done";
    text = others.length
      ? "Which one?"
      : `${only!.title} is ${isHeld(only!) && only!.type === "flight" ? "a flight" : "booked"}. ${verb} it?`;
    choices = answer.matches.map((item) => (
      <Button key={item.id} variant="fill" data-answer-choice={item.id} onClick={() => mark(item, answer.outcome)}>
        {others.length ? item.title : verb}
      </Button>
    ));
  }
  const directions = answer.kind !== "which" && place ? directionsTo(place) : null;
  const reference = answer.kind === "stay" ? place?.confirmationRef : null;

  return (
    <div className={styles.answer} data-ask-answer role="status">
      <p>
        {text}
        {answer.kind === "weather" ? (
          <>
            {" "}
            <OpenMeteo>Open-Meteo</OpenMeteo>
          </>
        ) : null}
      </p>
      <div className={styles.actions}>
        {choices}
        {directions ? (
          <ButtonLink variant="fill" external href={directions}>
            Directions
          </ButtonLink>
        ) : null}
        {reference ? (
          <Button variant="quiet" onClick={() => void copy(reference, "ref")}>
            {copyState?.status === "copied" ? "Copied" : copyState ? "Couldn’t copy" : `Copy ${reference}`}
          </Button>
        ) : null}
        <Button variant="quiet" data-answer-close onClick={() => setAnswer(null)}>
          {choices ? "Keep it" : "Close"}
        </Button>
      </div>
    </div>
  );
}
