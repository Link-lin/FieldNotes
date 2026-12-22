"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { TripDayNoteDTO } from "@/shared/dto";
import type { ItemInput } from "@/shared/schemas";
import { stayName } from "@/shared/stay";
import type { LodgingNight } from "@/shared/trip-insights";
import { SkyIcon } from "../../weather/SkyIcon";
import type { DayHeading } from "../../weather/words";
import { Button } from "@/components/ui/Button/Button";
import { BedIcon, DotsIcon, NoteIcon, SparkleIcon, SwapIcon } from "@/components/ui/Icon/icons";
import { Menu, MenuItem } from "@/components/ui/Menu/Menu";
import { Tag } from "@/components/ui/Tag/Tag";
import { NeedsConnection } from "@/components/ui/NeedsConnection/NeedsConnection";
import { useOnline } from "@/lib/connection";
import { cx } from "@/lib/cx";
import { focusSoon } from "@/lib/dom";
import { QuickAddRow, type QuickAddPrefill } from "./QuickAddRow/QuickAddRow";
import { api, NEEDS_CONNECTION } from "@/lib/api";
import styles from "./DaySection.module.css";

/** One day of the itinerary, or the Undated and Undated flights sections: a heading, its events and a quiet add row. */
export function DaySection({
  title,
  titleId,
  sub,
  label,
  outside,
  empty,
  note,
  dayNote = null,
  tripId,
  date,
  canEditDayNote = false,
  onDayNoteSaved,
  continuingLodging = [],
  onOpenLodging,
  onQuickAdd,
  onQuickAddFullDetails,
  onFillWithAi,
  onAskDayAi,
  onSwap,
  weather,
  drier,
  highlightDay,
  proposedCount = 0,
  children,
}: {
  title: string;
  titleId?: string;
  /** Beside the title: the date, and whether it is today. */
  sub?: React.ReactNode;
  /** The accessible name of the section and the word in its add row. */
  label?: { name: string; add: string };
  outside?: boolean;
  empty?: boolean;
  note?: React.ReactNode;
  dayNote?: TripDayNoteDTO | null;
  tripId?: string;
  date?: string;
  canEditDayNote?: boolean;
  onDayNoteSaved?: (date: string, saved: TripDayNoteDTO) => void;
  continuingLodging?: LodgingNight[];
  onOpenLodging?: (itemId: string) => void;
  onQuickAdd?: (input: ItemInput) => Promise<string | null>;
  onQuickAddFullDetails?: (prefill: QuickAddPrefill) => void;
  onFillWithAi?: () => void;
  onAskDayAi?: () => void;
  onSwap?: () => void;
  /** The day's forecast, where there is one. */
  weather?: DayHeading | null;
  /** A day to trade with that would keep an event dry. */
  drier?: { day: string; event: string; onSwap: () => void } | null;
  highlightDay?: string;
  proposedCount?: number;
  children?: React.ReactNode;
}) {
  const [editingNote, setEditingNote] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [noteDraft, setNoteDraft] = useState("");
  const [savingNote, setSavingNote] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const formId = useId();

  const online = useOnline();
  const hasDayNote = Boolean(dayNote?.title || dayNote?.note);
  const editableNote = Boolean(canEditDayNote && tripId && date);

  const hasMenu = editableNote || Boolean(onAskDayAi) || Boolean(onSwap);

  useEffect(() => {
    if (editingNote) focusSoon(() => titleInputRef.current);
  }, [editingNote]);

  function closeNoteEditor(restoreFocus = true) {
    setEditingNote(false);
    setNoteError(null);
    if (restoreFocus) focusSoon(() => triggerRef.current);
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
    if (!res.ok) return setNoteError(res.message);
    setEditingNote(false);
    onDayNoteSaved?.(date, res.data);
    focusSoon(() => triggerRef.current);
  }

  function toggleNoteEditor() {
    setMenuOpen(false);
    if (editingNote) return closeNoteEditor(false);
    setTitleDraft(dayNote?.title ?? "");
    setNoteDraft(dayNote?.note ?? "");
    setNoteError(null);
    setEditingNote(true);
  }

  return (
    <section
      className={styles.day}
      data-day-section={date}
      data-has-menus={hasMenu ? "true" : undefined}
      data-empty={empty}
      data-outside={outside}
      data-has-proposals={proposedCount > 0 ? "true" : undefined}
      aria-label={titleId ? undefined : (label?.name ?? title)}
      aria-labelledby={titleId}
    >
      <div className={styles.head} data-hl-day={highlightDay}>
        <h2 id={titleId}>
          {title}
          {sub ? <span className={styles.date}>{sub}</span> : null}
        </h2>
        <div className={styles.aside}>
          {dayNote?.title ? (
            <span className={styles.headline} data-day-title={date}>
              {dayNote.title}
            </span>
          ) : null}
          {weather ? (
            <span className={styles.weather} data-day-weather={date} data-print-hide>
              <SkyIcon sky={weather.sky} />
              <span className={styles.temps}>{weather.temps}</span>
              {weather.rain ? <span>{weather.rain}</span> : null}
            </span>
          ) : null}
          {outside ? <span className={styles.outside}>Outside trip dates</span> : null}
          {proposedCount > 0 ? <span className={styles.proposedPill}>+{proposedCount} proposed</span> : null}
          {hasMenu ? (
            <Menu
              className={styles.menu}
              open={menuOpen}
              onOpenChange={setMenuOpen}
              trigger={({ ref, ...props }) => (
                <button
                  ref={(el) => {
                    ref.current = el;
                    triggerRef.current = el;
                  }}
                  type="button"
                  className={styles.more}
                  data-day-menu={date}
                  data-print-hide
                  aria-label={`Actions for ${label?.name ?? title}`}
                  {...props}
                >
                  <DotsIcon />
                </button>
              )}
            >
              {editableNote ? (
                <MenuItem icon={<NoteIcon />} data-day-note-btn={date} disabled={!online} onClick={toggleNoteEditor}>
                  {hasDayNote ? "Edit day note" : "Add day note"}
                  {online ? null : <NeedsConnection />}
                </MenuItem>
              ) : null}
              {onSwap ? (
                <MenuItem
                  icon={<SwapIcon />}
                  data-swap-day={date}
                  onClick={() => {
                    setMenuOpen(false);
                    onSwap();
                  }}
                >
                  Swap with another day
                </MenuItem>
              ) : null}
              {onAskDayAi ? (
                <MenuItem
                  icon={<SparkleIcon />}
                  data-ask-day-ai={date}
                  disabled={!online}
                  onClick={() => {
                    setMenuOpen(false);
                    onAskDayAi();
                  }}
                >
                  Ask AI about this day
                </MenuItem>
              ) : null}
            </Menu>
          ) : null}
        </div>
      </div>

      {editingNote && editableNote ? (
        <form
          id={`${formId}-form`}
          className={styles.noteForm}
          data-day-note-form={date}
          data-print-hide
          onSubmit={(e) => {
            e.preventDefault();
            void saveDayNote(titleDraft.trim() || null, noteDraft.trim() || null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              closeNoteEditor(true);
            }
          }}
        >
          <div className={styles.noteFields}>
            <label className={styles.noteField}>
              <span className={styles.noteFieldLabel}>
                Day title <span className="muted">(optional)</span>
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
                Day note <span className="muted">(optional)</span>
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
          <div className="cluster-sm">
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

      {drier ? (
        <p className={styles.drier} data-drier={date} data-print-hide>
          {drier.day} looks drier for {drier.event}.{" "}
          <button type="button" className={cx("line-target", styles.swap)} onClick={drier.onSwap}>
            Swap with {drier.day}
          </button>
        </p>
      ) : null}

      <div className={styles.list}>
        {note ? <p className={styles.note}>{note}</p> : null}
        {children}
        {empty && onFillWithAi ? (
          <button
            type="button"
            className={styles.fill}
            data-fill-day-ai={date}
            data-print-hide
            disabled={!online}
            onClick={onFillWithAi}
          >
            <SparkleIcon /> Fill this day with AI{online ? "" : ` · ${NEEDS_CONNECTION}`}
          </button>
        ) : null}
        {continuingLodging.length > 0 ? (
          <div data-stay-strip={date} aria-label="Continuing lodging">
            {continuingLodging.map((stay) => (
              <button
                key={`${stay.itemId}-${stay.nightIndex}`}
                type="button"
                className={styles.stay}
                data-stay-item={stay.itemId}
                onClick={() => onOpenLodging?.(stay.itemId)}
              >
                <span className={styles.stayLead}>
                  <BedIcon />
                  <span>
                    Tonight: <strong>{stayName(stay.title)}</strong>{" "}
                    <span className={styles.night}>
                      night {stay.nightIndex} of {stay.totalNights}
                    </span>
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

        {date && onQuickAdd && onQuickAddFullDetails ? (
          <QuickAddRow
            date={date}
            placeholder={`Add to ${label?.add ?? title}`}
            onAdd={onQuickAdd}
            onFullDetails={onQuickAddFullDetails}
          />
        ) : null}
      </div>
    </section>
  );
}

/** The "Unscheduled" heading between timed and date-only events of a day (PLAN-1). */
export function SubHeading({ children }: { children: React.ReactNode }) {
  return <h3 className={styles.sub}>{children}</h3>;
}
