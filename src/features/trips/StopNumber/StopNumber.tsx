import { cx } from "@/lib/cx";
import styles from "./StopNumber.module.css";

/** The round number shared by a timeline row, its pin and its stop-list line. */
export function StopNumber({ n, className }: { n: number; className?: string }) {
  return (
    <span className={cx(styles.num, className)} data-stop-num>
      {n}
    </span>
  );
}
