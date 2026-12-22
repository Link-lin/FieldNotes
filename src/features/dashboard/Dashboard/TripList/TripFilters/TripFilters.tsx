import type { TripSummaryDTO } from "@/shared/dto";
import { Tabs } from "@/components/ui/Tabs/Tabs";
import { STATUS_LABEL } from "@/lib/format";
import type { Filter } from "../TripList";
import styles from "./TripFilters.module.css";

const FILTERS = ["all", "upcoming", "ongoing", "past"] as const;

/** All, Upcoming, Ongoing and Past, each with its count. */
export function TripFilters({
  trips,
  value,
  onChange,
}: {
  trips: TripSummaryDTO[];
  value: Filter;
  onChange: (f: Filter) => void;
}) {
  const count = (f: Filter) => trips.filter((t) => f === "all" || t.status === f).length;
  return (
    <div className={styles.filters}>
      <Tabs
        label="Filter trips by date status"
        selected={value}
        onSelect={onChange}
        tabs={FILTERS.map((f) => ({ id: f, label: f === "all" ? "All" : STATUS_LABEL[f], count: count(f) }))}
      />
    </div>
  );
}
