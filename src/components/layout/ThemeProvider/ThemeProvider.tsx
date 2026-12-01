"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useToast } from "@/components/ui/Toast/Toast";
import { api } from "@/lib/api";
import { DEFAULT_THEME, isTheme, type Theme } from "@/shared/theme";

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
  const saveSeq = useRef(0);
  const toast = useToast();

  useEffect(() => {
    themeRef.current = theme;
  }, [theme]);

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

  const persist = useCallback(
    async function save(next: Theme) {
      const seq = ++saveSeq.current;
      const res = await api<{ theme: Theme }>("PATCH", "/api/account/theme", { theme: next });
      if (!res.ok && seq === saveSeq.current) {
        toast({
          message: SAVE_FAILED_MESSAGE,
          actionLabel: "Try again",
          onAction: () => {
            void save(next);
          },
        });
      }
    },
    [toast],
  );

  const setTheme = useCallback(
    (next: Theme) => {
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
      void persist(next);
    },
    [persist],
  );

  return <ThemeContext.Provider value={{ theme, setTheme }}>{children}</ThemeContext.Provider>;
}
