"use client";

import { useRef } from "react";
import { CheckIcon } from "@/components/ui/Icon/icons";
import { preloadThemeFonts } from "@/components/layout/ThemeProvider/theme-fonts";
import { useTheme } from "@/components/layout/ThemeProvider/ThemeProvider";
import { THEMES, type Theme } from "@/shared/theme";
import styles from "./ThemePicker.module.css";

const META: Record<Theme, { label: string; description: string }> = {
  paper: {
    label: "Paper",
    description: "Warm cream paper, serif headings, and vermilion ink.",
  },
  instrument: {
    label: "Instrument",
    description: "Crisp light panels, black type, and one orange accent.",
  },
  archipelago: {
    label: "Archipelago",
    description: "Illustrated teal sea, cream cards, and bold ink outlines.",
  },
};

/**
 * THEME-3: accessible WAI-ARIA radio group for Paper, Instrument, and Archipelago on /settings.
 * Preloads theme fonts on hover/focus, applies immediately via View Transition, persists via
 * PATCH /api/account/theme, and supports arrow keys, Home/End, and roving tabindex.
 */
export function ThemePicker() {
  const { theme, setTheme } = useTheme();
  const buttonsRef = useRef<Array<HTMLButtonElement | null>>([]);

  function selectAt(index: number) {
    const nextIndex = (index + THEMES.length) % THEMES.length;
    const next = THEMES[nextIndex];
    if (!next) return;
    setTheme(next);
    buttonsRef.current[nextIndex]?.focus();
  }

  function onKeyDown(e: React.KeyboardEvent, index: number) {
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      e.preventDefault();
      selectAt(index + 1);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      e.preventDefault();
      selectAt(index - 1);
    } else if (e.key === "Home") {
      e.preventDefault();
      selectAt(0);
    } else if (e.key === "End") {
      e.preventDefault();
      selectAt(THEMES.length - 1);
    }
  }

  return (
    <div className={styles.grid} role="radiogroup" aria-label="Theme" data-theme-switch="settings">
      {THEMES.map((value, index) => {
        const selected = value === theme;
        const { label, description } = META[value];
        return (
          <button
            key={value}
            ref={(el) => {
              buttonsRef.current[index] = el;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            className={styles.option}
            onClick={() => setTheme(value)}
            onPointerEnter={() => preloadThemeFonts(value)}
            onFocus={() => preloadThemeFonts(value)}
            onKeyDown={(e) => onKeyDown(e, index)}
          >
            <span className={styles.preview} data-theme={value} aria-hidden="true">
              <span className={styles.previewCard}>
                <span className={styles.previewTitle}>Kyoto</span>
                <span className={styles.previewLine} />
                <span className={styles.previewAccent} />
              </span>
            </span>
            {selected ? (
              <span className={styles.check} aria-hidden="true">
                <CheckIcon />
              </span>
            ) : null}
            <span className={styles.copy}>
              <span className={styles.name}>{label}</span>
              <span className={styles.desc}>{description}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
