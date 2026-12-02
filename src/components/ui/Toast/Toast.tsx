"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { dismissToast, EMPTY_TOAST_STATE, enqueueToast, type ToastSpec, type ToastState } from "./toast-queue";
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
  const toast = state.current;
  const box = useRef<HTMLDivElement>(null);
  const action = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seq = useRef(0);

  const close = useCallback((refocus: boolean, forceReturn = false) => {
    const had = Boolean(box.current?.contains(document.activeElement));
    setState((cur) => {
      const closing = cur.current;
      if (closing && (forceReturn || (refocus && had))) {
        const next =
          resolveFocusTarget(closing.afterFocus) ||
          (closing.quiet ? null : document.querySelector<HTMLElement>("h1[tabindex]"));
        if (next) requestAnimationFrame(() => next.focus());
      }
      return dismissToast(cur);
    });
  }, []);

  const arm = useCallback(
    (ms: number) => {
      const schedule = (delay: number) => {
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          if (box.current && (box.current.matches(":hover") || box.current.contains(document.activeElement)))
            schedule(1500);
          else close(true);
        }, delay);
      };
      schedule(ms);
    },
    [close],
  );

  const show = useCallback(
    (t: ToastSpec) =>
      setState((cur) => {
        seq.current += 1;
        return enqueueToast(cur, t, seq.current);
      }),
    [],
  );

  useEffect(() => {
    if (!toast) return;
    if (toast.actionLabel && !toast.quiet) action.current?.focus();
    arm(toast.actionLabel ? 12000 : 3600);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [toast, arm]);

  const toastNode = toast ? (
    <div
      className={styles.toast}
      data-toast
      ref={box}
      key={toast.key}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          close(true);
        }
      }}
    >
      <span>{toast.message}</span>
      {toast.actionLabel ? (
        <button
          type="button"
          ref={action}
          onClick={() => {
            const fn = toast.onAction;
            const returnToSwitch = Boolean(toast.quiet && toast.afterFocus);
            close(returnToSwitch, returnToSwitch);
            fn?.();
          }}
        >
          {toast.actionLabel}
        </button>
      ) : null}
    </div>
  ) : null;

  const portalSlot =
    typeof document !== "undefined"
      ? toast?.placement === "after-theme"
        ? (document.getElementById("theme-toast-slot") ?? document.getElementById("header-toast-slot"))
        : toast?.placement === "after-header"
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
