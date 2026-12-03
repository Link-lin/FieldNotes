"use client";

import { useRef, useState } from "react";
import { IDEA_TYPES, type PlanItemDTO } from "@/shared/dto";
import { parseQuickAdd, type NonFlightItemType, type ParsedQuickAdd } from "@/shared/quick-add";
import { Button } from "@/components/ui/Button/Button";
import { PlusIcon } from "@/components/ui/Icon/icons";
import { api } from "@/lib/api";
import { TYPE_LABEL } from "@/lib/format";
import styles from "./QuickAddRow.module.css";

export type QuickAddPrefill = {
  title: string;
  localTime: string | null;
  type: NonFlightItemType;
  mapUrl: string | null;
  location: string | null;
};

type Props = {
  tripId: string;
  date: string;
  onCreated: (item: PlanItemDTO) => void;
  onFullDetails: (prefill: QuickAddPrefill) => void;
};

/**
 * PLAN-9: Single-line inline day quick-add composer for owners and editors.
 * Supports leading 12h/24h times, pasted map links, and explicit type hints (`· meal`, `#meal`),
 * keeping focus in the input after submit for rapid multi-stop entry.
 */
export function QuickAddRow({ tripId, date, onCreated, onFullDetails }: Props) {
  const [text, setText] = useState("");
  const [fallbackType, setFallbackType] = useState<NonFlightItemType>("activity");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);

    const parsed: ParsedQuickAdd | null = parseQuickAdd(text, fallbackType);
    if (!parsed) {
      setError("Enter an event title (e.g. 09:30 Coffee at Arsicault).");
      inputRef.current?.focus();
      return;
    }

    setBusy(true);
    const res = await api<PlanItemDTO>("POST", `/api/trips/${tripId}/items`, {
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
    setBusy(false);

    if (!res.ok) {
      setError(res.fields[0]?.message ?? res.message);
      inputRef.current?.focus();
      return;
    }

    setText("");
    onCreated(res.data);
    requestAnimationFrame(() => inputRef.current?.focus());
  }

  function handleFullDetails() {
    const parsed = parseQuickAdd(text, fallbackType);
    onFullDetails(
      parsed ?? {
        title: text.trim().slice(0, 200),
        localTime: null,
        type: fallbackType,
        mapUrl: null,
        location: null,
      },
    );
  }

  return (
    <form
      className={styles.wrap}
      data-quick-add={date}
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
          disabled={busy}
          maxLength={2048}
          placeholder="09:30 Coffee at Arsicault, or paste a map link…"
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
          disabled={busy}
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
          <Button type="submit" variant="fill" disabled={busy} className={styles.addBtn} data-quick-add-submit={date}>
            <PlusIcon />
            {busy ? "Adding…" : "Add"}
          </Button>
          <Button
            type="button"
            variant="quiet"
            disabled={busy}
            className={styles.detailsBtn}
            data-quick-add-details={date}
            onClick={handleFullDetails}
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
