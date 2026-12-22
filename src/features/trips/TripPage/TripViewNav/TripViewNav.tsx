import { Tabs } from "@/components/ui/Tabs/Tabs";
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
  return (
    <div className={styles.bar} data-print-hide>
      <nav aria-label="Trip sections" data-trip-view-nav>
        <Tabs
          label="View"
          selected={selected}
          onSelect={onSelect}
          tabs={[
            { id: "itinerary", label: "Itinerary" },
            {
              id: "bookings",
              label: "Bookings",
              count:
                toBook > 0 ? (
                  <>
                    {toBook}
                    {overdue ? <span className="visually-hidden"> to book, {overdue} overdue</span> : null}
                  </>
                ) : null,
              late: overdue > 0,
            },
            { id: "ideas", label: "Ideas", count: ideasCount },
            { id: "prep", label: "Prep", count: totalChecklist > 0 ? `${packedCount}/${totalChecklist}` : null },
          ]}
        />
      </nav>
      {cost ? <div className={styles.cost}>{cost}</div> : null}
    </div>
  );
}
