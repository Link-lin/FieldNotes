import type { PaidByMemberTotalDTO } from "@/shared/dto";
import { formatMoney } from "@/shared/money";
import { Card } from "@/components/ui/Card/Card";
import { cx } from "@/lib/cx";
import styles from "./PaidBySummary.module.css";

/**
 * M13: exact per-currency recorded payments grouped by collaborator (and Unassigned when present),
 * with optional display-only converted total when trip FX rates cover currencies.
 */
export function PaidBySummary({ entries }: { entries: readonly PaidByMemberTotalDTO[] }) {
  if (entries.length === 0) return null;

  return (
    <Card className={styles.card} data-paid-by-summary>
      <div className={styles.head}>
        <h3 className={styles.title}>Paid by</h3>
        <span className={cx("mono", styles.sub)}>Recorded payments</span>
      </div>
      <ul className={styles.list}>
        {entries.map((entry) => {
          const singleSameCurrency =
            entry.totals.length === 1 &&
            entry.convertedCurrency !== null &&
            entry.totals[0]?.currency === entry.convertedCurrency &&
            entry.missingCurrencies.length === 0;
          const showConverted =
            entry.convertedTotal !== null && entry.convertedCurrency !== null && !singleSameCurrency;
          return (
            <li
              key={entry.userId ?? "__unassigned__"}
              className={styles.row}
              data-paid-by-row={entry.userId ?? "unassigned"}
            >
              <span className={styles.name} data-unassigned={entry.userId === null ? "true" : undefined}>
                {entry.name}
              </span>
              <div className={styles.amounts}>
                <span className={styles.exact}>
                  {entry.totals.map((t) => formatMoney(t.total, t.currency)).join(" · ")}
                </span>
                {showConverted ? (
                  <span className={styles.converted}>
                    ~{formatMoney(entry.convertedTotal!, entry.convertedCurrency!)}
                    {entry.missingCurrencies.length > 0 ? ` (+${entry.missingCurrencies.join(", ")})` : ""}
                  </span>
                ) : entry.missingCurrencies.length > 0 ? (
                  <span className={styles.missing}>No FX rate for {entry.missingCurrencies.join(", ")}</span>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
