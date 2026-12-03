"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { PlanItemDTO, TripDayNoteDTO } from "@/shared/dto";
import type { LodgingNight } from "@/shared/trip-insights";
import { Button } from "@/components/ui/Button/Button";
import { BedIcon, NoteIcon, PlusIcon, SparkleIcon } from "@/components/ui/Icon/icons";
import { Tag } from "@/components/ui/Tag/Tag";
import { api } from "@/lib/api";
import { cx } from "@/lib/cx";
import { QuickAddRow, type QuickAddPrefill } from "./QuickAddRow/QuickAddRow";
import styles from "./DaySection.module.css";

type Props = {
  title: string;
  titleId?: string;
  /** Small caps line on the right: "Day 03 of 10", "No date yet". */
  meta: React.ReactNode;
  /** Highlight the meta line (outside the trip dates). */
  outside?: boolean;
  empty?: boolean;
  note?: React.ReactNode;
  /** PLAN-7: persisted per-day headline and reminder note. */
  dayNote?: TripDayNoteDTO | null;
  /** Trip ID, time zone, and YYYY-MM-DD date for saving day notes (PLAN-7) and quick-add (PLAN-9). */
  tripId?: string;
  tripZone?: string;
  date?: string;
  /** Owners and editors can add/edit/clear day titles and notes (PLAN-7). */
  canEditDayNote?: boolean;
  onDayNoteSaved?: () => void;
  /** PLAN-6: continuing multi-night stays covering this date (nightIndex > 1). */
  continuingLodging?: LodgingNight[];
  onOpenLodging?: (itemId: string) => void;
  /** Shows the dashed "Add an event to this day" row (people who can edit). */
  onAdd?: () => void;
  /** PLAN-9: inline quick-add callbacks for dated days when editable. */
  onQuickAddOptimistic?: (item: PlanItemDTO) => void;
  onQuickAddCreated?: (item: PlanItemDTO, tempId?: string) => void;
  onQuickAddFailed?: (tempId: string) => void;
  onQuickAddFullDetails?: (prefill: QuickAddPrefill) => void;
  /** Empty-day AI fill trigger beside "Add an event to this day" (owners/editors when AI is configured). */
  onFillWithAi?: () => void;
  /** Populated-day header trigger to attach this day as AI chat context (owners/editors when AI is configured). */
  onAskDayAi?: () => void;
  addKey?: string;
  /** The date this section is for; hovering or focusing its heading points the map at that day. */
  highlightDay?: string;
  /** Number of pending AI proposals on this day (CHAT-4). */
  proposedCount?: number;
  className?: string;
  children?: React.ReactNode;
};

