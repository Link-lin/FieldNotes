import { SegmentedControl } from "@/components/ui/SegmentedControl/SegmentedControl";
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
};

/**
 * Primary 4-section switch on the trip page (TRIP-1, PREP-1, IDEA-1):
 * Itinerary, Bookings, Ideas, and Prep — synced with `?view=bookings|ideas|prep`.
 */
export function TripViewNav({ selected, toBook, overdue, ideasCount, packedCount, totalChecklist, onSelect }: Props) {
  return (
    <nav className={styles.nav} aria-label="Trip sections" data-print-hide data-trip-view-nav>
      <SegmentedControl<TripView>
        mode="group"
        size="md"
        stretch="mobile"
        className={styles.control}
        aria-label="View"
        value={selected}
        onChange={onSelect}
        options={[
          { value: "itinerary", label: "Itinerary" },
          {
            value: "bookings",
            label: (
              <>
                Bookings{" "}
                <span className={styles.count} data-overdue={overdue > 0 ? "true" : undefined}>
                  {toBook}
                </span>
                {overdue ? (
                  <span className={styles.overdue} data-selected={selected === "bookings" ? "true" : undefined}>
                    {overdue} overdue
                  </span>
                ) : null}
              </>
            ),
          },
          {
            value: "ideas",
            label: <>Ideas{ideasCount > 0 ? <span className={styles.count}>{ideasCount}</span> : null}</>,
          },
          {
            value: "prep",
            label: (
              <>
                Prep
                {totalChecklist > 0 ? (
                  <span className={styles.count}>
                    {packedCount}/{totalChecklist}
                  </span>
                ) : null}
              </>
            ),
          },
        ]}
      />
    </nav>
  );
}
