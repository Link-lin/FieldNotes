import { api } from "@/lib/api";
import { isTheme, type Theme } from "@/shared/theme";

export type ThemeSaver = {
  /** Persist a theme choice; at most one PATCH is in flight and intermediate picks coalesce to the latest. */
  save: (next: Theme) => void;
  /** Stop any further saves or error notifications after unmount. */
  dispose: () => void;
};

export type ObservedThemeAction =
  { kind: "restore"; theme: Theme } | { kind: "adopt"; theme: Theme } | { kind: "noop" };

/**
 * Reconciles an external `<html data-theme>` mutation (such as `router.refresh()` applying a
 * server-rendered attribute) against the client's desired theme. While a local choice is locked
 * (`locked` is true: save pending, failed, or saved but not yet confirmed by a matching server
 * render), restore the desired theme instead of reverting to a stale server value.
 */
export function reconcileObservedTheme(
  observed: string | undefined,
  wanted: Theme,
  locked: boolean,
): ObservedThemeAction {
  if (locked) {
    return observed === wanted ? { kind: "noop" } : { kind: "restore", theme: wanted };
  }
  if (isTheme(observed) && observed !== wanted) {
    return { kind: "adopt", theme: observed };
  }
  return { kind: "noop" };
}

/**
 * After a server render delivers `serverTheme`, returns whether the local theme lock should stay
 * active. The lock clears only once the latest local save has succeeded (`!unsaved`) and a server
 * render has matched `wanted`, so a late `router.refresh()` rendered before the save landed cannot
 * revert `<html data-theme>`.
 */
export function shouldKeepThemeLock(serverTheme: Theme, wanted: Theme, unsaved: boolean, locked: boolean): boolean {
  if (!locked) return false;
  if (unsaved) return true;
  return serverTheme !== wanted;
}

/**
 * THEME-3: serializes `PATCH /api/account/theme` for this tab so a slower earlier request can
 * never land after a newer choice and overwrite it. Intermediate choices made while a PATCH is in
 * flight collapse to the latest choice, and only a failure of the latest choice invokes `onError`.
 */
export function createThemeSaver(options: {
  onError: (theme: Theme, retry: () => void) => void;
  onSuccess?: (theme: Theme) => void;
  send?: (theme: Theme) => Promise<boolean>;
}): ThemeSaver {
  const send =
    options.send ??
    (async (theme: Theme) => (await api<{ theme: Theme }>("PATCH", "/api/account/theme", { theme })).ok);

  let inFlight = false;
  let disposed = false;
  let queued: Theme | null = null;
  let latest: Theme | null = null;
  let gen = 0;

  async function drain() {
    if (inFlight || disposed) return;
    inFlight = true;
    try {
      while (!disposed && queued !== null) {
        const target = queued;
        const targetGen = gen;
        queued = null;
        const ok = await send(target);
        if (disposed) return;
        // If the user switched away and back to `target` while `target` was in flight and it succeeded,
        // the server already has `target`.
        if (ok && queued === target) {
          queued = null;
        }
        // A newer choice (or retry) arrived while `target` was in flight: loop and save it next,
        // ignoring any failure of this superseded request.
        if (queued !== null) continue;
        if (ok) {
          options.onSuccess?.(target);
        } else if (targetGen === gen) {
          options.onError(target, () => {
            if (!disposed && gen === targetGen && latest === target) {
              queued = target;
              void drain();
            }
          });
        }
      }
    } finally {
      inFlight = false;
    }
  }

  return {
    save(next: Theme) {
      if (disposed) return;
      latest = next;
      gen += 1;
      queued = next;
      void drain();
    },
    dispose() {
      disposed = true;
      queued = null;
    },
  };
}
