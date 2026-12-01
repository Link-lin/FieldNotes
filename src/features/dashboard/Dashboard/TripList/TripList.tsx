import { useMemo } from "react";
import type { BookingTaskDTO, TripSummaryDTO } from "@/shared/dto";
import { Button, ButtonLink } from "@/components/ui/Button/Button";
import { PlusIcon } from "@/components/ui/Icon/icons";
import { cx } from "@/lib/cx";
import { TripCard } from "./TripCard/TripCard";
import { TripFilters } from "./TripFilters/TripFilters";
import styles from "./TripList.module.css";

export type Filter = "all" | "upcoming" | "ongoing" | "past";
const ORDER = { ongoing: 0, upcoming: 1, past: 2 } as const;

type Props = {
  trips: TripSummaryDTO[];
  bookingTasks: BookingTaskDTO[];
  filter: Filter;
  onFilter: (f: Filter) => void;
  selectedId: string | null;
  onShowOnGlobe: (id: string) => void;
  canCreate: boolean;
  onCreate: () => void;
  className?: string;
};

/**
 * ATLAS-2 / DASH-7: complete trip list in the 420 px side panel (and first on narrow screens).
 * Starts with "Your trips" and New trip (owners), then filters, cards, and Create from an AI plan at the foot.
 */
export function TripList({
  trips,
  bookingTasks,
  filter,
  onFilter,
  selectedId,
  onShowOnGlobe,
  canCreate,
  onCreate,
  className,
}: Props) {
  const bookingByTrip = useMemo(() => {
    const counts = new Map<string, { total: number; overdue: number }>();
    for (const task of bookingTasks) {
      const count = counts.get(task.tripId) ?? { total: 0, overdue: 0 };
      count.total++;
      if (task.state === "overdue") count.overdue++;
      counts.set(task.tripId, count);
    }
    return counts;
  }, [bookingTasks]);
  const sorted = useMemo(
    () =>
      trips
        .filter((t) => filter === "all" || t.status === filter)
        .sort(
          (a, b) =>
            ORDER[a.status] - ORDER[b.status] ||
            (a.status === "past" ? (a.startDate < b.startDate ? 1 : -1) : a.startDate < b.startDate ? -1 : 1),
        ),
    [trips, filter],
  );
  const hasTrips = trips.length > 0;
  return (
    <section className={cx(styles.col, className)} aria-labelledby="list-title">
      {hasTrips ? (
        <div className={styles.top}>
          <div className={styles.titleRow}>
            <h1 id="list-title" tabIndex={-1} className={styles.heading}>
              Your trips
            </h1>
            {canCreate ? (
              <Button className={styles.newTrip} variant="fill" onClick={onCreate}>
                <PlusIcon /> New trip
              </Button>
            ) : null}
          </div>
          <TripFilters trips={trips} value={filter} onChange={onFilter} />
        </div>
      ) : (
        <h2 id="list-title" tabIndex={-1} className={styles.emptyHeading}>
          On your itinerary
        </h2>
      )}
      <div className={styles.body}>
        {!hasTrips ? (
          <div className={styles.empty}>
            <b>No trips yet</b>
            {canCreate ? (
              <span>Create your first trip to start planning.</span>
            ) : (
              <span>Trips shared with you will appear here after you accept an invitation.</span>
            )}
          </div>
        ) : sorted.length === 0 ? (
          <p className="note">No trips in this view. Try another filter.</p>
        ) : (
          <ul className={styles.list}>
            {sorted.map((t, i) => (
              <TripCard
                key={t.id}
                trip={t}
                booking={bookingByTrip.get(t.id)}
                index={i}
                selected={t.id === selectedId}
                onShowOnGlobe={() => onShowOnGlobe(t.id)}
              />
            ))}
          </ul>
        )}
      </div>
      {hasTrips && canCreate ? (
        <div className={styles.actionsFoot}>
          <ButtonLink className={styles.aiPlan} href="/import" block>
            Create from an AI plan
          </ButtonLink>
        </div>
      ) : null}
    </section>
  );
}
