"use client";

import dynamic from "next/dynamic";
import { Component, useEffect, type ReactNode } from "react";
import type { Stop } from "@/features/trips/trip-days";
import { useVectorMapStatus } from "@/lib/map-support";
import { MapEmptyState } from "./MapChrome";
import type { MapFocusStore } from "./map-focus";
import type { VectorFlightArc } from "./map-legs";
import mapPanelStyles from "./MapPanel.module.css";
import { VectorDayMap, type VectorRouteLeg } from "./VectorDayMap/VectorDayMap";

const LazyOutlineDayMap = dynamic(() => import("./DayMap/DayMap").then((m) => m.DayMap), {
  ssr: false,
  loading: () => <div className={mapPanelStyles.mapSkeleton} aria-busy="true" aria-label="Loading offline map" />,
});

class OfflineMapBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className={mapPanelStyles.mapEmpty}>
        <b>Offline map unavailable yet</b>
        <span>Reconnect once to load bundled coastline data for offline viewing.</span>
      </div>
    );
  }
}

/** Dynamically loaded map stage keeping `maplibre-gl` and SVG fallback data out of initial SSR payload. */
export function DayMapStage({
  stops,
  routeLegs,
  flightArcs,
  highlightedLegIndex = null,
  isSingleDay = false,
  focus,
  onPin,
  onModeChange,
  vectorTileUrl,
  vectorGlyphsUrl,
}: {
  stops: Stop[];
  routeLegs?: readonly VectorRouteLeg[];
  flightArcs?: readonly VectorFlightArc[];
  highlightedLegIndex?: number | null;
  isSingleDay?: boolean;
  focus: MapFocusStore;
  onPin: (id: string) => void;
  onModeChange?: (mode: "vector" | "outline") => void;
  vectorTileUrl?: string;
  vectorGlyphsUrl?: string;
}) {
  const { canVector, onTileFailed } = useVectorMapStatus();
  const useFallback = !canVector;

  useEffect(() => {
    onModeChange?.(useFallback ? "outline" : "vector");
  }, [useFallback, onModeChange]);

  if (!stops.length) return <MapEmptyState className={mapPanelStyles.mapEmpty} />;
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
      routeLegs={routeLegs}
      flightArcs={flightArcs}
      highlightedLegIndex={highlightedLegIndex}
      isSingleDay={isSingleDay}
      focus={focus}
      onPin={onPin}
      onTileFailed={onTileFailed}
      vectorTileUrl={vectorTileUrl}
      vectorGlyphsUrl={vectorGlyphsUrl}
    />
  );
}
