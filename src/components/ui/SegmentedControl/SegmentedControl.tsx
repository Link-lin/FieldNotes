"use client";

import { useEffect, useRef } from "react";
import { cx } from "@/lib/cx";
import styles from "./SegmentedControl.module.css";

export type SegmentedOption<T extends string> = {
  value: T;
  label: React.ReactNode;
};

type Props<T extends string> = {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  /** Called when the pointer enters or focus lands on an option (for example to preload theme fonts). */
  onOptionHighlight?: (value: T) => void;
  /** "radio" renders a WAI-ARIA radiogroup with arrow keys and roving tabindex; "group" renders pressed buttons. */
  mode?: "radio" | "group";
  /** Compact height for toolbars and headers ("sm"), or full control height for primary section switches ("md"). */
  size?: "sm" | "md";
  /** Stretch options evenly across the full width, always or on narrow screens. */
  stretch?: "never" | "mobile" | "always";
  "aria-label"?: string;
  "aria-labelledby"?: string;
  className?: string;
} & Omit<React.HTMLAttributes<HTMLDivElement>, "onChange" | "children">;

type SegmentRect = { x: number; y: number; w: number; h: number; tw: number; th: number };

function clipFor(r: SegmentRect): string {
  const right = Math.max(0, r.tw - (r.x + r.w));
  const bottom = Math.max(0, r.th - (r.y + r.h));
  return `inset(${r.y}px ${right}px ${bottom}px ${r.x}px round var(--seg-thumb-radius))`;
}

