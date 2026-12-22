import type { TripDetailDTO } from "@/shared/dto";
import { formatMoney } from "@/shared/money";
import styles from "./TripHighlights.module.css";

/** TRIP-4: the planned cost, which opens Costs. */
export function TripHighlights({ data, onOpen }: { data: TripDetailDTO; onOpen: () => void }) {
  const { budgetComparison: comparison, plannedTotals } = data;
  // With no price anywhere there is nothing to total.
  if (plannedTotals.length === 0) return null;
  const single = comparison
    ? { total: comparison.planned, currency: comparison.currency }
    : plannedTotals.length === 1
      ? plannedTotals[0]!
      : null;

  return (
    <button
      type="button"
      className={styles.cost}
      data-planned-cost
      data-over={comparison?.over || undefined}
      title={comparison ? `Budget ${formatMoney(comparison.budget, comparison.currency)}` : undefined}
      onClick={onOpen}
    >
      <strong>{single ? formatMoney(single.total, single.currency) : `${plannedTotals.length} currencies`}</strong>{" "}
      planned{comparison?.over ? ", over budget" : ""}
    </button>
  );
}
