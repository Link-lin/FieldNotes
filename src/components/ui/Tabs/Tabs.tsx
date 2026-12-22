import { cx } from "@/lib/cx";
import styles from "./Tabs.module.css";

export type Tab<T extends string> = {
  id: T;
  label: string;
  /** A small number beside the label; nothing for zero. */
  count?: React.ReactNode;
  /** Something counted is overdue. */
  late?: boolean;
};

/** Text tabs with small counts: the trip's sections, and the dashboard's filters. */
export function Tabs<T extends string>({
  label,
  tabs,
  selected,
  onSelect,
}: {
  /** What the group of buttons chooses. */
  label: string;
  tabs: readonly Tab<T>[];
  selected: T;
  onSelect: (id: T) => void;
}) {
  return (
    <div className={styles.tabs} role="group" aria-label={label}>
      {tabs.map(({ id, label: name, count, late }) => (
        <button
          key={id}
          type="button"
          className={styles.tab}
          aria-pressed={selected === id}
          onClick={() => onSelect(id)}
        >
          {name}
          {count ? (
            <sup className={cx(styles.count, late && styles.late)} data-overdue={late || undefined}>
              {count}
            </sup>
          ) : null}
        </button>
      ))}
    </div>
  );
}
