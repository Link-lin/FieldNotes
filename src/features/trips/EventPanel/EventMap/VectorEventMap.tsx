"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  LngLat,
  Map as MapLibreMap,
  setWorkerUrl,
  type ErrorEvent,
  type GeoJSONSource,
  type MapSourceDataEvent,
} from "maplibre-gl";
import { cx as cn } from "@/lib/cx";
import { readActiveTheme } from "@/lib/map-support";
import { prefersReducedMotion } from "@/features/trips/TripPage/day-motion";
import {
  buildThemeMapStyle,
  vectorMapTransformRequest,
} from "@/features/trips/TripPage/MapPanel/VectorDayMap/mapStyles";
import styles from "./VectorEventMap.module.css";

export type EventMapMarker = {
  lat: number;
  lon: number;
  label: string;
  badge?: string;
  kind: "pin" | "airport";
};

type Props = {
  center: [number, number];
  zoom: number;
  bounds?: [[number, number], [number, number]] | null;
  markers: EventMapMarker[];
  flightArcSegments?: Array<Array<[number, number]>> | null;
  flightArrowSegment?: [[number, number], [number, number]] | null;
  ariaLabel: string;
  vectorTileUrl?: string;
  vectorGlyphsUrl?: string;
  onTileFailed?: () => void;
};

const MIN_ZOOM = 1.2;
const MAX_ZOOM = 17.5;

type HomeCam = { center: [number, number]; zoom: number };

function unwrapLon(lon: number, refLon: number): number {
  let d = lon - refLon;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return refLon + d;
}

function buildArcGeoJson(
  segments: Array<Array<[number, number]>> | null | undefined,
): GeoJSON.FeatureCollection<GeoJSON.MultiLineString> {
  if (!segments || segments.length === 0) {
    return { type: "FeatureCollection", features: [] };
  }
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: { highlighted: true },
        geometry: {
          type: "MultiLineString",
          coordinates: segments,
        },
      },
    ],
  };
}

/**
 * Theme-matched MapLibre mini-map for an opened event or flight (`MAP-8`, `ATLAS-7`):
 * frames flight great-circle arcs (`SFO → HNL`) or pins non-flight venues with zero Google key.
 */
