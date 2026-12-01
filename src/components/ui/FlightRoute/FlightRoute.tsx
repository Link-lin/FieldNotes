import { cx } from "@/lib/cx";
import styles from "./FlightRoute.module.css";

type Props = {
  /** Flight route joined with " → ", e.g. "SFO → HNL → OGG → SFO". */
  route: string;
  className?: string;
};

/**
 * Displays a flight leg sequence with theme-appropriate leg separators ("→" in Paper and
 * Archipelago, Doto-native ">" in Instrument) while exposing the full text to screen readers.
 */
export function FlightRoute({ route, className }: Props) {
  const parts = route.split(" → ");
  return (
    <p className={cx("mono", styles.route, className)}>
      <span className="visually-hidden">Flights: {route}</span>
      <span aria-hidden="true">
        {parts.map((part, i) => (
          <span key={`${part}-${i}`}>
            {i > 0 ? (
              <>
                <span className={styles.textArrow}> → </span>
                <span className={styles.dotArrow}> &gt; </span>
              </>
            ) : null}
            {part}
          </span>
        ))}
      </span>
    </p>
  );
}
