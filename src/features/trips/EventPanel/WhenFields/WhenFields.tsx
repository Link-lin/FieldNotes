import type { ItemType } from "@/shared/dto";
import { lodgingNightsCount } from "@/shared/trip-insights";
import { CheckField, Field, FieldGrid, fieldStyles } from "@/components/ui/Field/Field";
import { TimeZoneSelect } from "@/components/ui/TimeZoneSelect/TimeZoneSelect";
import { zoneLabel } from "@/components/ui/TimeZoneSelect/zones";
import { cx } from "@/lib/cx";
import { fmtShort, plural } from "@/lib/format";
import { errorId, fieldId, type Choice, type WhenDraft } from "../event-edit";
import { ChoiceField } from "../ChoiceField/ChoiceField";
import styles from "./WhenFields.module.css";

const QUICK_NIGHTS = [1, 2, 3, 4, 5] as const;

type Props = {
  value: WhenDraft;
  onChange: (patch: Partial<WhenDraft>) => void;
  tripZone: string;
  tripDates: { startDate: string; endDate: string };
  /** The event's saved zone, offered first. */
  currentZone: string | null;
  /** When "lodging", renders compact Nights quick-pick buttons setting durationMinutes = nights * 1440 (PLAN-6). */
  itemType?: ItemType;
  error: (path: string) => string | undefined;
};

/** When a non-flight event happens (PLAN-1, PLAN-6, TIME-1): date or none yet, time, its own zone if not the trip's, duration. */
export function WhenFields({ value: v, onChange, tripZone, tripDates, currentZone, itemType, error }: Props) {
  const aria = (path: string) =>
    error(path) ? { "aria-invalid": true as const, "aria-describedby": errorId(path) } : {};
  const fe = (path: string) => ({ error: error(path), errorId: errorId(path) });
  // I6: saving outside the trip is allowed (parking the night before), but say so while typing.
  const outside = !v.noDate && !!v.date && (v.date < tripDates.startDate || v.date > tripDates.endDate);
  const parsedDuration = v.duration.trim() ? Number(v.duration) : null;
  const validDuration =
    parsedDuration !== null && Number.isFinite(parsedDuration) && parsedDuration > 0 ? parsedDuration : null;
  const activeNights = validDuration !== null ? lodgingNightsCount(validDuration) : null;
  const exactNights = validDuration !== null && validDuration % 1440 === 0 ? Math.round(validDuration / 1440) : null;
  return (
    <FieldGrid>
      <CheckField
        className={fieldStyles.wide}
        label="No date yet (shown under Undated)"
        checked={v.noDate}
        onChange={(e) => onChange({ noDate: e.target.checked })}
      />
      {!v.noDate ? (
        <>
          <Field label="Date" htmlFor={fieldId("localDate")} {...fe("localDate")}>
            <input
              id={fieldId("localDate")}
              type="date"
              value={v.date}
              onChange={(e) => onChange({ date: e.target.value })}
              {...aria("localDate")}
            />
          </Field>
          <Field
            label={
              <>
                Time <span className="muted">(optional)</span>
              </>
            }
            htmlFor={fieldId("localTime")}
            {...fe("localTime")}
          >
            <input
              id={fieldId("localTime")}
              type="time"
              value={v.time}
              onChange={(e) => onChange({ time: e.target.value, choice: "" })}
              {...aria("localTime")}
            />
          </Field>
          {outside ? (
            <p className={cx("note", fieldStyles.wide)} role="status">
              {fmtShort(v.date)} is outside the trip ({fmtShort(tripDates.startDate)} to {fmtShort(tripDates.endDate)}).
              You can still save it; it will be listed under Outside trip dates.
            </p>
          ) : null}
          {v.choice || error("timeDisambiguation") ? (
            <ChoiceField
              id={fieldId("timeDisambiguation")}
              value={v.choice}
              onChange={(choice: Choice) => onChange({ choice })}
              error={error("timeDisambiguation")}
              errorId={errorId("timeDisambiguation")}
            />
          ) : null}
          <TimeZoneSelect
            id={fieldId("timeZone")}
            label={
              <>
                Time zone <span className="muted">if not the trip&apos;s</span>
              </>
            }
            hint="Only for an event that happens somewhere else, such as a call at home."
            empty={`Trip zone (${zoneLabel(tripZone)})`}
            value={v.zone}
            onChange={(zone) => onChange({ zone, choice: "" })}
            place={null}
            currentZone={currentZone}
            fromPlace={false}
            error={error("timeZone")}
            errorId={errorId("timeZone")}
          />
          <Field
            label={
              <>
                Duration in minutes <span className="muted">(optional)</span>
              </>
            }
            htmlFor={fieldId("durationMinutes")}
            className={itemType === "lodging" ? fieldStyles.wide : undefined}
            {...fe("durationMinutes")}
          >
            <input
              id={fieldId("durationMinutes")}
              type="number"
              min={1}
              max={20160}
              value={v.duration}
              onChange={(e) => onChange({ duration: e.target.value })}
              {...aria("durationMinutes")}
            />
            {itemType === "lodging" ? (
              <div className={styles.nightsRow} data-lodging-nights>
                <span className={styles.nightsLabel}>
                  {activeNights !== null ? `Stay length: ${plural(activeNights, "night")}` : "Quick nights:"}
                </span>
                <div className={styles.nightsButtons} role="group" aria-label="Stay length in nights">
                  {QUICK_NIGHTS.map((n) => (
                    <button
                      key={n}
                      type="button"
                      className={styles.nightBtn}
                      aria-pressed={exactNights === n}
                      aria-label={`${plural(n, "night")}`}
                      onClick={() => onChange({ duration: String(n * 1440) })}
                    >
                      {n}n
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </Field>
        </>
      ) : null}
    </FieldGrid>
  );
}
