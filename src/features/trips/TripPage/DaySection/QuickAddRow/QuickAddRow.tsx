"use client";

import { useRef, useState } from "react";
import { IDEA_TYPES, type PlanItemDTO } from "@/shared/dto";
import { coordinatesFromMapUrl, providerLabel } from "@/shared/map-links";
import { parseQuickAdd, type NonFlightItemType, type ParsedQuickAdd } from "@/shared/quick-add";
import { resolveLocal } from "@/shared/time";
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
  tripZone: string;
  date: string;
  onOptimisticCreate?: (item: PlanItemDTO) => void;
  onCreated: (item: PlanItemDTO, tempId?: string) => void;
  onCreateFailed?: (tempId: string) => void;
  onFullDetails: (prefill: QuickAddPrefill) => void;
};

/**
 * PLAN-9: Single-line inline day quick-add composer for owners and editors.
 * Inserts optimistically in < 16 ms on submit while preserving focus for rapid multi-stop entry,
 * then reconciles with the server item or rolls back cleanly on failure.
 */
export function QuickAddRow({
  tripId,
  tripZone,
  date,
  onOptimisticCreate,
  onCreated,
  onCreateFailed,
  onFullDetails,
}: Props) {
  const [text, setText] = useState("");
  const [fallbackType, setFallbackType] = useState<NonFlightItemType>("activity");
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    const parsed: ParsedQuickAdd | null = parseQuickAdd(text, fallbackType);
    if (!parsed) {
      setError("Enter an event title (e.g. 09:30 Coffee at Arsicault).");
      inputRef.current?.focus();
      return;
    }

    const submittedText = text;
    const tempId =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? `optimistic-${crypto.randomUUID()}`
        : `optimistic-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    if (onOptimisticCreate) {
      const nowIso = new Date().toISOString();
      const coords = parsed.mapUrl ? coordinatesFromMapUrl(parsed.mapUrl) : null;
      const resolvedTime = parsed.localTime ? resolveLocal(date, parsed.localTime, tripZone, null) : null;
      onOptimisticCreate({
        id: tempId,
        version: 0,
        type: parsed.type,
        title: parsed.title,
        source: "manual",
        reviewedAt: null,
        location: parsed.location,
        notes: null,
        links: [],
        mapUrl: parsed.mapUrl,
        mapProvider: parsed.mapUrl ? providerLabel(parsed.mapUrl) : null,
        coordinates: coords ? { latitude: coords[0], longitude: coords[1], source: "map_link" } : null,
        bookingStatus: "not_required",
        bookingDueDate: null,
        bookingDueState: null,
        plannedPrice: null,
        paidPrice: null,
        confirmationRef: null,
        localDate: date,
        localTime: parsed.localTime,
        timeZone: null,
        timeDisambiguation: null,
        durationMinutes: null,
        timelineDate: date,
        sortInstant: resolvedTime && resolvedTime.ok ? new Date(resolvedTime.epochMs).toISOString() : null,
        flightDetails: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }

    setText("");
    requestAnimationFrame(() => inputRef.current?.focus());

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

    if (!res.ok) {
      onCreateFailed?.(tempId);
      setText((cur) => (cur.trim() ? cur : submittedText));
      setError(res.fields[0]?.message ?? res.message);
      requestAnimationFrame(() => inputRef.current?.focus());
      return;
    }

    onCreated(res.data, tempId);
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
