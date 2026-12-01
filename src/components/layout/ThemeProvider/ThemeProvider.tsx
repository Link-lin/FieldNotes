"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useToast } from "@/components/ui/Toast/Toast";
import { DEFAULT_THEME, isTheme, type Theme } from "@/shared/theme";
import { areThemeFontsLoaded, loadThemeFonts } from "./theme-fonts";
import { createThemeSaver, type ThemeSaver } from "./theme-save";

export type ThemeSwitchSource = "header" | "menu";

type ThemeContextValue = {
  theme: Theme;
  setTheme: (next: Theme, source?: ThemeSwitchSource) => void;
};

const ThemeContext = createContext<ThemeContextValue>({
  theme: DEFAULT_THEME,
  setTheme: () => {},
});

export const useTheme = () => useContext(ThemeContext);

type ViewTransitionLike = {
  ready?: Promise<unknown>;
  updateCallbackDone?: Promise<unknown>;
  finished?: Promise<unknown>;
};

type DocumentWithTransition = Document & {
  startViewTransition?: (update: () => void) => ViewTransitionLike;
};

const SAVE_FAILED_MESSAGE = "Theme changed for this visit, but it couldn't be saved to your account.";

function findSwitchFocus(source: ThemeSwitchSource): HTMLElement | null {
  const visible = (el: HTMLElement | null) => (el && el.offsetParent !== null ? el : null);
  if (source === "menu") {
    return (
      visible(document.querySelector<HTMLElement>('[data-theme-switch="menu"] [aria-checked="true"]')) ??
      visible(document.querySelector<HTMLElement>('button[aria-label="Account menu"]')) ??
      visible(document.querySelector<HTMLElement>('[data-theme-switch="header"] [aria-checked="true"]'))
    );
  }
  return (
    visible(document.querySelector<HTMLElement>('[data-theme-switch="header"] [aria-checked="true"]')) ??
    visible(document.querySelector<HTMLElement>('button[aria-label="Account menu"]'))
  );
}

/**
 * THEME-3: owns the active theme in the browser, preloads the target theme's faces before paint,
 * switches `<html data-theme>` inside a view transition when motion is allowed and the tab is
 * visible, and persists the choice through `PATCH /api/account/theme`.
 */
export function ThemeProvider({ initialTheme, children }: { initialTheme: Theme; children: React.ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(initialTheme);
  const wantedRef = useRef<Theme>(initialTheme);
  const sourceRef = useRef<ThemeSwitchSource>("header");
  const switchSeqRef = useRef(0);
  const toast = useToast();
  const toastRef = useRef(toast);
  const saverRef = useRef<ThemeSaver | null>(null);

  useEffect(() => {
    toastRef.current = toast;
  }, [toast]);

  useEffect(() => {
    const saver = createThemeSaver({
      onError: (_failed, retry) => {
        const source = sourceRef.current;
        toastRef.current({
          message: SAVE_FAILED_MESSAGE,
          actionLabel: "Try again",
          onAction: retry,
          quiet: true,
          afterFocus: () => findSwitchFocus(source),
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
      if (isTheme(attr) && attr !== wantedRef.current) {
        wantedRef.current = attr;
        setThemeState(attr);
      }
    };
    const mo = new MutationObserver(sync);
    mo.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    return () => mo.disconnect();
  }, []);

  const setTheme = useCallback((next: Theme, source?: ThemeSwitchSource) => {
    if (source) sourceRef.current = source;
    if (next === wantedRef.current) return;
    wantedRef.current = next;
    const seq = ++switchSeqRef.current;
    saverRef.current?.save(next);

    const apply = () => {
      if (switchSeqRef.current !== seq) return;
      document.documentElement.dataset.theme = next;
      setThemeState(next);
    };

    const commit = () => {
      if (switchSeqRef.current !== seq) return;
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const doc = document as DocumentWithTransition;
      const canTransition =
        !reduced && document.visibilityState === "visible" && typeof doc.startViewTransition === "function";
      if (canTransition) {
        try {
          const vt = doc.startViewTransition!(() => {
            flushSync(apply);
          });
          vt?.ready?.catch(() => {});
          vt?.updateCallbackDone?.catch(() => {});
          vt?.finished?.catch(() => {});
        } catch {
          apply();
        }
      } else {
        apply();
      }
    };

    if (areThemeFontsLoaded(next)) {
      commit();
    } else {
      void loadThemeFonts(next).then(commit);
    }
  }, []);

  return <ThemeContext.Provider value={{ theme, setTheme }}>{children}</ThemeContext.Provider>;
}
