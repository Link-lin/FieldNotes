"use client";

import dynamic from "next/dynamic";
import { Component, useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Stop } from "@/features/trips/trip-days";
import type { MapFocusStore } from "./map-focus";
import mapPanelStyles from "./MapPanel.module.css";
import { VectorDayMap } from "./VectorDayMap/VectorDayMap";

const LazyOutlineDayMap = dynamic(() => import("./DayMap/DayMap").then((m) => m.DayMap), {
  ssr: false,
  loading: () => <div className={mapPanelStyles.mapSkeleton} aria-busy="true" aria-label="Loading offline map" />,
});

function subscribeOnline(cb: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("online", cb);
  window.addEventListener("offline", cb);
  return () => {
    window.removeEventListener("online", cb);
    window.removeEventListener("offline", cb);
  };
}

function getOnlineSnapshot(): boolean {
  return typeof navigator === "undefined" ? true : navigator.onLine !== false;
}

function canUseWebGL(): boolean {
  if (typeof document === "undefined") return false;
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl") ?? canvas.getContext("experimental-webgl");
    return gl !== null;
  } catch {
    return false;
  }
}

class OfflineMapBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (this.state.failed) {
      return (
        <div className={mapPanelStyles.mapEmpty}>
          <b>Offline map unavailable yet</b>
          <span>Reconnect once to load bundled coastline data for offline viewing.</span>
        </div>
      );
    }
    return this.props.children;
  }
}

/**
 * Dynamically loaded map stage (`next/dynamic`, `ssr: false`). Keeps `maplibre-gl` out of the initial
 * `TripPage` bundle, and loads the ~3.7 MB `countries-10m.json` bundled SVG fallback (`DayMap`) in its own
 * dynamic chunk ONLY when offline, without WebGL, or when tile fetching fails.
 */
export function DayMapStage({
  stops,
  isSingleDay = false,
  focus,
  onPin,
  onModeChange,
  vectorTileUrl,
  vectorGlyphsUrl,
}: {
  stops: Stop[];
  isSingleDay?: boolean;
  focus: MapFocusStore;
  onPin: (id: string) => void;
  onModeChange?: (mode: "vector" | "outline") => void;
  vectorTileUrl?: string;
  vectorGlyphsUrl?: string;
}) {
  const online = useSyncExternalStore(subscribeOnline, getOnlineSnapshot, () => true);
  const [webglReady] = useState(() => canUseWebGL());
  const [tileFailed, setTileFailed] = useState(false);

  useEffect(() => {
    const recover = () => setTileFailed(false);
    window.addEventListener("online", recover);
    return () => window.removeEventListener("online", recover);
  }, []);

  const handleTileFailed = useCallback(() => setTileFailed(true), []);
  const useFallback = !online || !webglReady || tileFailed;

  useEffect(() => {
    onModeChange?.(useFallback ? "outline" : "vector");
  }, [useFallback, onModeChange]);

  if (!stops.length) {
    return (
      <div className={mapPanelStyles.mapEmpty}>
        <b>No places on this map yet</b>
        <span>
          Events appear here once they have a pin: from a map link, a place found by name, or a flight&apos;s arrival
          airport.
        </span>
      </div>
    );
  }

  if (useFallback) {
    return (
      <OfflineMapBoundary>
        <LazyOutlineDayMap stops={stops} focus={focus} onPin={onPin} />
      </OfflineMapBoundary>
    );
  }

  return (
    <VectorDayMap
      stops={stops}
      isSingleDay={isSingleDay}
      focus={focus}
      onPin={onPin}
      onTileFailed={handleTileFailed}
      vectorTileUrl={vectorTileUrl}
      vectorGlyphsUrl={vectorGlyphsUrl}
    />
  );
}
