import { useRef } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/Button/Button";
import styles from "./MoreOptions.module.css";

/** The rest of a short form's fields. The button goes once they show, so the first of them takes its focus. */
export function MoreOptions({
  open,
  onOpen,
  children,
}: {
  open: boolean;
  onOpen: () => void;
  children: React.ReactNode;
}) {
  const fields = useRef<HTMLDivElement>(null);
  if (open)
    return (
      <div ref={fields} className={styles.fields}>
        {children}
      </div>
    );
  return (
    <Button
      variant="link"
      className={styles.more}
      onClick={() => {
        flushSync(onOpen);
        fields.current?.querySelector<HTMLElement>("input, select, textarea")?.focus();
      }}
      data-more-options
    >
      More options
    </Button>
  );
}
