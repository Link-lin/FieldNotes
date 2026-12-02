"use client";

import { useId } from "react";
import { preloadThemeFonts } from "@/components/layout/ThemeProvider/theme-fonts";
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
  /** Segmented radio group for the header bar, or a menuitemradio group for the account menu. */
  variant: "segmented" | "menu";
  className?: string;
};

/**
 * THEME-3: switches between Paper, Instrument and Archipelago. Header uses the WAI-ARIA radio
 * group pattern (arrow keys choose); the account menu uses `menuitemradio` items so Up/Down
 * traverse all menu items and Enter/Space choose.
 */
export function ThemeSwitch({ variant, className }: Props) {
  const { theme, setTheme } = useTheme();
  const labelId = useId();

  if (variant === "menu") {
    return (
      <div className={cx(styles.menuGroup, className)} role="group" aria-labelledby={labelId} data-theme-switch="menu">
        <span id={labelId} className={`mono ${styles.heading}`}>
          Theme
        </span>
        <div className={styles.menuList}>
          {THEMES.map((value) => (
            <MenuRadioItem
              key={value}
              checked={value === theme}
              icon={<span className={styles.swatch} data-swatch={value} aria-hidden="true" />}
              onPointerEnter={() => preloadThemeFonts(value)}
              onFocus={() => preloadThemeFonts(value)}
              onClick={() => setTheme(value, "menu")}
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
      data-theme-switch="header"
      className={className}
      value={theme}
      onChange={(next) => setTheme(next, "header")}
      onOptionHighlight={preloadThemeFonts}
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
