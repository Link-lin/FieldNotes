"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { prefersReducedMotion } from "@/lib/dom";
import {
  dismissToast,
  EMPTY_TOAST_STATE,
  enqueueToast,
  type ActiveToast,
  type ToastSpec,
  type ToastState,
} from "./toast-queue";
import styles from "./Toast.module.css";

export type { ToastSpec };

type Ctx = (t: ToastSpec) => void;
const ToastContext = createContext<Ctx>(() => {});
export const useToast = () => useContext(ToastContext);

function resolveFocusTarget(afterFocus: ToastSpec["afterFocus"]): HTMLElement | null {
  if (typeof afterFocus === "function") return afterFocus();
  if (typeof afterFocus === "string") return document.querySelector<HTMLElement>(afterFocus);
  return null;
}

/** Status toasts; foreground action toasts take focus, quiet toasts never steal focus or displace Undo. */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<ToastState>(EMPTY_TOAST_STATE);
  const [exitingToast, setExitingToast] = useState<ActiveToast | null>(null);
  const toast = state.current;
  const box = useRef<HTMLDivElement>(null);
  const action = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const exitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seq = useRef(0);

  const clearExit = useCallback(() => {
    if (exitTimer.current) {
      clearTimeout(exitTimer.current);
      exitTimer.current = null;
    }
    setExitingToast(null);
  }, []);

  const close = useCallback((refocus: boolean, forceReturn = false) => {
    const had = Boolean(box.current?.contains(document.activeElement));
    setState((cur) => {
      const closing = cur.current;
      if (closing && (forceReturn || (refocus && had))) {
        const next =
          resolveFocusTarget(closing.afterFocus) ||
          (closing.quiet ? null : document.querySelector<HTMLElement>("h1[tabindex]"));
        if (next) requestAnimationFrame(() => next.focus({ preventScroll: true }));
      }
      const nextState = dismissToast(cur);
      if (closing && !nextState.current && !prefersReducedMotion()) {
        setExitingToast(closing);
        if (exitTimer.current) clearTimeout(exitTimer.current);
        exitTimer.current = setTimeout(() => {
          exitTimer.current = null;
          setExitingToast(null);
        }, 180);
      }
      return nextState;
    });
  }, []);

  const arm = useCallback(
    (ms: number) => {
      const schedule = (delay: number) => {
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          // Held by the pointer, or by focus the person can see; the focus the toast took itself does not hold it.
          if (box.current && (box.current.matches(":hover") || box.current.querySelector(":focus-visible")))
            schedule(1500);
          else close(true);
        }, delay);
      };
      schedule(ms);
    },
    [close],
  );

  const show = useCallback(
    (t: ToastSpec) => {
      clearExit();
      setState((cur) => {
        seq.current += 1;
        return enqueueToast(cur, t, seq.current);
      });
    },
    [clearExit],
  );

  useEffect(() => {
    return () => {
      if (exitTimer.current) clearTimeout(exitTimer.current);
    };
  }, []);

  useEffect(() => {
    if (!toast) return;
    if (toast.actionLabel && !toast.quiet) action.current?.focus();
    arm(toast.actionLabel ? 6000 : 3600);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [toast, arm]);

  const displayed = toast ?? exitingToast;
  const isClosing = !toast && Boolean(exitingToast);
  const toastNode = displayed ? (
    <div
      className={styles.toast}
      data-toast
      data-state={isClosing ? "closing" : "open"}
      inert={isClosing || undefined}
      ref={isClosing ? undefined : box}
      key={displayed.key}
      onAnimationEnd={(e) => {
        if (isClosing && e.target === e.currentTarget) clearExit();
      }}
      onKeyDown={(e) => {
        if (!isClosing && e.key === "Escape") {
          e.stopPropagation();
          close(true);
        }
      }}
    >
      <span>{displayed.message}</span>
      {displayed.actionLabel ? (
        <button
          type="button"
          ref={isClosing ? undefined : action}
          disabled={isClosing}
          onClick={() => {
            if (isClosing) return;
            const fn = displayed.onAction;
            const returnToSwitch = Boolean(displayed.quiet && displayed.afterFocus);
            close(returnToSwitch, returnToSwitch);
            fn?.();
          }}
        >
          {displayed.actionLabel}
        </button>
      ) : null}
    </div>
  ) : null;

  const portalSlot =
    typeof document !== "undefined"
      ? displayed?.placement === "after-theme"
        ? (document.getElementById("theme-toast-slot") ?? document.getElementById("header-toast-slot"))
        : displayed?.placement === "after-header"
          ? document.getElementById("header-toast-slot")
          : null
      : null;

  return (
    <ToastContext.Provider value={show}>
      {children}
      <div aria-live="polite" role="status" className="visually-hidden">
        {toast?.message}
      </div>
      {toastNode ? (portalSlot ? createPortal(toastNode, portalSlot) : toastNode) : null}
    </ToastContext.Provider>
  );
}
