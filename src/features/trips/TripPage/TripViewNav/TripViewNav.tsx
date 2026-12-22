import { cx } from "@/lib/cx";
import styles from "./TripViewNav.module.css";

export type TripView = "itinerary" | "bookings" | "ideas" | "prep";

type Props = {
  selected: TripView;
  toBook: number;
  overdue: number;
  ideasCount: number;
  packedCount: number;
  totalChecklist: number;
  onSelect: (view: TripView) => void;
  /** Shown at the end of the bar, the same in every view. */
  cost?: React.ReactNode;
};

/**
 * Primary 4-section switch on the trip page (TRIP-1, PREP-1, IDEA-1):
 * Itinerary, Bookings, Ideas, and Prep — synced with `?view=bookings|ideas|prep`.
 */
export function TripViewNav({
  selected,
  toBook,
  overdue,
  ideasCount,
  packedCount,
  totalChecklist,
  onSelect,
  cost,
}: Props) {
  const tab = (view: TripView, label: string, count?: React.ReactNode, late = false) => (
    <button type="button" className={styles.tab} aria-pressed={selected === view} onClick={() => onSelect(view)}>
      {label}
      {count ? (
        <sup className={cx(styles.count, late && styles.late)} data-overdue={late || undefined}>
          {count}
        </sup>
      ) : null}
    </button>
  );

  return (
    <div className={styles.bar} data-print-hide>
      <nav aria-label="Trip sections" data-trip-view-nav>
        <div className={styles.tabs} role="group" aria-label="View">
          {tab("itinerary", "Itinerary")}
          {tab(
            "bookings",
            "Bookings",
            toBook > 0 ? (
              <>
                {toBook}
                {overdue ? <span className="visually-hidden"> to book, {overdue} overdue</span> : null}
              </>
            ) : null,
            overdue > 0,
          )}
          {tab("ideas", "Ideas", ideasCount || null)}
          {tab("prep", "Prep", totalChecklist > 0 ? `${packedCount}/${totalChecklist}` : null)}
        </div>
      </nav>
      {cost ? <div className={styles.cost}>{cost}</div> : null}
    </div>
  );
}
