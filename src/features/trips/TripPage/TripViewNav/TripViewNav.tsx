import { SegmentedControl } from "@/components/ui/SegmentedControl/SegmentedControl";
import styles from "./TripViewNav.module.css";

export type TripView = "itinerary" | "bookings";

type Props = {
  selected: TripView;
  toBook: number;
  overdue: number;
  onSelect: (view: TripView) => void;
};

/** Keep the two main trip jobs visible without placing every booking task above the itinerary. */
export function TripViewNav({ selected, toBook, overdue, onSelect }: Props) {
  return (
    <nav className={styles.nav} aria-label="Trip sections" data-print-hide>
      <SegmentedControl<TripView>
        mode="group"
        size="md"
        stretch="mobile"
        aria-label="View"
        value={selected}
        onChange={onSelect}
        options={[
          { value: "itinerary", label: "Itinerary" },
          {
            value: "bookings",
            label: (
              <>
                Bookings <span className={styles.count}>{toBook}</span>
                {overdue ? (
                  <span className={styles.overdue} data-selected={selected === "bookings" ? "true" : undefined}>
                    {overdue} overdue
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
