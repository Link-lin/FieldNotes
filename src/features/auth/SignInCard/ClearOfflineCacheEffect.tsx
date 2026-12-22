"use client";

import { useEffect } from "react";
import { forgetSavedTrips } from "@/lib/offline/device";

/** Runs once on the sign-out and account-deletion pages, so no saved trip is left (TRIP-13). */
export function ClearOfflineCacheEffect() {
  useEffect(() => {
    void forgetSavedTrips();
  }, []);
  return null;
}
