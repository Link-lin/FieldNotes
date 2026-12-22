import { Card } from "@/components/ui/Card/Card";
import { cx } from "@/lib/cx";
import styles from "./ViewParts.module.css";

/** The heading of Bookings, Ideas and Prep, with the view's controls on the same line. */
export function ViewHead({
  id,
  title,
  status,
  children,
}: {
  /** Also where focus lands when the view's last row goes. */
  id: string;
  title: string;
  /** A few words beside the heading. */
  status?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div className={styles.head}>
      <h2 id={id} tabIndex={-1}>
        {title}
      </h2>
      {status}
      <div className={styles.controls}>{children}</div>
    </div>
  );
}

/** The rows of a view on one card. */
export function RowList({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <Card className={styles.card}>
      <ul className={cx(styles.list, className)}>{children}</ul>
    </Card>
  );
}

/** A view with nothing in it: what it is for, and one thing to do. */
export function EmptyView({ action, children }: { action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <Card className={styles.empty}>
      <p>{children}</p>
      {action}
    </Card>
  );
}

export { styles as viewStyles };
