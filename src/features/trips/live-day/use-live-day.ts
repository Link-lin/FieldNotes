import { useMemo, useState } from "react";
import type { PlanItemDTO, TripDetailDTO } from "@/shared/dto";
import { buildLiveDay, isHeld, openSlots } from "@/shared/live-day";
import { parseQuickCommand } from "@/shared/quick-commands";
import type { LodgingNight } from "@/shared/trip-insights";
import type { TripForecast } from "@/shared/weather";
import type { useEventChanges } from "../event-changes";
import type { OpeningHoursDTO } from "@/shared/opening-hours";
import { weatherAnswer } from "../weather/words";
import type { LiveContext } from "./sky";

export type Answer =
  | { kind: "next" }
  | { kind: "stay" }
  | { kind: "weather"; text: string }
  | { kind: "which"; outcome: "skipped" | "done"; matches: PlanItemDTO[] };

/**
 * PLAN-11: the live day of a trip page: what is on, next and open, what the card has open, and the sentences the Ask bar
 * answers by itself.
 */
export function useLiveDay({
  trip,
  items,
  today,
  nowMs,
  lodgingByNight,
  routed,
  forecast,
  openingHours,
  changes,
  canEdit,
  onShowCard,
}: {
  trip: TripDetailDTO["trip"];
  items: PlanItemDTO[];
  today: string;
  nowMs: number | null;
  lodgingByNight: ReadonlyMap<string, LodgingNight[]>;
  routed: ReadonlyMap<string, number>;
  forecast: TripForecast | null;
  openingHours: OpeningHoursDTO;
  changes: ReturnType<typeof useEventChanges>;
  canEdit: boolean;
  /** Brings today's card into view. */
  onShowCard: () => void;
}) {
  const live = useMemo(() => (nowMs === null ? null : buildLiveDay(items, today, nowMs)), [items, today, nowMs]);
  const [late, setLate] = useState<{ minutes: number | null } | null>(null);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const context: LiveContext | null =
    live && nowMs !== null ? { trip, items, live, today, nowMs, lodgingByNight, routed, forecast, openingHours } : null;
  const onTrip = today >= trip.startDate && today <= trip.endDate;

  function mark(item: PlanItemDTO, outcome: "skipped" | "done") {
    setAnswer(null);
    void changes.setOutcome(item, outcome);
  }

  /** Answers `text` if it is one of the sentences the app understands. */
  function command(text: string): boolean {
    setAnswer(null);
    if (!live || nowMs === null) return false;
    const open = [...openSlots(live).map((s) => s.item), ...live.flexible];
    const said = parseQuickCommand(text, { current: live.current?.item ?? null, open });
    if (!said) return false;
    if (said.kind === "weather") {
      // Without a forecast to read from, the question is for the AI or the search.
      const weather = forecast && weatherAnswer(forecast, trip, items, today, nowMs, said.tomorrow);
      if (weather) setAnswer({ kind: "weather", text: weather });
      return Boolean(weather);
    }
    if (!canEdit || !onTrip) return false;
    if (said.kind === "late") {
      setLate({ minutes: said.minutes });
      onShowCard();
    } else if (said.kind === "mark") {
      const [only, ...others] = said.matches;
      // A booked event is never skipped from a sentence without asking first.
      if (others.length || (said.outcome === "skipped" && isHeld(only!)))
        setAnswer({ kind: "which", outcome: said.outcome, matches: said.matches });
      else mark(only!, said.outcome);
    } else setAnswer(said);
    return true;
  }

  return { live, context, late, setLate, answer, setAnswer, command, mark };
}

export type LiveDayState = ReturnType<typeof useLiveDay>;