/**
 * Shared segmented control (Theme switch, TripViewNav, MapPanel view switch).
 * Styled purely through `--seg-*` tokens; the thumb slides via transform while a synchronized
 * clip-path overlay paints the active label colours in lockstep so there is zero mid-slide
 * contrast dip even on high-contrast dark thumbs (Archipelago).
 */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  onOptionHighlight,
  mode = "group",
  size = "sm",
  stretch = "never",
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  className,
  ...rest
}: Props<T>) {
  const trackRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLSpanElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const buttonsRef = useRef<Array<HTMLButtonElement | null>>([]);
  const activeIndex = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  const activeRef = useRef(activeIndex);
  const prevRectRef = useRef<SegmentRect | null>(null);

  useEffect(() => {
    activeRef.current = activeIndex;
    const track = trackRef.current;
    const thumb = thumbRef.current;
    const overlay = overlayRef.current;
    const btn = buttonsRef.current[activeIndex];
    if (!track || !thumb || !overlay || !btn || btn.offsetWidth === 0) return;
    const next: SegmentRect = {
      x: btn.offsetLeft,
      y: btn.offsetTop,
      w: btn.offsetWidth,
      h: btn.offsetHeight,
      tw: track.clientWidth,
      th: track.clientHeight,
    };
    const prev = prevRectRef.current;
    prevRectRef.current = next;

    const ready = track.dataset.thumbReady === "true";
    const reduced = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const segDuration =
      typeof window !== "undefined" ? parseFloat(getComputedStyle(track).getPropertyValue("--seg-duration")) : 0;
    const shouldAnimate =
      ready && !reduced && prev !== null && prev.w > 0 && segDuration > 0 && (prev.x !== next.x || prev.w !== next.w);

    if (shouldAnimate) {
      // FLIP: invert thumb with translateX + scaleX and overlay with previous clip-path, then animate together.
      thumb.dataset.animate = "false";
      overlay.dataset.animate = "false";
      thumb.style.width = `${next.w}px`;
      thumb.style.transform = `translateX(${prev.x}px) scaleX(${prev.w / next.w})`;
      overlay.style.clipPath = clipFor({ ...prev, tw: next.tw, th: next.th });
      void thumb.offsetWidth;
      thumb.dataset.animate = "true";
      overlay.dataset.animate = "true";
      thumb.style.transform = `translateX(${next.x}px) scaleX(1)`;
      overlay.style.clipPath = clipFor(next);
    } else {
      thumb.dataset.animate = "false";
      overlay.dataset.animate = "false";
      thumb.style.width = `${next.w}px`;
      thumb.style.transform = `translateX(${next.x}px) scaleX(1)`;
      overlay.style.clipPath = clipFor(next);
    }
    if (!ready) track.dataset.thumbReady = "true";
  }, [activeIndex, options.length]);

  useEffect(() => {
    const track = trackRef.current;
    const thumb = thumbRef.current;
    const overlay = overlayRef.current;
    if (!track || !thumb || !overlay || typeof ResizeObserver === "undefined") return;
    let first = true;
    const ro = new ResizeObserver(() => {
      if (first) {
        first = false;
        return;
      }
      const btn = buttonsRef.current[activeRef.current];
      if (!btn || btn.offsetWidth === 0) return;
      const next: SegmentRect = {
        x: btn.offsetLeft,
        y: btn.offsetTop,
        w: btn.offsetWidth,
        h: btn.offsetHeight,
        tw: track.clientWidth,
        th: track.clientHeight,
      };
      const prev = prevRectRef.current;
      if (prev && prev.x === next.x && prev.w === next.w && prev.tw === next.tw && prev.th === next.th) return;
      prevRectRef.current = next;
      thumb.dataset.animate = "false";
      overlay.dataset.animate = "false";
      thumb.style.width = `${next.w}px`;
      thumb.style.transform = `translateX(${next.x}px) scaleX(1)`;
      overlay.style.clipPath = clipFor(next);
      track.dataset.thumbReady = "true";
    });
    ro.observe(track);
    for (const btn of buttonsRef.current) {
      if (btn) ro.observe(btn);
    }
    return () => ro.disconnect();
  }, [options.length]);

  function selectAt(index: number) {
    const nextIndex = (index + options.length) % options.length;
    const next = options[nextIndex];
    if (!next) return;
    onChange(next.value);
    buttonsRef.current[nextIndex]?.focus();
  }

  function onKeyDown(e: React.KeyboardEvent, index: number) {
    if (mode !== "radio") return;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      selectAt(index + 1);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      selectAt(index - 1);
    } else if (e.key === "Home") {
      e.preventDefault();
      selectAt(0);
    } else if (e.key === "End") {
      e.preventDefault();
      selectAt(options.length - 1);
    }
  }

  return (
    <div
      ref={trackRef}
      className={cx(
        styles.track,
        size === "md" && styles.md,
        stretch === "mobile" && styles.stretchMobile,
        stretch === "always" && styles.stretchAlways,
        className,
      )}
      role={mode === "radio" ? "radiogroup" : "group"}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      {...rest}
    >
      <span ref={thumbRef} className={styles.thumb} aria-hidden="true" />
      {options.map((opt, i) => {
        const selected = opt.value === value;
        return (
          <button
            key={opt.value}
            ref={(el) => {
              buttonsRef.current[i] = el;
            }}
            type="button"
            role={mode === "radio" ? "radio" : undefined}
            aria-checked={mode === "radio" ? selected : undefined}
            aria-pressed={mode === "group" ? selected : undefined}
            tabIndex={mode === "radio" ? (selected ? 0 : -1) : undefined}
            data-selected={selected ? "true" : "false"}
            className={styles.item}
            onClick={() => onChange(opt.value)}
            onPointerEnter={onOptionHighlight ? () => onOptionHighlight(opt.value) : undefined}
            onFocus={onOptionHighlight ? () => onOptionHighlight(opt.value) : undefined}
            onKeyDown={(e) => onKeyDown(e, i)}
          >
            {opt.label}
          </button>
        );
      })}
      <div ref={overlayRef} className={styles.overlay} data-seg-overlay="true" aria-hidden="true">
        {options.map((opt) => {
          const selected = opt.value === value;
          return (
            <span
              key={opt.value}
              data-selected={selected ? "true" : "false"}
              className={cx(styles.item, styles.overlayItem)}
            >
              {opt.label}
            </span>
          );
        })}
      </div>
    </div>
  );
}
