import { useSyncExternalStore } from "react";
import { usableForecast, type TripForecast } from "@/shared/weather";

/**
 * TRIP-20: each trip's forecast, kept on the device so that it is there at once and without internet. It is read while
 * rendering, so it lives in localStorage; where that is refused or full, it is still shown from memory.
 */
const PREFIX = "fn-weather:";
const memory = new Map<string, TripForecast | null>();
/** The latest request for each trip: only its answer is kept. */
const latest = new Map<string, symbol>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

function parsed(raw: string | null): TripForecast | null {
  try {
    const value = JSON.parse(raw ?? "null") as TripForecast | null;
    return typeof value?.readAt === "number" && Array.isArray(value.places) ? value : null;
  } catch {
    return null;
  }
}

const keptKeys = () =>
  Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).filter((key) => key.startsWith(PREFIX));

/** Drops the copies too old to be shown, so that trips that are over don't pile up. */
function prune() {
  for (const key of keptKeys())
    if (!usableForecast(parsed(localStorage.getItem(key)), Date.now())) localStorage.removeItem(key);
}

export function keptForecast(tripId: string): TripForecast | null {
  let kept = memory.get(tripId);
  if (kept === undefined) {
    try {
      prune();
      kept = parsed(localStorage.getItem(PREFIX + tripId));
    } catch {
      kept = null;
    }
    memory.set(tripId, kept);
  }
  return kept;
}

function keep(tripId: string, forecast: TripForecast | null) {
  memory.set(tripId, forecast);
  try {
    // The old copy goes first: a write that fails must not leave it standing for the new one.
    localStorage.removeItem(PREFIX + tripId);
    prune();
    if (forecast) localStorage.setItem(PREFIX + tripId, JSON.stringify(forecast));
  } catch {
    // Refused or full: memory has it.
  }
  changed();
}

/** For an answer on its way: what keeps it, unless a later request or a removal has overtaken it by then. */
export function awaitForecast(tripId: string): (forecast: TripForecast | null) => void {
  const request = Symbol();
  latest.set(tripId, request);
  return (forecast) => {
    if (latest.get(tripId) === request) keep(tripId, forecast);
  };
}

export function forgetForecast(tripId: string) {
  latest.delete(tripId);
  keep(tripId, null);
}

/** Every trip's, for sign-out and another person signing in. */
export function forgetForecasts() {
  latest.clear();
  memory.clear();
  try {
    for (const key of keptKeys()) localStorage.removeItem(key);
  } catch {
    // Storage that refuses kept nothing.
  }
  changed();
}

function subscribe(listener: () => void) {
  // Another tab wrote or removed one.
  const elsewhere = ({ key }: StorageEvent) => {
    if (key === null) memory.clear();
    else if (key.startsWith(PREFIX)) memory.delete(key.slice(PREFIX.length));
    else return;
    listener();
  };
  listeners.add(listener);
  window.addEventListener("storage", elsewhere);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", elsewhere);
  };
}

/** The kept forecast, from the first render that isn't the server's. */
export const useKeptForecast = (tripId: string) =>
  useSyncExternalStore(
    subscribe,
    () => keptForecast(tripId),
    () => null,
  );
