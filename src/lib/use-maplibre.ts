"use client";

import { useEffect, useRef } from "react";
import {
  Map as MapLibreMap,
  setWorkerUrl,
  type ErrorEvent,
  type GeoJSONSource,
  type MapSourceDataEvent,
} from "maplibre-gl";
import { readActiveTheme } from "@/lib/map-support";
import { throughSavedTiles } from "@/lib/offline/map-protocol";
import {
  buildThemeMapStyle,
  vectorMapTransformRequest,
} from "@/features/trips/TripPage/MapPanel/VectorDayMap/mapStyles";

export function unwrapLon(lon: number, refLon: number): number {
  let d = lon - refLon;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return refLon + d;
}

export function unwrapLine(coords: ReadonlyArray<[number, number]>, startRefLon?: number): Array<[number, number]> {
  if (!coords.length) return [];
  let prev = unwrapLon(coords[0]![0], startRefLon ?? coords[0]![0]);
  return coords.map(([rawLon, lat], idx) => {
    const lon = idx === 0 ? prev : unwrapLon(rawLon, prev);
    prev = lon;
    return [lon, lat];
  });
}

export function setGeoJsonSource(map: MapLibreMap, id: string, data: GeoJSON.GeoJSON) {
  (map.getSource(id) as GeoJSONSource | undefined)?.setData(data);
}

export function hasMovedFromHome(
  w: number,
  lng: number,
  lat: number,
  zoom: number,
  home: { center: [number, number]; zoom: number },
): boolean {
  return (
    w > 0 &&
    (Math.abs(zoom - home.zoom) > 0.25 ||
      Math.abs(lat - home.center[1]) > 0.005 ||
      Math.abs(unwrapLon(lng, home.center[0]) - home.center[0]) > 0.005)
  );
}

export function useLatestRef<T>(value: T) {
  const ref = useRef(value);
  useEffect(() => {
    ref.current = value;
  }, [value]);
  return ref;
}

export type MountMapOpts = {
  container: HTMLElement;
  vectorTileUrl?: string;
  vectorGlyphsUrl?: string;
  center?: [number, number];
  zoom?: number;
  minZoom?: number;
  maxZoom?: number;
  initCamera?: (map: MapLibreMap, width: number) => { center: [number, number]; zoom: number };
  onTileFailed?: () => void;
  onSyncSources?: (map: MapLibreMap) => void;
  onViewport?: () => void;
  onResize?: (map: MapLibreMap, width: number) => void;
  onMount?: (map: MapLibreMap) => void | (() => void);
};

export function mountMapLibreMap(opts: MountMapOpts): { map: MapLibreMap; cleanup: () => void } {
  let loadedTile = false;
  setWorkerUrl(new URL("maplibre-gl/dist/maplibre-gl-worker.mjs", import.meta.url).toString());
  const styleOpts = { tileJsonUrl: opts.vectorTileUrl, glyphsUrl: opts.vectorGlyphsUrl };
  const map = new MapLibreMap({
    container: opts.container,
    style: buildThemeMapStyle(readActiveTheme(), styleOpts),
    transformRequest: throughSavedTiles(vectorMapTransformRequest),
    attributionControl: false,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    minZoom: opts.minZoom ?? 1.5,
    maxZoom: opts.maxZoom ?? 17.5,
    ...(opts.center ? { center: opts.center } : {}),
    ...(opts.zoom !== undefined ? { zoom: opts.zoom } : {}),
  });

  const width = opts.container.getBoundingClientRect().width || 400;
  if (opts.initCamera) map.jumpTo(opts.initCamera(map, width));

  let vpRaf = 0;
  const scheduleViewport = opts.onViewport
    ? () => {
        if (vpRaf) return;
        vpRaf = requestAnimationFrame(() => {
          vpRaf = 0;
          opts.onViewport?.();
        });
      }
    : undefined;

  const extraCleanup = opts.onMount?.(map);
  if (opts.onSyncSources) map.on("style.load", () => opts.onSyncSources?.(map));
  map.on("load", () => {
    opts.onSyncSources?.(map);
    opts.onViewport?.();
  });
  map.on("sourcedata", (e: MapSourceDataEvent) => {
    if (e.sourceId === "openmaptiles" && e.isSourceLoaded) loadedTile = true;
  });
  map.on("error", (e: ErrorEvent & { sourceId?: string }) => {
    if (!loadedTile && (!e.sourceId || e.sourceId === "openmaptiles")) opts.onTileFailed?.();
  });
  if (scheduleViewport) {
    for (const ev of ["move", "zoom", "resize"] as const) map.on(ev, scheduleViewport);
  }

  const ro = new ResizeObserver(() => {
    map.resize();
    opts.onResize?.(map, opts.container.getBoundingClientRect().width);
    scheduleViewport?.();
  });
  ro.observe(opts.container);

  const observer = new MutationObserver(() => map.setStyle(buildThemeMapStyle(readActiveTheme(), styleOpts)));
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  opts.onViewport?.();

  return {
    map,
    cleanup: () => {
      if (vpRaf) cancelAnimationFrame(vpRaf);
      extraCleanup?.();
      observer.disconnect();
      ro.disconnect();
      map.remove();
    },
  };
}
