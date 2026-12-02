"use client";

import type { DashboardStatusDTO } from "@/shared/dto";
import { pickNextTodayEvent, tripTiming } from "@/shared/trip-status";
import { ButtonLink } from "@/components/ui/Button/Button";
import { FlightRoute } from "@/components/ui/FlightRoute/FlightRoute";
import { useClientValue } from "@/lib/client-value";
import { cx } from "@/lib/cx";
import styles from "./StatusCard.module.css";

const thisMinute = () => Math.floor(Date.now() / 60_000) * 60_000;

/**
 * DASH-7 / TRIP-5: floats over the globe's top-left corner from 1,061 px (and sits in page flow
 * above the globe below 1,061 px) to surface the ongoing trip ("Travelling now" + next event today
 * + Open today) or else the next upcoming departure ("Next departure" + days to go + flight route).
 */
export function StatusCard({ status, className }: { status: DashboardStatusDTO; className?: string }) {
  const now = useClientValue<number | null>(thisMinute, null);

  if (status.kind === "ongoing") {
    const next = pickNextTodayEvent(status.todayEvents, now);
    const nextLine = next ? (next.time ? `${next.time} · ${next.title}` : next.title) : "Nothing else today";
    const timing = tripTiming({
      status: "ongoing",
      dayIndex: status.dayIndex,
      dayCount: status.dayCount,
      daysToStart: null,
      daysSinceEnd: null,
    });
    return (
      <section className={cx(styles.card, className)} aria-label="Travelling now" data-status-card="ongoing">
        <span className={cx("mono", styles.kind)}>Travelling now</span>
        <p className={styles.title}>{status.title}</p>
        <p className={styles.timing} key={timing}>
          {timing}
        </p>
        <p className={styles.detail} data-empty={!next || undefined}>
          {nextLine}
        </p>
        <ButtonLink
          variant="fill"
          className={styles.cta}
          href={`/trips/${status.tripId}?day=${status.today}`}
          data-trip-link={status.tripId}
          data-status-cta
        >
          Open today
        </ButtonLink>
      </section>
    );
  }

  return (
    <section className={cx(styles.card, className)} aria-label="Next departure" data-status-card="upcoming">
      <span className={cx("mono", styles.kind)}>Next departure</span>
      <p className={styles.title}>{status.title}</p>
      <p className={styles.timing} key={status.daysToStart}>
        {status.daysToStart} {status.daysToStart === 1 ? "day" : "days"} to go
      </p>
      {status.flightRoute ? (
        <FlightRoute key={status.flightRoute} route={status.flightRoute} className={styles.route} />
      ) : null}
      <ButtonLink
        variant="fill"
        className={styles.cta}
        href={`/trips/${status.tripId}`}
        data-trip-link={status.tripId}
        data-status-cta
      >
        Open trip
      </ButtonLink>
    </section>
  );
}
