"use client";

import { useId, useRef } from "react";
import { useTheme } from "@/components/layout/ThemeProvider/ThemeProvider";
import { MenuRadioItem } from "@/components/ui/Menu/Menu";
import { SegmentedControl } from "@/components/ui/SegmentedControl/SegmentedControl";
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
    const nextIndex = (index + THEMES.length) % THEMES.length;
    const next = THEMES[nextIndex]!;
    setTheme(next);
    buttons.current[nextIndex]?.focus();
  }

  function onMenuKeyDown(e: React.KeyboardEvent, index: number) {
    if (e.key === "ArrowRight") {
      e.preventDefault();
      e.stopPropagation();
      selectAt(index + 1);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      e.stopPropagation();
      selectAt(index - 1);
    }
  }

  if (variant === "menu") {
    return (
      <div className={cx(styles.menuGroup, className)} role="radiogroup" aria-labelledby={labelId}>
        <span id={labelId} className={`mono ${styles.heading}`}>
          Theme
        </span>
        <div className={styles.menuList}>
          {THEMES.map((value, i) => (
            <MenuRadioItem
              key={value}
              ref={(el) => {
                buttons.current[i] = el;
              }}
              checked={value === theme}
              icon={<span className={styles.swatch} data-swatch={value} aria-hidden="true" />}
              onClick={() => setTheme(value)}
              onKeyDown={(e) => onMenuKeyDown(e, i)}
            >
              <span>{LABELS[value]}</span>
            </MenuRadioItem>
          ))}
        </div>
      </div>
    );
  }

  return (
    <SegmentedControl<Theme>
      mode="radio"
      aria-label="Theme"
      className={className}
      value={theme}
      onChange={setTheme}
      options={THEMES.map((value) => ({
        value,
        label: (
          <>
            <span className={styles.swatch} data-swatch={value} aria-hidden="true" />
            <span>{LABELS[value]}</span>
          </>
        ),
      }))}
    />
  );
}
