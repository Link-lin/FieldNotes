"use client";

import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { PlanItemDTO, TripDayNoteDTO, TripDetailDTO, TripIdeaDTO } from "@/shared/dto";
import { cx } from "@/lib/cx";
import { fmtShort, TYPE_LABEL } from "@/lib/format";
import { useDialog } from "@/lib/use-dialog";
import { dayTag, eventTimeText, isOutside } from "../../trip-days";
import type { TripView } from "../TripViewNav/TripViewNav";
import styles from "./CommandPalette.module.css";

type PaletteGroup = "Views" | "Days" | "Events" | "Ideas" | "Actions";

type PaletteEntry = {
  id: string;
  group: PaletteGroup;
  title: string;
  subtitle?: string;
  badge?: string;
  keywords: string;
  run: () => void;
};

type Props = {
  open: boolean;
  trip: TripDetailDTO["trip"];
  days: string[];
  dayNotes: Record<string, TripDayNoteDTO | undefined>;
  items: PlanItemDTO[];
  ideas: TripIdeaDTO[];
  canEdit: boolean;
  canCreateTrips?: boolean;
  aiConfigured: boolean;
  onClose: () => void;
  onSelectView: (view: TripView) => void;
  onSelectDay: (day: string) => void;
  onOpenEvent: (item: PlanItemDTO) => void;
  onAddEvent: () => void;
  onToggleChat: () => void;
  onCopyRecommendations?: () => void;
  onDuplicatePlaces?: () => void;
};

const GROUP_ORDER: PaletteGroup[] = ["Views", "Days", "Events", "Ideas", "Actions"];

function subscribeOnline(cb: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("online", cb);
  window.addEventListener("offline", cb);
  return () => {
    window.removeEventListener("online", cb);
    window.removeEventListener("offline", cb);
  };
}

const isOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;

/**
 * TRIP-15: Quick-jump command palette (`⌘K` / `Ctrl+K`) covering trip views, day tabs (with day-note
 * headlines), itinerary events, shortlisted ideas, and role-gated quick actions.
 */
