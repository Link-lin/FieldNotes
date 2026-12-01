"use client";

import type { PlanItemDTO, TripDetailDTO } from "@/shared/dto";
import { itemStartTime, tripTiming } from "@/shared/trip-status";
import { Tag } from "@/components/ui/Tag/Tag";
import { useClientValue } from "@/lib/client-value";
import { cx } from "@/lib/cx";
import { flightRoute, upNext } from "@/features/trips/trip-days";
import styles from "./UpNext.module.css";

// The browser's clock to the minute, so the value stays the same between reads.
const thisMinute = () => Math.floor(Date.now() / 60_000) * 60_000;

type Props = {
  trip: TripDetailDTO["trip"];
  items?: PlanItemDTO[];
  onOpen?: (item: PlanItemDTO) => void;
  compact?: boolean;
  className?: string;
};

/**
 * Trip header Up next card (TRIP-4, trip-page-v1 item 1): always shows the trip's timing
 * ("Leaves in 14 days", "Day 3 of 8", "Ended 9 days ago"). Before or during a trip it adds the
 * next event (omitted in compact Bookings header) and the dated flights as one route line. After
 * a trip ends, only the timing is shown.
 */
export function UpNext({ trip, items, onOpen, compact = false, className }: Props) {
  // Until hydration the server's day-level choice is shown, so the markup matches.
  const now = useClientValue<number | null>(thisMinute, null);
  const timing = tripTiming(trip);
  const next = !compact && items && onOpen ? upNext(trip, items, now) : null;
  const route = trip.status !== "past" && items ? flightRoute(items) : null;
  const time = next ? itemStartTime(next.item, trip.timeZone) : null;
  const flightCodes =
    next?.item.flightDetails?.departure.airportCode && next.item.flightDetails.arrival.airportCode
      ? `${next.item.flightDetails.departure.airportCode} → ${next.item.flightDetails.arrival.airportCode}`
      : null;

  return (
    <section
      className={cx(styles.card, className)}
      aria-label="Up next"
      data-compact={compact || undefined}
      data-status={trip.status}
    >
      <p className={styles.timing} key={timing}>
        {timing}
      </p>
      {next && onOpen ? (
        <button
          type="button"
          className={styles.event}
          data-up-next
          aria-haspopup="dialog"
          onClick={() => onOpen(next.item)}
        >
          <span className={cx("mono", styles.when)}>
            Up next · {next.label}
            {time ? ` · ${time}` : ""}
          </span>
          <span className={styles.title} data-flight={flightCodes ? "true" : undefined}>
            {next.item.title || flightCodes}
          </span>
          {next.item.location || next.item.bookingStatus !== "not_required" ? (
            <span className={styles.meta}>
              {next.item.location ? <span>{next.item.location}</span> : null}
              {next.item.bookingStatus === "needs_booking" ? (
                <Tag tone="need">Needs booking</Tag>
              ) : next.item.bookingStatus === "booked" ? (
                <Tag tone="booked">Booked</Tag>
              ) : null}
            </span>
          ) : null}
        </button>
      ) : null}
      {route ? (
        <p className={cx("mono", styles.route)}>
          <span className="visually-hidden">Flights: {route}</span>
          <span aria-hidden="true">
            {route.split(" → ").map((part, i) => (
              <span key={`${part}-${i}`}>
                {i > 0 ? (
                  <>
                    <span className={styles.textArrow}> → </span>
                    <span className={styles.dotArrow}> &gt; </span>
                  </>
                ) : null}
                {part}
              </span>
            ))}
          </span>
        </p>
      ) : null}
    </section>
  );
}
