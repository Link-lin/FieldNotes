import { useEffect, useRef } from "react";
import type { PlanItemDTO, TripDetailDTO } from "@/shared/dto";
import { Button } from "@/components/ui/Button/Button";
import { Field } from "@/components/ui/Field/Field";
import { cx } from "@/lib/cx";
import { fmtDay, plural } from "@/lib/format";
import { dayNumber, dayTag, isOutside } from "../../trip-days";
import styles from "./DayKeys.module.css";

type Props = {
  trip: TripDetailDTO["trip"];
  days: string[];
  byDate: Map<string, PlanItemDTO[]>;
  eventCount: number;
  pinCount: number;
  selected: string;
  onSelect: (day: string, focus: boolean) => void;
};

/**
 * TRIP-2 / trip-page-v1 item 4: phone day picker (<= 600 px) and desktop day keys (> 600 px)
 * with ARIA tabs, arrow-key navigation, snapping scroll strip, and per-theme art
 * (Paper text tabs, Instrument physical keys with LED, Archipelago islands on a dotted sea route).
 */
export function DayKeys({ trip, days, byDate, eventCount, pinCount, selected, onSelect }: Props) {
  const keys = ["all", ...days];
  const index = keys.indexOf(selected);
  const list = byDate.get(selected) ?? [];
  const summary =
    selected === "all"
      ? `${plural(eventCount, "event")}, ${plural(pinCount, "pin")}`
      : list.length
        ? `${plural(list.length, "event")}, ${plural(list.filter((i) => i.coordinates).length, "pin")}`
        : "Nothing planned";

  const hint =
    selected === "all" ? summary : `${dayTag(trip, selected)}${selected === trip.today ? " · Today" : ""} · ${summary}`;

  // Keep the chosen key in view in the scrolling strip, gliding there unless motion is reduced.
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    const keepInView = () => {
      const tab = el.querySelector<HTMLElement>(`[aria-selected="true"]`);
      if (!tab || !el.clientWidth) return;
      const left = tab.offsetLeft - el.offsetLeft;
      const right = left + tab.offsetWidth;
      const pad = 24;
      let to: number | null = null;
      if (left - pad < el.scrollLeft) to = Math.max(0, left - pad);
      else if (right + pad > el.scrollLeft + el.clientWidth) to = right + pad - el.clientWidth;
      if (to === null) return;
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      el.scrollTo({ left: to, behavior: reduce ? "auto" : "smooth" });
    };
    const observer = new ResizeObserver(keepInView);
    observer.observe(el);
    keepInView();
    return () => observer.disconnect();
  }, [selected]);

  function onKeyDown(e: React.KeyboardEvent) {
    const i = index;
    let n = -1;
    if (e.key === "ArrowRight") n = (i + 1) % keys.length;
    else if (e.key === "ArrowLeft") n = (i - 1 + keys.length) % keys.length;
    else if (e.key === "Home") n = 0;
    else if (e.key === "End") n = keys.length - 1;
    if (n > -1) {
      e.preventDefault();
      onSelect(keys.at(n)!, true);
    }
  }

  return (
    <div className={styles.days}>
      <Field className={styles.picker} label="Day view" htmlFor="trip-day" hint={hint} hintId="trip-day-summary">
        <div className={styles.controls}>
          <Button
            className={styles.step}
            variant="quiet"
            aria-label={keys[index - 1] === "all" ? "Show whole trip" : "Previous day"}
            disabled={index === 0}
            onClick={() => onSelect(keys[index - 1]!, false)}
          >
            <span aria-hidden="true">←</span>
          </Button>
          <select
            id="trip-day"
            value={selected}
            aria-controls="trip-panel"
            aria-describedby="trip-day-summary"
            onChange={(e) => onSelect(e.target.value, false)}
          >
            <option value="all">Whole trip</option>
            {days.map((d) => (
              <option key={d} value={d}>
                {fmtDay(d)} · {dayTag(trip, d)}
                {d === trip.today ? " · Today" : ""}
              </option>
            ))}
          </select>
          <Button
            className={styles.step}
            variant="quiet"
            aria-label="Next day"
            disabled={index === keys.length - 1}
            onClick={() => onSelect(keys[index + 1]!, false)}
          >
            <span aria-hidden="true">→</span>
          </Button>
        </div>
      </Field>

      <div className={styles.strip} role="tablist" aria-label="Whole trip or one day" onKeyDown={onKeyDown} ref={strip}>
        <DayKey
          id="all"
          selected={selected === "all"}
          all
          variant={0}
          onSelect={() => onSelect("all", false)}
          num="All"
          srPrefix=""
          date="Whole trip"
          counts={`${plural(eventCount, "event")}, ${plural(pinCount, "pin")}`}
        />
        {days.map((d, i) => {
          const dayList = byDate.get(d) ?? [];
          const pins = dayList.filter((item) => item.coordinates).length;
          const outside = isOutside(trip, d);
          const n = dayNumber(trip, d);
          return (
            <DayKey
              key={d}
              id={d}
              selected={selected === d}
              outside={outside}
              empty={dayList.length === 0}
              today={d === trip.today}
              variant={i % 3}
              onSelect={() => onSelect(d, false)}
              num={outside ? "Out" : String(n)}
              srPrefix={outside ? "Outside trip dates " : "Day "}
              date={fmtDay(d)}
              counts={dayList.length ? `${plural(dayList.length, "event")}, ${plural(pins, "pin")}` : "Nothing planned"}
            />
          );
        })}
      </div>
    </div>
  );
}

