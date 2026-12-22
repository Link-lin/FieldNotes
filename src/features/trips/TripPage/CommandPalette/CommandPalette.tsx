"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { PlanItemDTO, TripDayNoteDTO, TripDetailDTO, TripIdeaDTO } from "@/shared/dto";
import { cx } from "@/lib/cx";
import { prefersReducedMotion } from "@/lib/dom";
import { fmtShort, TYPE_LABEL } from "@/lib/format";
import { useOnline } from "@/lib/map-support";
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
  /** What the search box holds when the palette opens. */
  initialQuery?: string;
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

/** TRIP-15: Quick-jump command palette (`⌘K` / `Ctrl+K`). */
export function CommandPalette({
  open,
  initialQuery = "",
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
  const offline = !useOnline();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [mounted, setMounted] = useState(open);
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setMounted(true);
      setQuery(initialQuery);
      setActiveIndex(0);
    } else if (prefersReducedMotion()) {
      setMounted(false);
    }
  }
  useEffect(() => {
    if (open || !mounted) return;
    const timer = setTimeout(() => setMounted(false), prefersReducedMotion() ? 0 : 200);
    return () => clearTimeout(timer);
  }, [open, mounted]);
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [listId, titleId] = [useId(), useId()];

  const { onKeyDown: dialogKeyDown } = useDialog(boxRef, {
    active: open,
    onClose,
    initialFocus: () => inputRef.current,
  });

  const entries = useMemo<PaletteEntry[]>(() => {
    if (!mounted) return [];
    const viewEntry = (v: TripView, title: string, subtitle: string, keywords: string): PaletteEntry => ({
      id: `view-${v}`,
      group: "Views",
      title,
      subtitle,
      keywords,
      run: () => onSelectView(v),
    });
    const out: PaletteEntry[] = [
      viewEntry("itinerary", "Itinerary view", "Timeline and map", "itinerary schedule timeline map days"),
      viewEntry(
        "bookings",
        "To book checklist",
        "Pending reservations & due dates",
        "bookings to book reservations checklist due",
      ),
      viewEntry("ideas", "Ideas shortlist", `${ideas.length} unscheduled`, "ideas shortlist candidates places"),
      viewEntry("prep", "Prep & packing", "Packing checklist", "prep packing checklist luggage"),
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
      ...days.map((d): PaletteEntry => {
        const note = dayNotes[d]?.title?.trim();
        const tag = isOutside(trip, d) ? "Outside" : dayTag(trip, d);
        return {
          id: `day-${d}`,
          group: "Days",
          title: tag,
          subtitle: note ? `${fmtShort(d)} · ${note}` : fmtShort(d),
          badge: d === trip.today ? "Today" : undefined,
          keywords: `${tag} ${fmtShort(d)} ${d} ${note ?? ""} ${d === trip.today ? "today" : ""}`,
          run: () => {
            onSelectView("itinerary");
            onSelectDay(d);
          },
        };
      }),
      ...items.map((item): PaletteEntry => {
        const when = item.timelineDate
          ? `${fmtShort(item.timelineDate)} · ${eventTimeText(item, trip.timeZone)}`
          : "Undated";
        return {
          id: `item-${item.id}`,
          group: "Events",
          title: item.title,
          subtitle: `${when}${item.location ? ` · ${item.location}` : ""}`,
          badge: TYPE_LABEL[item.type],
          keywords: `${item.title} ${TYPE_LABEL[item.type]} ${item.location ?? ""} ${item.timelineDate ?? "undated"} ${item.confirmationRef ?? ""}`,
          run: () => {
            onSelectView("itinerary");
            onOpenEvent(item);
          },
        };
      }),
      ...ideas.map((idea): PaletteEntry => ({
        id: `idea-${idea.id}`,
        group: "Ideas",
        title: idea.title,
        subtitle: idea.location ?? undefined,
        badge: TYPE_LABEL[idea.type],
        keywords: `idea ${idea.title} ${TYPE_LABEL[idea.type]} ${idea.location ?? ""}`,
        run: () => onSelectView("ideas"),
      })),
    ];

    const addAction = (id: string, title: string, subtitle: string, keywords: string, run: () => void) =>
      out.push({ id, group: "Actions", title, subtitle, keywords, run });
    if (canEdit) {
      addAction(
        "action-add",
        "Add event",
        "Create a new stop or flight",
        "add new create event flight hotel activity restaurant",
        onAddEvent,
      );
      if (aiConfigured)
        addAction(
          "action-ai",
          "Toggle AI Planner",
          "Open or close the assistant dock",
          "ai planner chat assistant copilot",
          onToggleChat,
        );
    }
    if (onCopyRecommendations)
      addAction(
        "action-copy-recommendations",
        "Copy clean recommendations",
        "Places and public map links only (no dates or prices)",
        "copy recommendations share export places markdown",
        onCopyRecommendations,
      );
    if (canCreateTrips && onDuplicatePlaces && !offline)
      addAction(
        "action-duplicate-places",
        "Reuse places in new trip…",
        "Copy non-flight stops into a fresh trip",
        "duplicate reuse template copy places new trip",
        onDuplicatePlaces,
      );
    addAction("action-print", "Print / Save PDF", "Open system print sheet", "print pdf export offline", () =>
      requestAnimationFrame(() => window.print()),
    );
    return out;
  }, [
    aiConfigured,
    canCreateTrips,
    canEdit,
    dayNotes,
    days,
    ideas,
    items,
    mounted,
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
    if (!mounted) return [];
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length === 0) return entries;
    return entries.filter((entry) => {
      const hay = `${entry.title} ${entry.subtitle ?? ""} ${entry.badge ?? ""} ${entry.keywords}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }, [entries, mounted, query]);

  const safeIndex = filtered.length === 0 ? -1 : Math.min(activeIndex, filtered.length - 1);
  useEffect(() => {
    if (safeIndex >= 0) optionRefs.current[safeIndex]?.scrollIntoView({ block: "nearest" });
  }, [safeIndex]);

  if (!mounted || typeof document === "undefined") return null;

  const choose = (entry: PaletteEntry) => {
    onClose();
    entry.run();
  };

  function handleKeyDown(e: React.KeyboardEvent) {
    dialogKeyDown(e);
    if (e.defaultPrevented || filtered.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % filtered.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((prev) => (prev - 1 + filtered.length) % filtered.length);
    } else if (e.key === "Enter" && safeIndex >= 0 && filtered[safeIndex]) {
      e.preventDefault();
      choose(filtered[safeIndex]!);
    }
  }

  const indexMap = new Map(filtered.map((e, idx) => [e.id, idx]));
  const grouped = GROUP_ORDER.map((group) => ({
    group,
    items: filtered.filter((e) => e.group === group).map((entry) => ({ entry, index: indexMap.get(entry.id)! })),
  })).filter((g) => g.items.length > 0);
  const activeEntryId = safeIndex >= 0 && filtered[safeIndex] ? `${listId}-opt-${filtered[safeIndex]!.id}` : undefined;

  return createPortal(
    <div
      className={styles.backdrop}
      data-modal
      data-command-palette
      data-state={open ? "open" : "closing"}
      inert={!open || undefined}
      onClick={(e) => open && e.target === e.currentTarget && onClose()}
      onAnimationEnd={(e) => {
        if (!open && e.target === e.currentTarget) setMounted(false);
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
