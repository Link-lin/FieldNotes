"use client";

import { useId, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import type { FieldError, PlaceDTO, PlanItemDTO, TripDetailDTO, TripIdeaDTO, TripSummaryDTO } from "@/shared/dto";
import { normalizePlaceTitle } from "@/shared/recommendations";
import { addDays } from "@/shared/time";
import { Banner } from "@/components/ui/Banner/Banner";
import { Button } from "@/components/ui/Button/Button";
import { DestinationInput } from "@/components/ui/DestinationInput/DestinationInput";
import { Field, FieldGrid, FormError } from "@/components/ui/Field/Field";
import { Modal, ModalActions } from "@/components/ui/Modal/Modal";
import { TimeZoneSelect } from "@/components/ui/TimeZoneSelect/TimeZoneSelect";
import { useToast } from "@/components/ui/Toast/Toast";
import { api } from "@/lib/api";
import { plural } from "@/lib/format";
import styles from "./DuplicatePlacesDialog.module.css";

type Props = {
  trip: TripDetailDTO["trip"];
  items: readonly PlanItemDTO[];
  ideas: readonly TripIdeaDTO[];
  triggerSelector?: string | null;
  onClose: () => void;
};

type DestinationMode = "ideas" | "itinerary";

function defaultCopyTitle(sourceTitle: string): string {
  const suffix = " (copy)";
  const trimmed = sourceTitle.trim();
  if (trimmed.length + suffix.length <= 120) return `${trimmed}${suffix}`;
  return `${trimmed.slice(0, 120 - suffix.length).trimEnd()}${suffix}`;
}

/**
 * DASH-9: Portaled modal to reuse non-flight places from a readable trip into a clean new trip
 * (either as saved Ideas or Undated itinerary stops), stripping dates, flights, prices, paid
 * spend, booking state, confirmation refs, and Gmail links.
 */
export function DuplicatePlacesDialog({ trip, items, ideas, triggerSelector, onClose }: Props) {
  const router = useRouter();
  const toast = useToast();
  const fid = useId();

  const defaultStart = addDays(trip.today, 30);
  const defaultEnd = addDays(defaultStart, Math.max(0, trip.dayCount - 1));

  const [title, setTitle] = useState(() => defaultCopyTitle(trip.title));
  const [destination, setDestination] = useState(trip.destination);
  const [startDate, setStartDate] = useState(defaultStart);
  const [endDate, setEndDate] = useState(defaultEnd);
  const [timeZone, setTimeZone] = useState(trip.timeZone);
  const [place, setPlace] = useState<PlaceDTO | null>(null);
  const [zoneTouched, setZoneTouched] = useState(false);
  const [destinationMode, setDestinationMode] = useState<DestinationMode>("ideas");
  const [includeIdeas, setIncludeIdeas] = useState(() => ideas.length > 0);
  const [includeNotes, setIncludeNotes] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<FieldError[]>([]);
  const [message, setMessage] = useState<string | null>(null);

  const fieldId = (name: string) => `${fid}-${name}`;
  const err = (path: string) => errors.find((e) => e.path === path || e.path.startsWith(`${path}.`))?.message;
  const aria = (name: string) =>
    err(name) ? { "aria-invalid": true as const, "aria-describedby": `${fid}-${name}-err` } : {};

  const copySummary = useMemo(() => {
    const seen = new Set<string>();
    for (const item of items) {
      if (item.type === "flight") continue;
      const norm = normalizePlaceTitle(item.title);
      if (!norm) continue;
      seen.add(`${item.type}\u0000${norm}`);
    }
    if (includeIdeas) {
      for (const idea of ideas) {
        const norm = normalizePlaceTitle(idea.title);
        if (!norm) continue;
        seen.add(`${idea.type}\u0000${norm}`);
      }
    }
    const cap = destinationMode === "ideas" ? 100 : 250;
    return {
      uniqueCount: seen.size,
      willCopy: Math.min(seen.size, cap),
      cap,
    };
  }, [destinationMode, ideas, includeIdeas, items]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErrors([]);
    setMessage(null);

    const res = await api<{
      trip: TripSummaryDTO;
      copiedCount: number;
      destinationMode: DestinationMode;
    }>("POST", `/api/trips/${trip.id}/duplicate-places`, {
      title,
      destination,
      startDate,
      endDate,
      timeZone,
      destinationMode,
      includeIdeas,
      includeNotes,
    });

    if (!res.ok) {
      setBusy(false);
      setErrors(res.fields);
      setMessage(res.message);
      const first = res.fields[0]?.path.split(".")[0];
      requestAnimationFrame(() => document.getElementById(first ? fieldId(first) : fieldId("form-error"))?.focus());
      return;
    }

    onClose();
    toast({
      message: `Created "${res.data.trip.title}" (${plural(res.data.copiedCount, "place")} copied).`,
      quiet: true,
    });
    router.push(`/trips/${res.data.trip.id}${res.data.destinationMode === "ideas" ? "?view=ideas" : ""}`);
  }

  return (
    <Modal
      title="Reuse places in new trip"
      subtitle={`Copy non-flight places from "${trip.title}" into a clean new trip.`}
      onClose={onClose}
      triggerSelector={triggerSelector}
    >
      <form className={styles.form} onSubmit={(e) => void handleSubmit(e)} noValidate data-duplicate-places-form>
        <Banner tone="info" className={styles.privacyBanner}>
          Only places and public map links copy over. Dates, flights, prices, paid spend, booking states, confirmation
          codes, non-map links, and Gmail links are never copied.
        </Banner>

        <Field label="New trip name" htmlFor={fieldId("title")} error={err("title")} errorId={`${fid}-title-err`}>
          <input
            id={fieldId("title")}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={120}
            required
            {...aria("title")}
          />
        </Field>

        <Field
          label="Main destination"
          htmlFor={fieldId("destination")}
          error={err("destination")}
          errorId={`${fid}-destination-err`}
          hint="Pick a suggestion to pin the new trip on the globe, or enter any place name."
          hintId={`${fid}-destination-hint`}
        >
          <DestinationInput
            id={fieldId("destination")}
            value={destination}
            onChange={(val) => {
              setDestination(val);
              if (place && val !== place.label) setPlace(null);
            }}
            onPick={(picked) => {
              setPlace(picked);
              const z = picked.timeZones[0];
              if (!zoneTouched && z) setTimeZone(z);
            }}
            invalid={Boolean(err("destination"))}
            describedBy={err("destination") ? `${fid}-destination-err` : `${fid}-destination-hint`}
          />
        </Field>

        <FieldGrid>
          <Field
            label="Start date"
            htmlFor={fieldId("startDate")}
            error={err("startDate")}
            errorId={`${fid}-startDate-err`}
          >
            <input
              id={fieldId("startDate")}
              type="date"
              value={startDate}
              onChange={(e) => {
                const nextStart = e.target.value;
                setStartDate(nextStart);
                if (nextStart && (!endDate || endDate < nextStart)) setEndDate(nextStart);
              }}
              {...aria("startDate")}
            />
          </Field>
          <Field label="End date" htmlFor={fieldId("endDate")} error={err("endDate")} errorId={`${fid}-endDate-err`}>
            <input
              id={fieldId("endDate")}
              type="date"
              value={endDate}
              min={startDate || undefined}
              onChange={(e) => setEndDate(e.target.value)}
              {...aria("endDate")}
            />
          </Field>
        </FieldGrid>

        <TimeZoneSelect
          id={fieldId("timeZone")}
          value={timeZone}
          onChange={(z) => {
            setTimeZone(z);
            setZoneTouched(true);
          }}
          place={place}
          currentZone={trip.timeZone}
          fromPlace={!zoneTouched}
          error={err("timeZone")}
          errorId={`${fid}-timeZone-err`}
        />

        <fieldset className={styles.fieldset}>
          <legend className={styles.legend}>Where to place copied stops</legend>
          <div className={styles.modeGrid}>
            <label className={styles.modeCard} data-selected={destinationMode === "ideas" || undefined}>
              <input
                type="radio"
                name={`${fid}-mode`}
                value="ideas"
                checked={destinationMode === "ideas"}
                onChange={() => setDestinationMode("ideas")}
              />
              <span className={styles.modeBody}>
                <span className={styles.modeTitle}>Save to Ideas shortlist</span>
                <span className={styles.modeHint}>Great for planning from scratch</span>
              </span>
            </label>
            <label className={styles.modeCard} data-selected={destinationMode === "itinerary" || undefined}>
              <input
                type="radio"
                name={`${fid}-mode`}
                value="itinerary"
                checked={destinationMode === "itinerary"}
                onChange={() => setDestinationMode("itinerary")}
              />
              <span className={styles.modeBody}>
                <span className={styles.modeTitle}>Save as Undated itinerary stops</span>
                <span className={styles.modeHint}>Keeps saved map pins ready to assign to days</span>
              </span>
            </label>
          </div>
        </fieldset>

        <div className={styles.checks}>
          <label className={styles.checkRow}>
            <input
              type="checkbox"
              checked={includeIdeas}
              onChange={(e) => setIncludeIdeas(e.target.checked)}
              data-dup-include-ideas
            />
            <span className={styles.checkText}>
              <span className={styles.checkLabel}>
                Include saved Ideas{ideas.length > 0 ? ` (${ideas.length})` : " (none saved)"}
              </span>
            </span>
          </label>

          <label className={styles.checkRow}>
            <input
              type="checkbox"
              checked={includeNotes}
              onChange={(e) => setIncludeNotes(e.target.checked)}
              data-dup-include-notes
            />
            <span className={styles.checkText}>
              <span className={styles.checkLabel}>Include personal notes</span>
              <span className={styles.checkHint}>Review notes for any private details before sharing.</span>
            </span>
          </label>
        </div>

        <p className={styles.countSummary} data-dup-count-summary>
          {copySummary.willCopy > 0
            ? `Will copy ${plural(copySummary.willCopy, "non-flight place")}${
                copySummary.uniqueCount > copySummary.cap ? ` (capped at ${copySummary.cap})` : ""
              }.`
            : "No non-flight places found — this will create an empty trip."}
        </p>

        {message ? <FormError id={fieldId("form-error")}>{message}</FormError> : null}

        <ModalActions>
          <Button type="button" variant="quiet" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="fill" disabled={busy} data-dup-submit>
            {busy ? "Creating trip…" : "Create clean trip"}
          </Button>
        </ModalActions>
      </form>
    </Modal>
  );
}
