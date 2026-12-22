"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import type { PlanItemDTO, TripDetailDTO } from "@/shared/dto";
import { isInPlan } from "@/shared/outcome";
import { MapIcon } from "@/components/ui/Icon/icons";
import { prefersReducedMotion, scrollBehavior } from "@/lib/dom";
import { fmtDay, plural } from "@/lib/format";
import { isOutside } from "../../trip-days";
import { dayShape, SHAPE_WIDTH } from "./day-shape";
import styles from "./DayStrip.module.css";

/** TRIP-2: "All", then one tab for each day with the shape of that day. The same in every theme. */
export function DayStrip({
  trip,
  days,
  byDate,
  nowMs,
  currentId,
  selected,
  onSelect,
  proposedByDate,
  totalProposedCount = 0,
  onOpenMap,
}: {
  trip: TripDetailDTO["trip"];
  days: string[];
  byDate: Map<string, PlanItemDTO[]>;
  nowMs: number | null;
  currentId?: string;
  selected: string;
  onSelect: (day: string, focus: boolean) => void;
  proposedByDate?: ReadonlyMap<string, number>;
  totalProposedCount?: number;
  /** Phones: the map is a sheet, opened from the end of the strip. */
  onOpenMap: () => void;
}) {
  const keys = ["all", ...days];
  const index = keys.indexOf(selected);
  const scroller = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLSpanElement>(null);
  const placed = useRef(false);
  // Today's label and bars are only known in the browser, and may widen the chosen tab.
  const live = nowMs !== null;

  useLayoutEffect(() => {
    const strip = scroller.current;
    if (!strip) return;
    const place = () => {
      const tab = strip.querySelector<HTMLElement>('[aria-selected="true"]');
      const el = thumb.current;
      if (!tab || !el) return;
      el.style.width = `${tab.offsetWidth}px`;
      el.style.height = `${tab.offsetHeight}px`;
      el.style.transform = `translate(${tab.offsetLeft}px, ${tab.offsetTop}px)`;
    };
    place();
    // The first placement must not slide in from the corner.
    const frame = requestAnimationFrame(() => {
      if (thumb.current) thumb.current.dataset.ready = "true";
    });
    const observer = new ResizeObserver(place);
    observer.observe(strip);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [selected, days.length, live]);

  useEffect(() => {
    const strip = scroller.current;
    const tab = strip?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!strip || !tab) return;
    const centred = tab.offsetLeft + tab.offsetWidth / 2 - strip.clientWidth / 2;
    const behavior = placed.current && !prefersReducedMotion() ? scrollBehavior() : "auto";
    placed.current = true;
    strip.scrollTo({ left: Math.max(0, centred), behavior });
  }, [selected, days.length]);

  function onKeyDown(e: React.KeyboardEvent) {
    const next =
      e.key === "ArrowRight"
        ? (index + 1) % keys.length
        : e.key === "ArrowLeft"
          ? (index - 1 + keys.length) % keys.length
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? keys.length - 1
              : -1;
    if (next < 0) return;
    e.preventDefault();
    onSelect(keys[next]!, true);
  }

  const tabProps = (id: string) => ({
    type: "button" as const,
    role: "tab",
    id: `tab-${id}`,
    className: styles.day,
    "aria-selected": selected === id,
    "aria-controls": "trip-panel",
    tabIndex: selected === id ? 0 : -1,
    onClick: () => onSelect(id, false),
  });
  const proposed = (count: number) =>
    count > 0 ? (
      <span className={styles.proposed} aria-hidden="true">
        +{count}
      </span>
    ) : null;
  const proposedName = (count: number) => (count > 0 ? `, ${count} proposed` : "");

  return (
    <div className={styles.strip} data-day-strip data-print-hide>
      <div
        className={styles.scroller}
        ref={scroller}
        role="tablist"
        aria-label="Whole trip or one day"
        onKeyDown={onKeyDown}
      >
        <span className={styles.thumb} ref={thumb} aria-hidden="true" />
        <button
          {...tabProps("all")}
          aria-label={`Whole trip, ${plural(days.length, "day")}${proposedName(totalProposedCount)}`}
          data-has-proposals={totalProposedCount > 0 ? "true" : undefined}
        >
          <span className={styles.label}>Trip</span>
          <span className={styles.number}>All</span>
          {proposed(totalProposedCount)}
        </button>
        {days.map((d) => {
          const events = (byDate.get(d) ?? []).filter(isInPlan).length;
          const count = proposedByDate?.get(d) ?? 0;
          const today = d === trip.today;
          const outside = isOutside(trip, d);
          return (
            <button
              key={d}
              {...tabProps(d)}
              aria-label={`${fmtDay(d)}${today ? ", today" : ""}${outside ? ", outside trip dates" : ""}, ${plural(events, "event")}${proposedName(count)}`}
              data-outside={outside || undefined}
              data-empty={events === 0 || undefined}
              data-today={today || undefined}
              data-has-proposals={count > 0 ? "true" : undefined}
              data-hl-day={d}
            >
              <span className={styles.label}>{today ? "Today" : fmtDay(d).slice(0, 3)}</span>
              <span className={styles.number}>{Number(d.slice(8))}</span>
              <svg className={styles.shape} viewBox={`0 0 ${SHAPE_WIDTH} 10`} aria-hidden="true">
                <path d={`M0 9.5h${SHAPE_WIDTH}`} />
                {dayShape(byDate.get(d) ?? [], nowMs, currentId).map((bar) => (
                  <rect key={bar.id} x={bar.x} y="2" width={bar.width} height="6" rx="2" data-state={bar.state} />
                ))}
              </svg>
              {proposed(count)}
            </button>
          );
        })}
      </div>
      <button type="button" className={styles.map} aria-label="Map" data-open-map onClick={onOpenMap}>
        <MapIcon />
        <span className={styles.mapLabel}>Map</span>
      </button>
    </div>
  );
}
