"use client";

import { usePathname } from "next/navigation";
import { useEffect, useSyncExternalStore } from "react";
import { WifiOffIcon } from "@/components/ui/Icon/icons";
import { CACHEABLE_TRIP_PATH_RE, cacheTripForOffline } from "@/lib/offline-cache";
import styles from "./OfflineBanner.module.css";

function subscribeOnline(callback: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("online", callback);
  window.addEventListener("offline", callback);
  return () => {
    window.removeEventListener("online", callback);
    window.removeEventListener("offline", callback);
  };
}

function getOfflineSnapshot(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

/**
 * TRIP-13: registers the privacy-safe read-only Service Worker (/sw.js, production builds only), asks it to cache
 * viewed trip pages on both initial load and client-side App Router navigations, and displays
 * a calm non-blocking banner whenever the browser is offline.
 */
export function OfflineBanner() {
  const pathname = usePathname();
  const offline = useSyncExternalStore(subscribeOnline, getOfflineSnapshot, () => false);

  useEffect(() => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;
    // The worker serves build chunks cache-first. Only production names them by content, so in development it would
    // go on serving old code; a worker left from an earlier run is removed.
    const { serviceWorker } = navigator;
    if (process.env.NODE_ENV === "production") serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});
    else void serviceWorker.getRegistrations().then((all) => Promise.all(all.map((r) => r.unregister())));
  }, []);

  useEffect(() => {
    if (offline || !pathname || !CACHEABLE_TRIP_PATH_RE.test(pathname)) return;
    void cacheTripForOffline(pathname);
  }, [pathname, offline]);

  useEffect(() => {
    const root = document.documentElement;
    if (offline) root.setAttribute("data-offline", "true");
    else root.removeAttribute("data-offline");
    return () => root.removeAttribute("data-offline");
  }, [offline]);

  if (!offline) return null;

  return (
    <div className={styles.banner} role="status" aria-live="polite" data-offline-banner data-print-hide>
      <WifiOffIcon />
      <span>Offline — viewing saved copy (read-only). Editing resumes when you reconnect.</span>
    </div>
  );
}
