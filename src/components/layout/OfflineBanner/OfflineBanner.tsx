"use client";

import { useEffect, useSyncExternalStore } from "react";
import { WifiOffIcon } from "@/components/ui/Icon/icons";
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
 * TRIP-13: registers the privacy-safe read-only Service Worker (/sw.js) and displays a calm
 * non-blocking banner whenever the browser is offline.
 */
export function OfflineBanner() {
  const offline = useSyncExternalStore(subscribeOnline, getOfflineSnapshot, () => false);

  useEffect(() => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});
  }, []);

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
