"use client";

import { useRef, useState } from "react";
import { IDEA_TYPES } from "@/shared/dto";
import { parseQuickAdd, type NonFlightItemType } from "@/shared/quick-add";
import type { ItemInput } from "@/shared/schemas";
import { Button } from "@/components/ui/Button/Button";
import { PlusIcon } from "@/components/ui/Icon/icons";
import { focusSoon } from "@/lib/dom";
import { TYPE_LABEL } from "@/lib/format";
import styles from "./QuickAddRow.module.css";

export type QuickAddPrefill = {
  title: string;
  localTime: string | null;
  type: NonFlightItemType;
  mapUrl: string | null;
  location: string | null;
};

/** PLAN-9: the quiet last row of a day. Its type and buttons appear once it has focus or text. */
export function QuickAddRow({
  date,
  placeholder,
  onAdd,
  onFullDetails,
}: {
  date: string;
  placeholder: string;
  /** Adds the event; resolves to why not, when it was refused. */
  onAdd: (input: ItemInput) => Promise<string | null>;
  onFullDetails: (prefill: QuickAddPrefill) => void;
}) {
  const [text, setText] = useState("");
  const [fallbackType, setFallbackType] = useState<NonFlightItemType>("activity");
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const parsed = parseQuickAdd(text, fallbackType);
    if (!parsed) {
      setError("Enter an event title (e.g. 09:30 Coffee at Arsicault).");
      inputRef.current?.focus();
      return;
    }

    const submittedText = text;
    setText("");
    focusSoon(() => inputRef.current);

    const refused = await onAdd({
      type: parsed.type,
      title: parsed.title,
      location: parsed.location,
      notes: null,
      links: [],
      mapUrl: parsed.mapUrl,
      bookingStatus: "not_required",
      bookingDueDate: null,
      plannedPrice: null,
      paidPrice: null,
      confirmationRef: null,
      localDate: date,
      localTime: parsed.localTime,
      timeZone: null,
      timeDisambiguation: null,
      durationMinutes: null,
    });
    if (!refused) return;
    setText((cur) => (cur.trim() ? cur : submittedText));
    setError(refused);
    focusSoon(() => inputRef.current);
  }

  return (
    <form
      className={styles.wrap}
      data-quick-add={date}
      data-filled={text.trim() ? "true" : undefined}
      data-print-hide
      onSubmit={(e) => void handleSubmit(e)}
      noValidate
    >
      <div className={styles.row}>
        <input
          ref={inputRef}
          type="text"
          className={styles.input}
          value={text}
          maxLength={2048}
          placeholder={placeholder}
          aria-label={`Quick add to ${date}`}
          aria-invalid={error ? true : undefined}
          data-quick-add-input={date}
          onChange={(e) => {
            setText(e.target.value);
            if (error) setError(null);
          }}
        />
        <select
          className={styles.typeSelect}
          value={fallbackType}
          aria-label="Default event type"
          data-quick-add-type={date}
          onChange={(e) => setFallbackType(e.target.value as NonFlightItemType)}
        >
          {IDEA_TYPES.map((t) => (
            <option key={t} value={t}>
              {TYPE_LABEL[t]}
            </option>
          ))}
        </select>
        <div className={styles.actions}>
          <Button type="submit" variant="fill" className={styles.addBtn} data-quick-add-submit={date}>
            <PlusIcon />
            Add
          </Button>
          <Button
            type="button"
            variant="quiet"
            className={styles.detailsBtn}
            data-quick-add-details={date}
            onClick={() =>
              onFullDetails(
                parseQuickAdd(text, fallbackType) ?? {
                  title: text.trim().slice(0, 200),
                  localTime: null,
                  type: fallbackType,
                  mapUrl: null,
                  location: null,
                },
              )
            }
          >
            Full details…
          </Button>
        </div>
      </div>
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}
