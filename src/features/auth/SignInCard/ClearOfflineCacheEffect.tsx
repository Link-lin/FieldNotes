"use client";

import { useEffect } from "react";
import { clearOfflineTripCache } from "@/lib/offline-cache";

/** Runs once on sign-out or account-deletion landing to guarantee offline trip caches are purged. */
export function ClearOfflineCacheEffect() {
  useEffect(() => {
    void clearOfflineTripCache();
  }, []);
  return null;
}
