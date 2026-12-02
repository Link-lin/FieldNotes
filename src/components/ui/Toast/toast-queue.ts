export type ToastSpec = {
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  /** Selector or element getter focused if the toast held focus (or returns focus after a quiet action). */
  afterFocus?: string | (() => HTMLElement | null);
  /**
   * A quiet status note: never steals focus and never replaces a foreground action toast (such as Undo).
   * A quiet toast with an action waits behind an active Undo toast and shows once Undo closes.
   */
  quiet?: boolean;
  /**
   * Optional DOM slot for keyboard reachability without stealing focus:
   * - `"after-theme"` portals into `#theme-toast-slot` (directly after the Settings ThemePicker, 1 Tab forward),
   *   falling back to `#header-toast-slot` when the user navigated away from `/settings`.
   * - `"after-header"` portals into `#header-toast-slot` right after AppHeader.
   */
  placement?: "after-header" | "after-theme";
};

export type ActiveToast = ToastSpec & { key: number };

export type ToastState = {
  current: ActiveToast | null;
  pendingQuiet: ActiveToast | null;
};

export const EMPTY_TOAST_STATE: ToastState = { current: null, pendingQuiet: null };

function isForegroundAction(t: ToastSpec | null): boolean {
  return Boolean(t && t.actionLabel && !t.quiet);
}

function isQuietAction(t: ToastSpec | null): boolean {
  return Boolean(t && t.actionLabel && t.quiet);
}

/**
 * Pure transition for the single-slot toast + quiet-action waiting slot:
 * - Foreground action toasts (Undo) always show immediately; if a quiet action toast was showing,
 *   it moves to `pendingQuiet` so it returns after Undo closes.
 * - Quiet action toasts (theme save failure) wait in `pendingQuiet` while a foreground action toast
 *   is visible, and never steal focus or displace Undo.
 * - Plain passing quiet notes (live updates) are dropped while a foreground action toast is visible;
 *   if a quiet action toast is showing, it moves to `pendingQuiet` so the passing note never drops
 *   the failure note or its Try again button.
 */
export function enqueueToast(state: ToastState, spec: ToastSpec, key: number): ToastState {
  const next: ActiveToast = { ...spec, key };
  if (spec.quiet) {
    if (isForegroundAction(state.current)) {
      return isQuietAction(next) ? { ...state, pendingQuiet: next } : state;
    }
    if (isQuietAction(state.current) && !isQuietAction(next)) {
      return { current: next, pendingQuiet: state.current };
    }
    return { current: next, pendingQuiet: state.pendingQuiet };
  }
  if (isQuietAction(state.current)) {
    return { current: next, pendingQuiet: state.current };
  }
  return { current: next, pendingQuiet: state.pendingQuiet };
}

/** Close the current toast and promote any waiting quiet action toast. */
export function dismissToast(state: ToastState): ToastState {
  if (!state.current) return state;
  if (state.pendingQuiet) {
    return { current: state.pendingQuiet, pendingQuiet: null };
  }
  return EMPTY_TOAST_STATE;
}
