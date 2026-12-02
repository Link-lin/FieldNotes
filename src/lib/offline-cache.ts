/** TRIP-13: offline cache name shared with public/sw.js. */
export const TRIPS_CACHE_NAME = "field-notes-trips-v1";
export const CACHEABLE_TRIP_PATH_RE = /^\/trips\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Asks the active Service Worker to fetch and cache a viewed trip page HTML + its static chunks.
 * Covers both client-side Next <Link> soft navigations and the very first trip view right after install.
 */
export async function cacheTripForOffline(pathname: string): Promise<void> {
  if (typeof window === "undefined") return;
  if (typeof navigator === "undefined" || navigator.onLine === false) return;
  if (!CACHEABLE_TRIP_PATH_RE.test(pathname)) return;
  if (!("serviceWorker" in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const worker = navigator.serviceWorker.controller ?? reg.active;
    worker?.postMessage({ type: "CACHE_TRIP", url: pathname });
  } catch {
    // Ignore SW errors in restricted or private browsing contexts.
  }
}

/**
 * Purges cached private trip pages from both the Service Worker and window.caches.
 * Called on sign-out, account deletion, and 401 API responses so private itineraries never linger.
 */
export async function clearOfflineTripCache(): Promise<void> {
  if (typeof window === "undefined") return;
  try {
    if ("serviceWorker" in navigator) {
      const controller = navigator.serviceWorker.controller;
      if (controller) {
        controller.postMessage({ type: "CLEAR_OFFLINE_CACHE" });
      }
      const reg = await navigator.serviceWorker.getRegistration();
      reg?.active?.postMessage({ type: "CLEAR_OFFLINE_CACHE" });
    }
  } catch {
    // Ignore SW communication errors and still delete directly below.
  }
  try {
    if ("caches" in window) {
      await window.caches.delete(TRIPS_CACHE_NAME);
    }
  } catch {
    // Ignore cache storage errors in restricted browsing contexts.
  }
}
