/** TRIP-13: offline cache name shared with public/sw.js. */
export const TRIPS_CACHE_NAME = "field-notes-trips-v1";

/**
 * Purges cached private trip pages from both the Service Worker and window.caches.
 * Called on sign-out and account deletion so private itineraries never linger on a shared device.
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
