import { Button } from "@/components/ui/Button/Button";
import styles from "./ZoneLine.module.css";

/** A time zone said in one quiet line, until someone wants another: the list is built only then. */
export function ZoneLine({ children, onChange }: { children: React.ReactNode; onChange: () => void }) {
  return (
    <p className={styles.line} data-zone-line>
      <span>{children}</span>
      <Button variant="link" className={styles.change} onClick={onChange}>
        Change
      </Button>
    </p>
  );
}
