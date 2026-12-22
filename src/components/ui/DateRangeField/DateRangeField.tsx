"use client";

import { useId } from "react";
import { fieldStyles } from "@/components/ui/Field/Field";
import { cx } from "@/lib/cx";
import styles from "./DateRangeField.module.css";

export type DateRange = { startDate: string; endDate: string };

type Props = {
  label: React.ReactNode;
  /** The label is for screen readers only, where a section title already says it. */
  hideLabel?: boolean;
  /** The inputs are `${idPrefix}startDate` and `${idPrefix}endDate`, their errors the same with `-err`. */
  idPrefix: string;
  value: DateRange;
  onChange: (patch: Partial<DateRange>) => void;
  startError?: string;
  endError?: string;
};

/** A date range as one control. The end follows a later start, so its picker opens on the right month. */
export function DateRangeField({ label, hideLabel, idPrefix, value, onChange, startError, endError }: Props) {
  const labelId = useId();
  const ends = [
    {
      key: "startDate",
      name: "Start date",
      error: startError,
      min: undefined,
      change: (startDate: string) =>
        onChange({
          startDate,
          ...(startDate && (!value.endDate || value.endDate < startDate) ? { endDate: startDate } : {}),
        }),
    },
    {
      key: "endDate",
      name: "End date",
      error: endError,
      min: value.startDate || undefined,
      change: (endDate: string) => onChange({ endDate }),
    },
  ] as const;

  return (
    <div className={fieldStyles.field} role="group" aria-labelledby={labelId}>
      <span className={cx(hideLabel && "visually-hidden")} id={labelId}>
        {label}
      </span>
      <div className={styles.ends} data-invalid={startError || endError ? true : undefined}>
        {ends.map((end) => (
          <input
            key={end.key}
            id={`${idPrefix}${end.key}`}
            type="date"
            aria-label={end.name}
            value={value[end.key]}
            min={end.min}
            onChange={(e) => end.change(e.target.value)}
            aria-invalid={end.error ? true : undefined}
            aria-describedby={end.error ? `${idPrefix}${end.key}-err` : undefined}
          />
        ))}
      </div>
      {ends.map((end) =>
        end.error ? (
          <span key={end.key} className={fieldStyles.error} id={`${idPrefix}${end.key}-err`}>
            {end.error}
          </span>
        ) : null,
      )}
    </div>
  );
}