/** One day of the itinerary, or the Undated / Undated flights / Recently deleted blocks after the last day. */
export function DaySection({
  title,
  titleId,
  meta,
  outside,
  empty,
  note,
  dayNote = null,
  tripId,
  tripZone,
  date,
  canEditDayNote = false,
  onDayNoteSaved,
  continuingLodging = [],
  onOpenLodging,
  onAdd,
  onQuickAddOptimistic,
  onQuickAddCreated,
  onQuickAddFailed,
  onQuickAddFullDetails,
  onFillWithAi,
  onAskDayAi,
  addKey,
  highlightDay,
  proposedCount = 0,
  className,
  children,
}: Props) {
  const [editingNote, setEditingNote] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [noteDraft, setNoteDraft] = useState("");
  const [savingNote, setSavingNote] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const formId = useId();

  const hasDayNote = Boolean(dayNote?.title || dayNote?.note);
  const editableNote = Boolean(canEditDayNote && tripId && date);

  useEffect(() => {
    if (editingNote) {
      requestAnimationFrame(() => titleInputRef.current?.focus());
    }
  }, [editingNote]);

  function openNoteEditor() {
    setTitleDraft(dayNote?.title ?? "");
    setNoteDraft(dayNote?.note ?? "");
    setNoteError(null);
    setEditingNote(true);
  }

  function closeNoteEditor(restoreFocus = true) {
    setEditingNote(false);
    setNoteError(null);
    if (restoreFocus) {
      requestAnimationFrame(() => triggerRef.current?.focus());
    }
  }

  async function saveDayNote(nextTitle: string | null, nextNote: string | null) {
    if (!tripId || !date) return;
    setSavingNote(true);
    setNoteError(null);
    const res = await api<TripDayNoteDTO>("PUT", `/api/trips/${tripId}/days/${date}`, {
      title: nextTitle,
      note: nextNote,
    });
    setSavingNote(false);
    if (!res.ok) {
      setNoteError(res.message);
      return;
    }
    setEditingNote(false);
    onDayNoteSaved?.();
    requestAnimationFrame(() => triggerRef.current?.focus());
  }

  function handleFormSubmit(e: React.FormEvent) {
    e.preventDefault();
    void saveDayNote(titleDraft.trim() || null, noteDraft.trim() || null);
  }

  function handleFormKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeNoteEditor(true);
    }
  }

  return (
    <section
      className={cx(styles.day, className)}
      data-day-section={date}
      data-empty={empty}
      data-outside={outside}
      data-has-proposals={proposedCount > 0 ? "true" : undefined}
      aria-label={titleId ? undefined : title}
      aria-labelledby={titleId}
    >
      <div className={styles.head} data-hl-day={highlightDay}>
        <div className={styles.headLead}>
          <h2 id={titleId}>{title}</h2>
          {dayNote?.title ? (
            <span className={styles.dayHeadline} data-day-title={date}>
              {dayNote.title}
            </span>
          ) : null}
        </div>
        <span className={cx("mono", styles.meta)}>
          {meta}
          {proposedCount > 0 ? <span className={styles.proposedPill}>+{proposedCount} proposed</span> : null}
          {editableNote ? (
            <button
              ref={triggerRef}
              type="button"
              className={styles.dayNoteBtn}
              data-day-note-btn={date}
              data-print-hide
              aria-expanded={editingNote}
              aria-controls={editingNote ? `${formId}-form` : undefined}
              onClick={() => (editingNote ? closeNoteEditor(false) : openNoteEditor())}
            >
              <NoteIcon />
              <span>{hasDayNote ? "Edit day note" : "Add day note"}</span>
            </button>
          ) : null}
          {onAskDayAi ? (
            <button
              type="button"
              className={styles.askDayBtn}
              data-ask-day-ai={addKey}
              data-print-hide
              aria-label={`Ask AI about ${title}`}
              onClick={onAskDayAi}
            >
              <SparkleIcon />
              <span>Ask AI</span>
            </button>
          ) : null}
        </span>
      </div>

      {editingNote && editableNote ? (
        <form
          id={`${formId}-form`}
          className={styles.noteForm}
          data-day-note-form={date}
          data-print-hide
          onSubmit={handleFormSubmit}
          onKeyDown={handleFormKeyDown}
        >
          <div className={styles.noteFields}>
            <label className={styles.noteField}>
              <span className={styles.noteFieldLabel}>
                Day title <span className="muted">optional</span>
              </span>
              <input
                ref={titleInputRef}
                type="text"
                maxLength={120}
                value={titleDraft}
                disabled={savingNote}
                placeholder="e.g. Road to Hāna"
                onChange={(e) => setTitleDraft(e.target.value)}
              />
            </label>
            <label className={styles.noteField}>
              <span className={styles.noteFieldLabel}>
                Day note <span className="muted">optional</span>
              </span>
              <textarea
                rows={3}
                maxLength={2000}
                value={noteDraft}
                disabled={savingNote}
                placeholder="Reminders, tickets, or tips for this day…"
                onChange={(e) => setNoteDraft(e.target.value)}
              />
            </label>
          </div>
          {noteError ? (
            <p className={styles.noteError} role="alert">
              {noteError}
            </p>
          ) : null}
          <div className={styles.noteFormActions}>
            <Button type="submit" variant="fill" disabled={savingNote}>
              {savingNote ? "Saving…" : "Save"}
            </Button>
            <Button type="button" variant="outline" disabled={savingNote} onClick={() => closeNoteEditor(true)}>
              Cancel
            </Button>
            {hasDayNote ? (
              <Button
                type="button"
                variant="quiet"
                disabled={savingNote}
                className={styles.clearNoteBtn}
                onClick={() => void saveDayNote(null, null)}
              >
                Clear
              </Button>
            ) : null}
          </div>
        </form>
      ) : dayNote?.note ? (
        <p className={styles.dayNote} data-day-note={date}>
          {dayNote.note}
        </p>
      ) : null}

      {continuingLodging.length > 0 ? (
        <div className={styles.stayStrip} data-stay-strip={date} aria-label="Continuing lodging">
          {continuingLodging.map((stay) => (
            <button
              key={`${stay.itemId}-${stay.nightIndex}`}
              type="button"
              className={styles.stayBtn}
              data-stay-item={stay.itemId}
              onClick={() => onOpenLodging?.(stay.itemId)}
            >
              <span className={styles.stayLead}>
                <BedIcon />
                <span className={styles.stayPrefix}>Staying at:</span>
                <strong className={styles.stayTitle}>{stay.title}</strong>
                <span className={cx("mono", styles.stayNight)}>
                  Night {stay.nightIndex} of {stay.totalNights}
                </span>
              </span>
              {stay.bookingStatus === "booked" ? (
                <Tag tone="booked">Booked</Tag>
              ) : stay.bookingStatus === "needs_booking" ? (
                <Tag tone="need">Needs booking</Tag>
              ) : null}
            </button>
          ))}
        </div>
      ) : null}

      {note ? <p className="note">{note}</p> : null}
      {children}
      {tripId && tripZone && date && onQuickAddCreated && onQuickAddFullDetails ? (
        <QuickAddRow
          tripId={tripId}
          tripZone={tripZone}
          date={date}
          onOptimisticCreate={onQuickAddOptimistic}
          onCreated={onQuickAddCreated}
          onCreateFailed={onQuickAddFailed}
          onFullDetails={onQuickAddFullDetails}
        />
      ) : null}
      {onAdd || onFillWithAi ? (
        <div className={styles.dayActions} data-has-ai={onFillWithAi ? "true" : undefined} data-print-hide>
          {onAdd ? (
            <button className={styles.add} type="button" data-add-day={addKey} onClick={onAdd}>
              <PlusIcon /> Add an event to this day
            </button>
          ) : null}
          {onFillWithAi ? (
            <button className={styles.fillAi} type="button" data-fill-day-ai={addKey} onClick={onFillWithAi}>
              <SparkleIcon /> Fill this day with AI
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/** "· Today" after a date. */
export function TodayMark() {
  return <span className={styles.today}> · Today</span>;
}

/** The "Unscheduled" heading between timed and date-only events of a day (PLAN-1). */
export function SubHeading({ children }: { children: React.ReactNode }) {
  return <h3 className={cx("mono", styles.sub)}>{children}</h3>;
}
