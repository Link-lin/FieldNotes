"use client";

import Link from "next/link";
import type { DashboardStatusDTO } from "@/shared/dto";
import { pickNextTodayEvent } from "@/shared/trip-status";
import { useClientValue } from "@/lib/client-value";
import { cx } from "@/lib/cx";
import styles from "./StatusCard.module.css";

const thisMinute = () => Math.floor(Date.now() / 60_000) * 60_000;

/**
 * DASH-7 / TRIP-5: floats over the globe's top-left corner to surface the ongoing trip
 * ("Travelling now" + next event today + Open today) or else the next upcoming departure
 * ("Next departure" + days to go + dated flight route).
 */
export function StatusCard({ status, className }: { status: DashboardStatusDTO; className?: string }) {
  const now = useClientValue<number | null>(thisMinute, null);

  if (status.kind === "ongoing") {
    const next = pickNextTodayEvent(status.todayEvents, now);
    const nextLine = next ? (next.time ? `${next.time} · ${next.title}` : next.title) : "Nothing else today";
    return (
      <section className={cx(styles.card, className)} aria-label="Travelling now" data-status-card="ongoing">
        <span className={cx("mono", styles.kind)}>Travelling now</span>
        <h2 className={styles.title}>{status.title}</h2>
        <p className={styles.timing}>
          Day {status.dayIndex} of {status.dayCount}
        </p>
        <p className={styles.detail} data-empty={!next || undefined}>
          {nextLine}
        </p>
        <Link
          className={styles.cta}
          href={`/trips/${status.tripId}?day=${status.today}`}
          data-trip-link={status.tripId}
          data-status-cta
        >
          Open today
        </Link>
      </section>
    );
  }

  return (
    <section className={cx(styles.card, className)} aria-label="Next departure" data-status-card="upcoming">
      <span className={cx("mono", styles.kind)}>Next departure</span>
      <h2 className={styles.title}>{status.title}</h2>
      <p className={styles.timing}>
        {status.daysToStart} {status.daysToStart === 1 ? "day" : "days"} to go
      </p>
      {status.flightRoute ? (
        <p className={cx("mono", styles.route)}>
          <span className="visually-hidden">Flights: </span>
          {status.flightRoute}
        </p>
      ) : null}
      <Link className={styles.cta} href={`/trips/${status.tripId}`} data-trip-link={status.tripId} data-status-cta>
        Open trip
      </Link>
    </section>
  );
}
