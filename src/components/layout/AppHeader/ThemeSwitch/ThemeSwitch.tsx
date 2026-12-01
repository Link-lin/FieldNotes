"use client";

import { useId, useRef } from "react";
import { useTheme } from "@/components/layout/ThemeProvider/ThemeProvider";
import { cx } from "@/lib/cx";
import { THEMES, type Theme } from "@/shared/theme";
import styles from "./ThemeSwitch.module.css";

const LABELS: Record<Theme, string> = {
  paper: "Paper",
  instrument: "Instrument",
  archipelago: "Archipelago",
};

type Props = {
  /** Segmented control for the header bar, or a vertical radio group for the account menu. */
  variant: "segmented" | "menu";
  className?: string;
};

/**
 * THEME-3: switches between Paper, Instrument and Archipelago. Follows the WAI-ARIA radio group
 * pattern with roving tabindex, arrow keys, visible focus, swatch + name, and shape + weight
 * selected indicators.
 */
export function ThemeSwitch({ variant, className }: Props) {
  const { theme, setTheme } = useTheme();
  const labelId = useId();
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);

  function selectAt(index: number) {
    const next = THEMES[(index + THEMES.length) % THEMES.length]!;
    setTheme(next);
    buttons.current[(index + THEMES.length) % THEMES.length]?.focus();
  }

  function onKeyDown(e: React.KeyboardEvent, index: number) {
    if (e.key === "ArrowRight" || (variant === "segmented" && e.key === "ArrowDown")) {
      e.preventDefault();
      e.stopPropagation();
      selectAt(index + 1);
    } else if (e.key === "ArrowLeft" || (variant === "segmented" && e.key === "ArrowUp")) {
      e.preventDefault();
      e.stopPropagation();
      selectAt(index - 1);
    } else if (variant === "segmented" && e.key === "Home") {
      e.preventDefault();
      selectAt(0);
    } else if (variant === "segmented" && e.key === "End") {
      e.preventDefault();
      selectAt(THEMES.length - 1);
    }
  }

  if (variant === "menu") {
    return (
      <div className={cx(styles.menuGroup, className)} role="radiogroup" aria-labelledby={labelId}>
        <span id={labelId} className={`mono ${styles.heading}`}>
          Theme
        </span>
        <div className={styles.menuList}>
          {THEMES.map((value, i) => {
            const selected = value === theme;
            return (
              <button
                key={value}
                ref={(el) => {
                  buttons.current[i] = el;
                }}
                type="button"
                role="radio"
                aria-checked={selected}
                tabIndex={-1}
                className={styles.menuOption}
                onClick={() => setTheme(value)}
                onKeyDown={(e) => onKeyDown(e, i)}
              >
                <span className={styles.radio} aria-hidden="true" />
                <span className={styles.swatch} data-swatch={value} aria-hidden="true" />
                <span>{LABELS[value]}</span>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div className={cx(styles.segmented, className)} role="radiogroup" aria-label="Theme">
      {THEMES.map((value, i) => {
        const selected = value === theme;
        return (
          <button
            key={value}
            ref={(el) => {
              buttons.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            className={styles.segment}
            onClick={() => setTheme(value)}
            onKeyDown={(e) => onKeyDown(e, i)}
          >
            <span className={styles.swatch} data-swatch={value} aria-hidden="true" />
            <span>{LABELS[value]}</span>
          </button>
        );
      })}
    </div>
  );
}
