import { CACHE } from "./caches";

/**
 * TRIP-13: nothing private stays readable after sign-out, account deletion or another person signing in. Waiting
 * changes are the queue's (lib/outbox); this removes what was saved for reading.
 */
const FORGOTTEN = "fn-forgotten";

/** Changes whenever saved trips are removed, so a save that was under way knows to stop. */
export const forgottenAt = () => localStorage.getItem(FORGOTTEN);

export async function forgetSavedTrips(): Promise<void> {
  if (typeof window === "undefined" || !("caches" in window)) return;
  localStorage.setItem(FORGOTTEN, String(Date.now()));
  await Promise.all([caches.delete(CACHE.private), caches.delete(CACHE.tiles)]);
}
