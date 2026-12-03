"use client";

import type { Stop } from "@/features/trips/trip-days";
import type { MapFocusStore } from "./map-focus";
import { VectorDayMap } from "./VectorDayMap/VectorDayMap";

/**
 * Dynamically loaded map stage (`next/dynamic`, `ssr: false`) so `maplibre-gl` and `world-atlas`
 * stay outside the initial `TripPage` bundle and non-itinerary views (`Bookings` / `Ideas` / `Prep`).
 */
export function DayMapStage({
  stops,
  focus,
  onPin,
  onModeChange,
}: {
  stops: Stop[];
  focus: MapFocusStore;
  onPin: (id: string) => void;
  onModeChange?: (mode: "vector" | "outline") => void;
}) {
  return <VectorDayMap stops={stops} focus={focus} onPin={onPin} onModeChange={onModeChange} />;
}