function DayKey({
  id,
  selected,
  all = false,
  outside = false,
  empty = false,
  today = false,
  variant,
  onSelect,
  num,
  srPrefix,
  date,
  counts,
}: {
  id: string;
  selected: boolean;
  all?: boolean;
  outside?: boolean;
  empty?: boolean;
  today?: boolean;
  variant: number;
  onSelect: () => void;
  num: string;
  srPrefix: string;
  date: string;
  counts: string;
}) {
  return (
    <button
      type="button"
      role="tab"
      id={`tab-${id}`}
      className={styles.key}
      aria-selected={selected}
      aria-controls="trip-panel"
      tabIndex={selected ? 0 : -1}
      data-all={all || undefined}
      data-outside={outside || undefined}
      data-empty={empty || undefined}
      data-today={today || undefined}
      data-hl-day={id === "all" ? undefined : id}
      onClick={onSelect}
    >
      <span className={styles.led} aria-hidden="true" />
      <span className={styles.island} aria-hidden="true">
        <IslandSvg all={all} empty={empty} selected={selected} variant={variant} />
      </span>
      <span className={styles.numRow}>
        <span className={styles.num}>
          {srPrefix ? <span className="visually-hidden">{srPrefix}</span> : null}
          {num}
        </span>
        {today ? <span className={cx("mono", styles.today)}>Today</span> : null}
      </span>
      <span className={styles.date}>{date}</span>
      <span className={styles.counts}>{counts}</span>
    </button>
  );
}

/** Inline Archipelago island silhouette (sand + green hill, sandbar for empty days, coral flag when chosen). */
function IslandSvg({
  all,
  empty,
  selected,
  variant,
}: {
  all: boolean;
  empty: boolean;
  selected: boolean;
  variant: number;
}) {
  const sandPath =
    variant === 1
      ? "M13 38c4-11 22-17 40-15 15 2 22 12 10 19-14 8-39 8-49 2-3-2-3-4-1-6z"
      : variant === 2
        ? "M14 37c6-13 27-17 44-13 13 3 16 14 5 20-13 7-37 7-47 0-3-2-4-4-2-7z"
        : "M12 37c5-12 25-18 43-14 14 3 18 14 5 20-14 7-39 8-48 1-3-2-2-4 0-7z";
  const greenPath =
    variant === 1
      ? "M23 34c4-6 18-9 29-7 7 1 9 7 3 10-8 4-23 4-32 0-2-1-2-2 0-3z"
      : variant === 2
        ? "M22 33c5-7 19-10 31-7 6 2 7 7 2 10-8 4-24 4-32 0-2-1-2-2-1-3z"
        : "M21 33c4-7 19-10 30-8 7 2 8 8 2 11-8 4-24 4-32 0z";

  return (
    <svg viewBox="0 0 88 52" width="80" height="48" focusable="false">
      {all ? (
        <>
          <ellipse cx="44" cy="36" rx="28" ry="11" fill="var(--surface-raised)" stroke="var(--ink)" strokeWidth="2" />
          <path d="M35 35l9-12 9 12z" fill="var(--ink)" />
        </>
      ) : empty ? (
        <ellipse cx="44" cy="38" rx="22" ry="6" fill="var(--globe-land)" stroke="var(--ink)" strokeWidth="2" />
      ) : (
        <>
          <path d={sandPath} fill="var(--globe-land)" stroke="var(--ink)" strokeWidth={selected ? "2.4" : "2"} />
          <path d={greenPath} fill="var(--positive)" />
        </>
      )}
      {selected ? (
        <g className={styles.flag}>
          <path d="M44 26V5" stroke="var(--ink)" strokeWidth="2.4" strokeLinecap="round" />
          <path
            d="M45 5h20l-5 6.5 5 6.5H45z"
            fill="var(--accent)"
            stroke="var(--ink)"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
        </g>
      ) : null}
    </svg>
  );
}
