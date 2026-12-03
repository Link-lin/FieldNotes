"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";

/**
 * PLAN-8: which schedule checks a person dismissed on this device, per trip. Only warning ids are stored (a kind,
 * a date and item ids), never trip content. A check whose situation changes gets a new id, so it shows again.
 */
const KEY_PREFIX = "fieldnotes:dismissed-checks:";
const MAX_IDS = 200;
const EMPTY = "[]";

const listeners = new Set<() => void>();
/** Used when storage is blocked, so a dismissal still lasts for this visit. */
const memory = new Map<string, string>();

function readRaw(tripId: string): string {
  try {
    return window.localStorage.getItem(KEY_PREFIX + tripId) ?? memory.get(tripId) ?? EMPTY;
  } catch {
    return memory.get(tripId) ?? EMPTY;
  }
}

function writeIds(tripId: string, ids: string[]): void {
  const raw = ids.length ? JSON.stringify(ids.slice(-MAX_IDS)) : EMPTY;
  memory.set(tripId, raw);
  try {
    if (raw === EMPTY) window.localStorage.removeItem(KEY_PREFIX + tripId);
    else window.localStorage.setItem(KEY_PREFIX + tripId, raw);
  } catch {
    // Full or blocked storage: the in-memory copy above still applies.
  }
  listeners.forEach((cb) => cb());
}

function parse(raw: string): string[] {
  try {
    const ids = JSON.parse(raw) as unknown;
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function subscribe(callback: () => void) {
  listeners.add(callback);
  window.addEventListener("storage", callback);
  return () => {
    listeners.delete(callback);
    window.removeEventListener("storage", callback);
  };
}

export function useDismissedChecks(tripId: string) {
  // The server and the hydrating render see nothing dismissed, so their markup matches.
  const raw = useSyncExternalStore(
    subscribe,
    () => readRaw(tripId),
    () => EMPTY,
  );
  const dismissed = useMemo<ReadonlySet<string>>(() => new Set(parse(raw)), [raw]);

  const dismiss = useCallback(
    (id: string) => writeIds(tripId, [...parse(readRaw(tripId)).filter((x) => x !== id), id]),
    [tripId],
  );
  const restoreAll = useCallback(() => writeIds(tripId, []), [tripId]);

  return { dismissed, dismiss, restoreAll };
}
