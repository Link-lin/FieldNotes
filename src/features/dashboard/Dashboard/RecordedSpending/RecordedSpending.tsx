import type { YearlySpendingDTO } from "@/shared/dto";
import { formatMoney } from "@/shared/money";
import { Card } from "@/components/ui/Card/Card";
import { cx } from "@/lib/cx";
import { plural } from "@/lib/format";
import styles from "./RecordedSpending.module.css";

type Props = {
  spending: YearlySpendingDTO[];
  className?: string;
};

/**
 * BUDGET-9: Compact dashboard card showing recorded actual trip payments grouped by payment year (desc)
 * and currency (asc), across trips the signed-in user owns. Hidden when no payments are recorded.
 */
export function RecordedSpending({ spending, className }: Props) {
  if (spending.length === 0) return null;

  return (
    <section className={cx(styles.section, className)} aria-labelledby="recorded-spending-title" data-recorded-spending>
      <Card className={styles.card}>
        <div className={styles.head}>
          <span className={cx("mono", styles.eyebrow)}>Recorded spending</span>
          <h2 id="recorded-spending-title" className={styles.title}>
            Paid by year
          </h2>
        </div>

        <div className={styles.years}>
          {spending.map((group) => (
            <div key={group.year} className={styles.yearGroup} data-spending-year={group.year}>
              <h3 className={cx("mono", styles.yearLabel)}>{group.year}</h3>
              <ul className={styles.totals}>
                {group.totals.map((t) => (
                  <li key={t.currency} className={styles.totalRow}>
                    <span className={styles.currency}>{t.currency}</span>
                    <b className={styles.amount}>{formatMoney(t.total, t.currency)}</b>
                    <span className={styles.count}>{plural(t.paidCount, "payment")}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        <p className={styles.disclaimer}>Recorded payments on trips you own only — not complete trip accounting.</p>
      </Card>
    </section>
  );
}