export function CommandPalette({
  open,
  trip,
  days,
  dayNotes,
  items,
  ideas,
  canEdit,
  canCreateTrips = false,
  aiConfigured,
  onClose,
  onSelectView,
  onSelectDay,
  onOpenEvent,
  onAddEvent,
  onToggleChat,
  onCopyRecommendations,
  onDuplicatePlaces,
}: Props) {
  const offline = useSyncExternalStore(subscribeOnline, isOffline, () => false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setQuery("");
      setActiveIndex(0);
    }
  }
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const listId = useId();
  const titleId = useId();

  const { onKeyDown: dialogKeyDown } = useDialog(boxRef, {
    active: open,
    onClose,
    initialFocus: () => inputRef.current,
  });

  const entries = useMemo<PaletteEntry[]>(() => {
    const out: PaletteEntry[] = [
      {
        id: "view-itinerary",
        group: "Views",
        title: "Itinerary view",
        subtitle: "Timeline and map",
        keywords: "itinerary schedule timeline map days",
        run: () => onSelectView("itinerary"),
      },
      {
        id: "view-bookings",
        group: "Views",
        title: "To book checklist",
        subtitle: "Pending reservations & due dates",
        keywords: "bookings to book reservations checklist due",
        run: () => onSelectView("bookings"),
      },
      {
        id: "view-ideas",
        group: "Views",
        title: "Ideas shortlist",
        subtitle: `${ideas.length} unscheduled`,
        keywords: "ideas shortlist candidates places",
        run: () => onSelectView("ideas"),
      },
      {
        id: "view-prep",
        group: "Views",
        title: "Prep & packing",
        subtitle: "Packing checklist",
        keywords: "prep packing checklist luggage",
        run: () => onSelectView("prep"),
      },
      {
        id: "day-all",
        group: "Days",
        title: "Whole trip",
        subtitle: `${days.length} days`,
        keywords: "all days whole trip overview",
        run: () => {
          onSelectView("itinerary");
          onSelectDay("all");
        },
      },
    ];

    for (const d of days) {
      const note = dayNotes[d]?.title?.trim();
      const tag = isOutside(trip, d) ? "Outside" : dayTag(trip, d);
      const subtitle = note ? `${fmtShort(d)} · ${note}` : fmtShort(d);
      out.push({
        id: `day-${d}`,
        group: "Days",
        title: tag,
        subtitle,
        badge: d === trip.today ? "Today" : undefined,
        keywords: `${tag} ${fmtShort(d)} ${d} ${note ?? ""} ${d === trip.today ? "today" : ""}`,
        run: () => {
          onSelectView("itinerary");
          onSelectDay(d);
        },
      });
    }

    for (const item of items) {
      const when = item.timelineDate
        ? `${fmtShort(item.timelineDate)} · ${eventTimeText(item, trip.timeZone)}`
        : "Undated";
      const where = item.location ? ` · ${item.location}` : "";
      out.push({
        id: `item-${item.id}`,
        group: "Events",
        title: item.title,
        subtitle: `${when}${where}`,
        badge: TYPE_LABEL[item.type],
        keywords: `${item.title} ${TYPE_LABEL[item.type]} ${item.location ?? ""} ${item.timelineDate ?? "undated"} ${item.confirmationRef ?? ""}`,
        run: () => {
          onSelectView("itinerary");
          onOpenEvent(item);
        },
      });
    }

    for (const idea of ideas) {
      out.push({
        id: `idea-${idea.id}`,
        group: "Ideas",
        title: idea.title,
        subtitle: idea.location ?? undefined,
        badge: TYPE_LABEL[idea.type],
        keywords: `idea ${idea.title} ${TYPE_LABEL[idea.type]} ${idea.location ?? ""}`,
        run: () => onSelectView("ideas"),
      });
    }

    if (canEdit) {
      out.push({
        id: "action-add",
        group: "Actions",
        title: "Add event",
        subtitle: "Create a new stop or flight",
        keywords: "add new create event flight hotel activity restaurant",
        run: () => onAddEvent(),
      });
      if (aiConfigured) {
        out.push({
          id: "action-ai",
          group: "Actions",
          title: "Toggle AI Planner",
          subtitle: "Open or close the assistant dock",
          keywords: "ai planner chat assistant copilot",
          run: () => onToggleChat(),
        });
      }
    }

    if (onCopyRecommendations) {
      out.push({
        id: "action-copy-recommendations",
        group: "Actions",
        title: "Copy clean recommendations",
        subtitle: "Places and public map links only (no dates or prices)",
        keywords: "copy recommendations share export places markdown",
        run: () => onCopyRecommendations(),
      });
    }

    if (canCreateTrips && onDuplicatePlaces && !offline) {
      out.push({
        id: "action-duplicate-places",
        group: "Actions",
        title: "Reuse places in new trip…",
        subtitle: "Copy non-flight stops into a fresh trip",
        keywords: "duplicate reuse template copy places new trip",
        run: () => onDuplicatePlaces(),
      });
    }

    out.push({
      id: "action-print",
      group: "Actions",
      title: "Print / Save PDF",
      subtitle: "Open system print sheet",
      keywords: "print pdf export offline",
      run: () => requestAnimationFrame(() => window.print()),
    });

    return out;
  }, [
    aiConfigured,
    canCreateTrips,
    canEdit,
    dayNotes,
    days,
    ideas,
    items,
    offline,
    onAddEvent,
    onCopyRecommendations,
    onDuplicatePlaces,
    onOpenEvent,
    onSelectDay,
    onSelectView,
    onToggleChat,
    trip,
  ]);

  const filtered = useMemo(() => {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length === 0) return entries;
    return entries.filter((entry) => {
      const hay = `${entry.title} ${entry.subtitle ?? ""} ${entry.badge ?? ""} ${entry.keywords}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }, [entries, query]);

  const safeIndex = filtered.length === 0 ? -1 : Math.min(activeIndex, filtered.length - 1);

  useEffect(() => {
    if (safeIndex < 0) return;
    optionRefs.current[safeIndex]?.scrollIntoView({ block: "nearest" });
  }, [safeIndex]);

  if (!open || typeof document === "undefined") return null;

  function choose(entry: PaletteEntry) {
    onClose();
    entry.run();
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    dialogKeyDown(e);
    if (e.defaultPrevented) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (filtered.length > 0) setActiveIndex((prev) => (prev + 1) % filtered.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (filtered.length > 0) setActiveIndex((prev) => (prev - 1 + filtered.length) % filtered.length);
    } else if (e.key === "Enter" && safeIndex >= 0) {
      const chosen = filtered[safeIndex];
      if (chosen) {
        e.preventDefault();
        choose(chosen);
      }
    }
  }

  const grouped: Array<{ group: PaletteGroup; items: Array<{ entry: PaletteEntry; index: number }> }> = [];
  const indexMap = new Map<string, number>();
  filtered.forEach((entry, index) => indexMap.set(entry.id, index));
  for (const group of GROUP_ORDER) {
    const list = filtered.filter((e) => e.group === group).map((entry) => ({ entry, index: indexMap.get(entry.id)! }));
    if (list.length > 0) grouped.push({ group, items: list });
  }

  const activeEntryId = safeIndex >= 0 && filtered[safeIndex] ? `${listId}-opt-${filtered[safeIndex]!.id}` : undefined;

  return createPortal(
    <div
      className={styles.backdrop}
      data-modal
      data-command-palette
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={boxRef}
        className={styles.palette}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={handleKeyDown}
      >
        <h2 id={titleId} className="visually-hidden">
          Quick jump command palette
        </h2>
        <div className={styles.searchWrap}>
          <input
            ref={inputRef}
            type="search"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={activeEntryId}
            aria-label="Jump to view, day, event, or action"
            className={styles.search}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            placeholder="Jump to day, event, view, or action…"
            data-palette-search
          />
          <kbd className={cx("mono", styles.escHint)}>Esc</kbd>
        </div>

        <div id={listId} role="listbox" aria-label="Quick jump results" className={styles.list}>
          {grouped.length === 0 ? (
            <p className={cx("note", styles.empty)}>No matches for &ldquo;{query.trim()}&rdquo;.</p>
          ) : (
            grouped.map((section) => (
              <div key={section.group} className={styles.group}>
                <div className={cx("mono", styles.groupLabel)} aria-hidden="true">
                  {section.group}
                </div>
                {section.items.map(({ entry, index }) => {
                  const selected = index === safeIndex;
                  return (
                    <button
                      key={entry.id}
                      id={`${listId}-opt-${entry.id}`}
                      ref={(el) => {
                        optionRefs.current[index] = el;
                      }}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      data-active={selected || undefined}
                      className={styles.option}
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => choose(entry)}
                    >
                      <span className={styles.optionMain}>
                        <span className={styles.optionTitle}>{entry.title}</span>
                        {entry.subtitle ? <span className={styles.optionSub}>{entry.subtitle}</span> : null}
                      </span>
                      {entry.badge ? <span className={cx("mono", styles.optionBadge)}>{entry.badge}</span> : null}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <div className={cx("mono", styles.footer)} aria-hidden="true">
          <span>↑↓ Navigate</span>
          <span>↵ Open</span>
          <span>J / K Step events</span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
