import { forgetForecasts } from "../forecast-store";
import { CACHE } from "./caches";

/**
 * TRIP-13: nothing private stays readable after sign-out, account deletion or another person signing in. Waiting
 * changes are the queue's (lib/outbox); this removes what was saved for reading.
 */
const FORGOTTEN = "fn-forgotten";

/** Changes whenever saved trips are removed, so a save that was under way knows to stop. */
export function forgottenAt(): string | null {
  try {
    return localStorage.getItem(FORGOTTEN);
  } catch {
    return null;
  }
}

export async function forgetSavedTrips(): Promise<void> {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(FORGOTTEN, String(Date.now()));
  } catch {
    // Refused or full storage must not stop the removal.
  }
  forgetForecasts();
  if ("caches" in window) await Promise.all([caches.delete(CACHE.private), caches.delete(CACHE.tiles)]);
}