export function VectorEventMap({
  center,
  zoom,
  bounds = null,
  markers,
  flightArcSegments = null,
  flightArrowSegment = null,
  ariaLabel,
  vectorTileUrl,
  vectorGlyphsUrl,
  onTileFailed,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const homeRef = useRef<HomeCam>({ center, zoom });
  const hasLoadedTileRef = useRef(false);
  const onTileFailedRef = useRef(onTileFailed);

  useEffect(() => {
    onTileFailedRef.current = onTileFailed;
  }, [onTileFailed]);

  const refLon = center[0];
  const arcGeoJson = useMemo(() => buildArcGeoJson(flightArcSegments), [flightArcSegments]);
  const arcGeoJsonRef = useRef(arcGeoJson);
  const markersRef = useRef(markers);
  const arrowSegRef = useRef(flightArrowSegment);
  const refLonRef = useRef(refLon);
  const boundsRef = useRef(bounds);
  const centerRef = useRef(center);
  const zoomRef = useRef(zoom);

  useEffect(() => {
    arcGeoJsonRef.current = arcGeoJson;
    markersRef.current = markers;
    arrowSegRef.current = flightArrowSegment;
    refLonRef.current = refLon;
    boundsRef.current = bounds;
    centerRef.current = center;
    zoomRef.current = zoom;
  }, [arcGeoJson, markers, flightArrowSegment, refLon, bounds, center, zoom]);

  const [view, setView] = useState<{
    w: number;
    h: number;
    zoom: number;
    lng: number;
    lat: number;
    home: HomeCam;
    projectedMarkers: Array<{ marker: EventMapMarker; x: number; y: number }>;
    arrow: { x: number; y: number; angleDeg: number } | null;
  }>({
    w: 0,
    h: 0,
    zoom,
    lng: center[0],
    lat: center[1],
    home: { center, zoom },
    projectedMarkers: [],
    arrow: null,
  });

  const syncViewport = useCallback(() => {
    const map = mapRef.current;
    const el = containerRef.current;
    if (!map || !el) return;
    const rect = el.getBoundingClientRect();
    const mapCenter = map.getCenter();
    const projectedMarkers = markersRef.current.map((marker) => {
      const pt = map.project([unwrapLon(marker.lon, refLonRef.current), marker.lat]);
      return { marker, x: pt.x, y: pt.y };
    });

    let arrow: { x: number; y: number; angleDeg: number } | null = null;
    const seg = arrowSegRef.current;
    if (seg) {
      const pA = map.project([unwrapLon(seg[0][0], refLonRef.current), seg[0][1]]);
      const pB = map.project([unwrapLon(seg[1][0], refLonRef.current), seg[1][1]]);
      const dx = pB.x - pA.x;
      const dy = pB.y - pA.y;
      if (Math.hypot(dx, dy) > 1) {
        arrow = {
          x: (pA.x + pB.x) / 2,
          y: (pA.y + pB.y) / 2,
          angleDeg: (Math.atan2(dy, dx) * 180) / Math.PI,
        };
      }
    }

    setView({
      w: rect.width,
      h: rect.height,
      zoom: map.getZoom(),
      lng: mapCenter.lng,
      lat: mapCenter.lat,
      home: homeRef.current,
      projectedMarkers,
      arrow,
    });
  }, []);

  const computeHome = useCallback((map: MapLibreMap): HomeCam => {
    const b = boundsRef.current;
    if (b) {
      const cam = map.cameraForBounds(b, { padding: { top: 48, right: 60, bottom: 48, left: 60 }, maxZoom: 10 });
      if (cam && cam.center) {
        const c = LngLat.convert(cam.center);
        return {
          center: [c.lng, c.lat],
          zoom: Math.max(MIN_ZOOM, Math.min(10, cam.zoom ?? 4)),
        };
      }
    }
    return { center: centerRef.current, zoom: zoomRef.current };
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    hasLoadedTileRef.current = false;
    setWorkerUrl(new URL("maplibre-gl/dist/maplibre-gl-worker.mjs", import.meta.url).toString());
    const styleOptions = { tileJsonUrl: vectorTileUrl, glyphsUrl: vectorGlyphsUrl };
    const map = new MapLibreMap({
      container: el,
      style: buildThemeMapStyle(readActiveTheme(), styleOptions),
      transformRequest: vectorMapTransformRequest,
      attributionControl: false,
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM,
    });
    mapRef.current = map;

    const home = computeHome(map);
    homeRef.current = home;
    map.jumpTo({ center: home.center, zoom: home.zoom });

    const syncArc = () => {
      const src = map.getSource("route") as GeoJSONSource | undefined;
      if (src) src.setData(arcGeoJsonRef.current);
    };

    map.on("style.load", syncArc);
    map.on("load", () => {
      syncArc();
      syncViewport();
    });
    map.on("sourcedata", (e: MapSourceDataEvent) => {
      if (e.sourceId === "openmaptiles" && e.isSourceLoaded) {
        hasLoadedTileRef.current = true;
      }
    });
    map.on("error", (e: ErrorEvent & { sourceId?: string }) => {
      const sourceId = e.sourceId;
      if (!hasLoadedTileRef.current && (!sourceId || sourceId === "openmaptiles")) {
        onTileFailedRef.current?.();
      }
    });
    map.on("move", syncViewport);
    map.on("zoom", syncViewport);
    map.on("resize", syncViewport);

    const ro = new ResizeObserver(() => {
      map.resize();
      syncViewport();
    });
    ro.observe(el);

    const observer = new MutationObserver(() => {
      map.setStyle(buildThemeMapStyle(readActiveTheme(), styleOptions));
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

    syncViewport();
    return () => {
      observer.disconnect();
      ro.disconnect();
      mapRef.current = null;
      map.remove();
    };
  }, [vectorTileUrl, vectorGlyphsUrl, computeHome, syncViewport]);

  // Re-frame and update route arc if the item coordinates or endpoints change while open.
  const targetKey = `${center[0].toFixed(5)},${center[1].toFixed(5)}:${zoom}:${bounds ? JSON.stringify(bounds) : ""}:${markers.map((m) => `${m.lat},${m.lon},${m.badge ?? ""}`).join("|")}`;
  const prevTargetKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (prevTargetKeyRef.current === null) {
      prevTargetKeyRef.current = targetKey;
      return;
    }
    if (prevTargetKeyRef.current === targetKey) return;
    prevTargetKeyRef.current = targetKey;

    const src = map.getSource("route") as GeoJSONSource | undefined;
    if (src) src.setData(arcGeoJson);
    const nextHome = computeHome(map);
    homeRef.current = nextHome;
    map.jumpTo({ center: nextHome.center, zoom: nextHome.zoom });
    const raf = requestAnimationFrame(syncViewport);
    return () => cancelAnimationFrame(raf);
  }, [targetKey, arcGeoJson, computeHome, syncViewport]);

  const movedFromHome =
    view.w > 0 &&
    (Math.abs(view.zoom - view.home.zoom) > 0.25 ||
      Math.abs(view.lat - view.home.center[1]) > 0.005 ||
      Math.abs(unwrapLon(view.lng, view.home.center[0]) - view.home.center[0]) > 0.005);

  return (
    <div className={styles.wrap} data-event-vector-map role="group" aria-label={ariaLabel}>
      <div ref={containerRef} className={styles.canvas} />
      <div className={styles.overlay} aria-hidden="true">
        {view.w > 0 && view.arrow ? (
          <svg className={styles.svgOverlay} viewBox={`0 0 ${view.w} ${view.h}`}>
            <g
              transform={`translate(${view.arrow.x.toFixed(1)} ${view.arrow.y.toFixed(1)}) rotate(${view.arrow.angleDeg.toFixed(1)})`}
            >
              <path className={styles.planeHalo} d="M 7 0 L -3 -5 L -1 0 L -3 5 Z" />
              <path className={styles.plane} d="M 7 0 L -3 -5 L -1 0 L -3 5 Z" />
            </g>
          </svg>
        ) : null}
        {view.w > 0 &&
          view.projectedMarkers.map(({ marker, x, y }, idx) =>
            marker.kind === "airport" ? (
              <span
                key={`${marker.badge ?? idx}-${marker.lat}`}
                className={styles.airportAnchor}
                style={{ left: x, top: y }}
              >
                <span className={styles.airportDot} />
                <span className={styles.airportBadge}>{marker.badge}</span>
              </span>
            ) : (
              <span key={`pin-${idx}`} className={styles.pinMarker} style={{ left: x, top: y }} title={marker.label} />
            ),
          )}
      </div>
      <div className={styles.controls}>
        <span className={styles.zoom}>
          <button
            type="button"
            aria-label="Zoom in on event map"
            disabled={view.zoom >= MAX_ZOOM - 0.05}
            onClick={() => mapRef.current?.zoomIn({ duration: prefersReducedMotion() ? 0 : 200 })}
          >
            +
          </button>
          <button
            type="button"
            aria-label="Zoom out on event map"
            disabled={view.zoom <= MIN_ZOOM + 0.05}
            onClick={() => mapRef.current?.zoomOut({ duration: prefersReducedMotion() ? 0 : 200 })}
          >
            −
          </button>
        </span>
        {movedFromHome ? (
          <button
            type="button"
            className={cn("mono", styles.reset)}
            onClick={() =>
              mapRef.current?.flyTo({
                center: view.home.center,
                zoom: view.home.zoom,
                duration: prefersReducedMotion() ? 0 : 400,
                essential: true,
              })
            }
          >
            Reset view
          </button>
        ) : null}
      </div>
    </div>
  );
}
