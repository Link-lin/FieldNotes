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

/**
 * Shared segmented control (Theme switch, TripViewNav, MapPanel view switch).
 * Styled purely through `--seg-*` tokens; the thumb slides via transform and width measured from the active segment.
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
  const buttonsRef = useRef<Array<HTMLButtonElement | null>>([]);
  const activeIndex = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  const activeRef = useRef(activeIndex);

  useEffect(() => {
    activeRef.current = activeIndex;
    const track = trackRef.current;
    const thumb = thumbRef.current;
    const btn = buttonsRef.current[activeIndex];
    if (!track || !thumb || !btn || btn.offsetWidth === 0) return;
    const ready = track.dataset.thumbReady === "true";
    const reduced = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    thumb.dataset.animate = ready && !reduced ? "true" : "false";
    thumb.style.width = `${btn.offsetWidth}px`;
    thumb.style.transform = `translateX(${btn.offsetLeft}px)`;
    if (!ready) track.dataset.thumbReady = "true";
  }, [activeIndex, options.length]);

  useEffect(() => {
    const track = trackRef.current;
    const thumb = thumbRef.current;
    if (!track || !thumb || typeof ResizeObserver === "undefined") return;
    let first = true;
    const ro = new ResizeObserver(() => {
      if (first) {
        first = false;
        return;
      }
      const btn = buttonsRef.current[activeRef.current];
      if (!btn || btn.offsetWidth === 0) return;
      thumb.dataset.animate = "false";
      thumb.style.width = `${btn.offsetWidth}px`;
      thumb.style.transform = `translateX(${btn.offsetLeft}px)`;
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
    </div>
  );
}
