import type { TripDetailDTO } from "@/shared/dto";
import { formatMoney } from "@/shared/money";
import styles from "./TripHighlights.module.css";

/**
 * Planned-cost highlight beside the Itinerary/Bookings switch (TRIP-4, trip-page-v1 item 3).
 * Timing now lives in the header's Up next card.
 */
export function TripHighlights({ data }: { data: TripDetailDTO }) {
  const { budgetComparison: comparison, plannedTotals } = data;
  if (!comparison && plannedTotals.length === 0) return null;

  return (
    <div className={styles.highlights} aria-label="Planned cost">
      {comparison ? (
        <span className={styles.fact} data-over={comparison.over || undefined}>
          <strong>{formatMoney(comparison.planned, comparison.currency)}</strong>
          <span>
            {comparison.currency} planned · {formatMoney(comparison.budget, comparison.currency)} budget
            {comparison.over ? " · over budget" : ""}
          </span>
        </span>
      ) : plannedTotals.length === 1 ? (
        <span className={styles.fact}>
          <strong>{formatMoney(plannedTotals[0]!.total, plannedTotals[0]!.currency)}</strong>
          <span>planned in {plannedTotals[0]!.currency}</span>
        </span>
      ) : (
        <span className={styles.fact}>
          <strong>{plannedTotals.length} currencies</strong>
          <span>planned separately</span>
        </span>
      )}
    </div>
  );
}
