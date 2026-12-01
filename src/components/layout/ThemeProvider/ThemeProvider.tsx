"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useToast } from "@/components/ui/Toast/Toast";
import { DEFAULT_THEME, isTheme, type Theme } from "@/shared/theme";
import { createThemeSaver, type ThemeSaver } from "./theme-save";

type ThemeContextValue = {
  theme: Theme;
  setTheme: (next: Theme) => void;
};

const ThemeContext = createContext<ThemeContextValue>({
  theme: DEFAULT_THEME,
  setTheme: () => {},
});

export const useTheme = () => useContext(ThemeContext);

type DocumentWithTransition = Document & {
  startViewTransition?: (update: () => void) => unknown;
};

const SAVE_FAILED_MESSAGE = "Theme changed for this visit, but it couldn't be saved to your account.";

/**
 * THEME-3: owns the active theme in the browser, switches `<html data-theme>` inside a view
 * transition when motion is allowed, and persists the choice through `PATCH /api/account/theme`.
 */
export function ThemeProvider({ initialTheme, children }: { initialTheme: Theme; children: React.ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(initialTheme);
  const themeRef = useRef<Theme>(initialTheme);
  const toast = useToast();
  const toastRef = useRef(toast);
  const saverRef = useRef<ThemeSaver | null>(null);

  useEffect(() => {
    themeRef.current = theme;
  }, [theme]);

  useEffect(() => {
    toastRef.current = toast;
  }, [toast]);

  useEffect(() => {
    const saver = createThemeSaver({
      onError: (_failed, retry) => {
        toastRef.current({
          message: SAVE_FAILED_MESSAGE,
          actionLabel: "Try again",
          onAction: retry,
        });
      },
    });
    saverRef.current = saver;
    return () => {
      saver.dispose();
      saverRef.current = null;
    };
  }, []);

  // Keep React state and canvas listeners in sync if `data-theme` is changed directly on <html>.
  useEffect(() => {
    const root = document.documentElement;
    const sync = () => {
      const attr = root.dataset.theme;
      if (isTheme(attr) && attr !== themeRef.current) {
        themeRef.current = attr;
        setThemeState(attr);
      }
    };
    const mo = new MutationObserver(sync);
    mo.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    return () => mo.disconnect();
  }, []);

  const setTheme = useCallback((next: Theme) => {
    if (next === themeRef.current) return;
    const apply = () => {
      themeRef.current = next;
      document.documentElement.dataset.theme = next;
      setThemeState(next);
    };
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const doc = document as DocumentWithTransition;
    if (!reduced && typeof doc.startViewTransition === "function") {
      doc.startViewTransition(() => {
        flushSync(apply);
      });
    } else {
      apply();
    }
    saverRef.current?.save(next);
  }, []);

  return <ThemeContext.Provider value={{ theme, setTheme }}>{children}</ThemeContext.Provider>;
}
