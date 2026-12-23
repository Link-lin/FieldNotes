"use client";

import Link from "next/link";
import { useMemo } from "react";
import type { DashboardStatusDTO } from "@/shared/dto";
import { buildLiveDay } from "@/shared/live-day";
import { dateInZone } from "@/shared/time";
import { computeLodgingByNight } from "@/shared/trip-insights";
import { cx } from "@/lib/cx";
import { useMinute } from "../use-live-trip-today";
import { useForecast, wantedPlaces } from "../weather/use-forecast";
import { WeatherLine } from "../weather/WeatherLine";
import { cardWeather } from "../weather/words";
import { skyLook, skyState, skyWords } from "./sky";
import { SkyArc, SkyFade, SkyPlaceholder, SkyTop } from "./SkyParts";
import styles from "./SkyCard.module.css";

/** DASH-7 / TRIP-16: the trip under way, or the next one, on the dashboard. Replanning is on the trip's own card. */
export function SmallSkyCard({
  status,
  weatherOn,
  className,
}: {
  status: DashboardStatusDTO;
  weatherOn: boolean;
  className?: string;
}) {
  const { tripId, title, trip, items } = status;
  const nowMs = useMinute();
  const lodgingByNight = useMemo(() => computeLodgingByNight(items), [items]);
  const today = nowMs === null ? status.today : dateInZone(trip.timeZone, nowMs);
  const places = useMemo(() => (weatherOn ? wantedPlaces(trip, items, today) : null), [weatherOn, trip, items, today]);
  const forecast = useForecast(tripId, places);

  // Until the browser knows the minute, hold the card's place: a saved copy may be hours old.
  if (nowMs === null)
    return (
      <SkyPlaceholder small weather={places !== null} className={className}>
        <div className={styles.actions}>
          <span className={styles.button} />
        </div>
      </SkyPlaceholder>
    );
  const context = { trip, items, today, nowMs, lodgingByNight, live: buildLiveDay(items, today, nowMs) };
  const state = skyState(context);
  if (!state) return null;
  const look = skyLook(context);
  const said = skyWords(state, context, []);
  const weather = forecast && cardWeather(forecast, trip, items, today, nowMs);
  const before = state.kind === "before";

  return (
    <section
      className={cx(styles.card, styles.small, className)}
      data-phase={look.phase}
      data-status-card={state.kind}
      aria-label={before ? "Next trip" : "Travelling now"}
    >
      <SkyFade phase={look.phase} />
      <SkyTop context={context} look={look} />
      <p className={styles.trip}>{title}</p>
      <h2 className={styles.title}>{said.title}</h2>
      <p className={styles.when}>{said.when}</p>
      {said.then ? <p className={styles.then}>{said.then}</p> : null}
      {places === null ? null : <WeatherLine weather={weather} />}
      <div className={styles.actions}>
        <Link
          className={cx(styles.button, styles.solid)}
          href={before ? `/trips/${tripId}` : `/trips/${tripId}?day=${today}`}
          data-trip-link={tripId}
          data-status-cta
        >
          {before ? "Open trip" : "Open today"}
        </Link>
      </div>
      <SkyArc look={look} rain={weather?.rain} />
    </section>
  );
}
