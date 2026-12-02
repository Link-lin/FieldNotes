"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useToast } from "@/components/ui/Toast/Toast";
import { DEFAULT_THEME, type Theme } from "@/shared/theme";
import { areThemeFontsLoaded, loadThemeFonts } from "./theme-fonts";
import { createThemeSaver, reconcileObservedTheme, shouldKeepThemeLock, type ThemeSaver } from "./theme-save";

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
  skipTransition?: () => void;
};

type DocumentWithTransition = Document & {
  startViewTransition?: (update: () => void) => ViewTransitionLike;
};

const SAVE_FAILED_MESSAGE = "Theme changed for this visit, but it couldn't be saved to your account.";
/** TRIP-6: Archipelago's decorative wave drift stops 10 s after the last user interaction. */
const WAVE_IDLE_MS = 10_000;
const INTERACTIVE_SELECTOR =
  'button:not(:disabled), a[href], summary, label, input:not(:disabled), select:not(:disabled), [role="radio"], [role="menuitemradio"], [role="tab"]';
const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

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
  const unsavedRef = useRef(false);
  const lockedRef = useRef(false);
  const sourceRef = useRef<ThemeSwitchSource>("header");
  const switchSeqRef = useRef(0);
  const activeTransitionRef = useRef<ViewTransitionLike | null>(null);
  const toast = useToast();
  const toastRef = useRef(toast);
  const saverRef = useRef<ThemeSaver | null>(null);

  useEffect(() => {
    toastRef.current = toast;
  }, [toast]);

  useEffect(() => {
    const saver = createThemeSaver({
      onSuccess: (saved) => {
        if (saved === wantedRef.current) unsavedRef.current = false;
      },
      onError: (_failed, retry) => {
        const source = sourceRef.current;
        toastRef.current({
          message: SAVE_FAILED_MESSAGE,
          actionLabel: "Try again",
          onAction: retry,
          quiet: true,
          placement: "after-header",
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

  // Re-assert a locally chosen theme immediately if a server refresh re-renders the root layout
  // with a stale `initialTheme` (whether the PATCH is pending, failed, or succeeded after the
  // refresh started), and release the lock only once a server render matches the saved choice.
  useIsomorphicLayoutEffect(() => {
    lockedRef.current = shouldKeepThemeLock(initialTheme, wantedRef.current, unsavedRef.current, lockedRef.current);
    const root = document.documentElement;
    if (lockedRef.current && root.dataset.theme !== wantedRef.current) {
      root.dataset.theme = wantedRef.current;
    }
  }, [initialTheme]);

  // Keep React state and canvas listeners in sync with `<html data-theme>`, while restoring a
  // locally chosen theme synchronously if `router.refresh()` writes back a stale server theme.
  useEffect(() => {
    const root = document.documentElement;
    const sync = () => {
      const action = reconcileObservedTheme(root.dataset.theme, wantedRef.current, lockedRef.current);
      if (action.kind === "restore") {
        root.dataset.theme = action.theme;
      } else if (action.kind === "adopt") {
        wantedRef.current = action.theme;
        setThemeState(action.theme);
      }
    };
    const mo = new MutationObserver(sync);
    mo.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    return () => mo.disconnect();
  }, []);

  // TRIP-6: Archipelago's GPU-composited sea wave pattern drifts while the user is active and
  // pauses 10 seconds after the last interaction (or stays off under reduced motion).
  useEffect(() => {
    const root = document.documentElement;
    if (theme !== "archipelago" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      delete root.dataset.waveDrift;
      return;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastWake = 0;
    const arm = () => {
      root.dataset.waveDrift = "running";
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        root.dataset.waveDrift = "paused";
      }, WAVE_IDLE_MS);
    };
    const onActivity = () => {
      const now = Date.now();
      if (now - lastWake < 500 && root.dataset.waveDrift === "running") return;
      lastWake = now;
      arm();
    };
    arm();
    const events: Array<keyof WindowEventMap> = ["pointerdown", "keydown", "wheel", "touchstart", "scroll"];
    for (const ev of events) window.addEventListener(ev, onActivity, { passive: true });
    return () => {
      if (timer) clearTimeout(timer);
      for (const ev of events) window.removeEventListener(ev, onActivity);
      delete root.dataset.waveDrift;
    };
  }, [theme]);

  // While a root view transition is animating, Chromium suppresses hit-testing inside the captured
  // root even when `::view-transition` has `pointer-events: none`, causing pointerdown/mousedown to
  // land on `<html>`. Skip the running transition on pointerdown, suppress the bogus `mousedown` on
  // `<html>` (so open menus do not treat an inside pick as an outside click), dispatch `mousedown`
  // to the real element underneath, and forward a completed click to the interactive control.
  useEffect(() => {
    let cancelPending: (() => void) | null = null;
    const onPointerDown = (e: PointerEvent) => {
      const vt = activeTransitionRef.current;
      if (!vt || e.button !== 0 || e.target !== document.documentElement) return;
      activeTransitionRef.current = null;
      try {
        vt.skipTransition?.();
      } catch {
        // Ignore already-finished transitions.
      }
      const downEl = document.elementFromPoint(e.clientX, e.clientY);
      if (!downEl || downEl === document.documentElement) return;
      e.preventDefault();
      // Forward pointerdown first so pointer-based drag surfaces (such as the globe canvas)
      // start dragging immediately even if the user began during the 280 ms theme crossfade.
      downEl.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          pointerId: e.pointerId,
          pointerType: e.pointerType,
          isPrimary: e.isPrimary,
          button: e.button,
          buttons: e.buttons,
          clientX: e.clientX,
          clientY: e.clientY,
        }),
      );
      downEl.dispatchEvent(
        new MouseEvent("mousedown", {
          bubbles: true,
          cancelable: true,
          view: window,
          button: e.button,
          clientX: e.clientX,
          clientY: e.clientY,
        }),
      );
      const target = downEl.closest<HTMLElement>(INTERACTIVE_SELECTOR);
      if (!target || target.closest("[inert]") || target.getAttribute("aria-disabled") === "true") return;
      cancelPending?.();
      const pointerId = e.pointerId;
      const cleanup = () => {
        window.removeEventListener("pointerup", onPointerUp, true);
        window.removeEventListener("pointercancel", cleanup, true);
        if (cancelPending === cleanup) cancelPending = null;
      };
      const onPointerUp = (up: PointerEvent) => {
        if (up.pointerId !== pointerId) return;
        cleanup();
        const upEl = document.elementFromPoint(up.clientX, up.clientY);
        if (upEl && target.contains(upEl)) {
          target.focus();
          target.click();
        }
      };
      cancelPending = cleanup;
      window.addEventListener("pointerup", onPointerUp, true);
      window.addEventListener("pointercancel", cleanup, true);
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      cancelPending?.();
    };
  }, []);

  const setTheme = useCallback((next: Theme, source?: ThemeSwitchSource) => {
    if (source) sourceRef.current = source;
    if (next === wantedRef.current) return;
    wantedRef.current = next;
    unsavedRef.current = true;
    lockedRef.current = true;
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
          activeTransitionRef.current = vt;
          vt?.ready?.catch(() => {});
          vt?.updateCallbackDone?.catch(() => {});
          vt?.finished
            ?.catch(() => {})
            .finally(() => {
              if (activeTransitionRef.current === vt) activeTransitionRef.current = null;
            });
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
