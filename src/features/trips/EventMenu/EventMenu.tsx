import { CalendarIcon, CheckIcon, SkipIcon } from "@/components/ui/Icon/icons";
import { MenuItem } from "@/components/ui/Menu/Menu";
import { fmtDay } from "@/lib/format";
import type { ItemOutcome, PlanItemDTO } from "@/shared/dto";

/** TRIP-13: Skip, Done and "Do it another day", the same in the row's menu and the event view's. */
export function OutcomeItems({
  item,
  canMove,
  onOutcome,
  onPickDay,
}: {
  item: PlanItemDTO;
  canMove: boolean;
  onOutcome: (outcome: ItemOutcome | null) => void;
  onPickDay: () => void;
}) {
  return (
    <>
      {item.outcome !== "skipped" ? (
        <MenuItem icon={<SkipIcon />} data-outcome="skipped" onClick={() => onOutcome("skipped")}>
          Skip
        </MenuItem>
      ) : (
        <MenuItem icon={<SkipIcon />} data-outcome="open" onClick={() => onOutcome(null)}>
          Undo skip
        </MenuItem>
      )}
      {item.outcome !== "done" ? (
        <MenuItem icon={<CheckIcon />} data-outcome="done" onClick={() => onOutcome("done")}>
          Done
        </MenuItem>
      ) : (
        <MenuItem icon={<CheckIcon />} data-outcome="open" onClick={() => onOutcome(null)}>
          Not done
        </MenuItem>
      )}
      {canMove ? (
        <MenuItem
          icon={<CalendarIcon />}
          data-move-day-open
          onClick={(e) => {
            // The menu stays open and shows the days.
            e.stopPropagation();
            onPickDay();
          }}
        >
          Do it another day
        </MenuItem>
      ) : null}
    </>
  );
}

export function DayItems({
  item,
  tripDates,
  onBack,
  onMove,
}: {
  item: PlanItemDTO;
  tripDates: string[];
  onBack: () => void;
  onMove: (date: string | null) => void;
}) {
  return (
    <>
      <MenuItem
        onClick={(e) => {
          e.stopPropagation();
          onBack();
        }}
      >
        ← Back
      </MenuItem>
      {tripDates
        .filter((d) => d !== item.localDate)
        .map((d) => (
          <MenuItem key={d} data-move-day={d} onClick={() => onMove(d)}>
            Day {tripDates.indexOf(d) + 1} · {fmtDay(d)}
          </MenuItem>
        ))}
      {item.localDate !== null ? (
        <MenuItem data-move-day="undated" onClick={() => onMove(null)}>
          Undated
        </MenuItem>
      ) : null}
    </>
  );
}
