"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LngLat, type Map as MapLibreMap } from "maplibre-gl";
import { cx as cn } from "@/lib/cx";
import { prefersReducedMotion } from "@/lib/dom";
import { hasMovedFromHome, mountMapLibreMap, setGeoJsonSource, unwrapLon, useLatestRef } from "@/lib/use-maplibre";
import styles from "./VectorEventMap.module.css";

export type EventMapMarker = { lat: number; lon: number; label: string; badge?: string; kind: "pin" | "airport" };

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

const [MIN_ZOOM, MAX_ZOOM] = [1.2, 17.5];
type HomeCam = { center: [number, number]; zoom: number };

const buildArcGeoJson = (segs: Props["flightArcSegments"]): GeoJSON.FeatureCollection<GeoJSON.MultiLineString> => ({
  type: "FeatureCollection",
  features: segs?.length
    ? [{ type: "Feature", properties: { highlighted: true }, geometry: { type: "MultiLineString", coordinates: segs } }]
    : [],
});

/** Theme-matched MapLibre mini-map for an opened event or flight (`MAP-8`, `ATLAS-7`). */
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
  const arcGeoJson = useMemo(() => buildArcGeoJson(flightArcSegments), [flightArcSegments]);
  const r = {
    arc: useLatestRef(arcGeoJson),
    markers: useLatestRef(markers),
    arrow: useLatestRef(flightArrowSegment),
    refLon: useLatestRef(center[0]),
    bounds: useLatestRef(bounds),
    center: useLatestRef(center),
    zoom: useLatestRef(zoom),
    onTileFailed: useLatestRef(onTileFailed),
  };

  const [view, setView] = useState({
    w: 0,
    h: 0,
    zoom,
    lng: center[0],
    lat: center[1],
    home: { center, zoom } as HomeCam,
    projectedMarkers: [] as Array<{ marker: EventMapMarker; x: number; y: number }>,
    arrow: null as { x: number; y: number; angleDeg: number } | null,
  });

  const syncViewport = useCallback(() => {
    const [map, el] = [mapRef.current, containerRef.current];
    if (!map || !el) return;
    const [rect, mapCenter, refLon] = [el.getBoundingClientRect(), map.getCenter(), r.refLon.current];
    const projectedMarkers = r.markers.current.map((marker) => {
      const pt = map.project([unwrapLon(marker.lon, refLon), marker.lat]);
      return { marker, x: pt.x, y: pt.y };
    });
    let arrow: { x: number; y: number; angleDeg: number } | null = null;
    const seg = r.arrow.current;
    if (seg) {
      const [pA, pB] = [
        map.project([unwrapLon(seg[0][0], refLon), seg[0][1]]),
        map.project([unwrapLon(seg[1][0], refLon), seg[1][1]]),
      ];
      const [dx, dy] = [pB.x - pA.x, pB.y - pA.y];
      if (Math.hypot(dx, dy) > 1)
        arrow = { x: (pA.x + pB.x) / 2, y: (pA.y + pB.y) / 2, angleDeg: (Math.atan2(dy, dx) * 180) / Math.PI };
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const computeHome = useCallback((map: MapLibreMap): HomeCam => {
    const b = r.bounds.current;
    const cam = b
      ? map.cameraForBounds(b, { padding: { top: 48, right: 60, bottom: 48, left: 60 }, maxZoom: 10 })
      : null;
    if (cam?.center) {
      const c = LngLat.convert(cam.center);
      return { center: [c.lng, c.lat], zoom: Math.max(MIN_ZOOM, Math.min(10, cam.zoom ?? 4)) };
    }
    return { center: r.center.current, zoom: r.zoom.current };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    return mountMapLibreMap({
      container: el,
      vectorTileUrl,
      vectorGlyphsUrl,
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM,
      initCamera: (map) => (homeRef.current = computeHome(map)),
      onSyncSources: (map) => setGeoJsonSource(map, "route", r.arc.current),
      onViewport: syncViewport,
      onTileFailed: () => r.onTileFailed.current?.(),
      onMount: (map) => {
        mapRef.current = map;
        return () => {
          mapRef.current = null;
        };
      },
    }).cleanup;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vectorTileUrl, vectorGlyphsUrl, computeHome, syncViewport]);

  const targetKey = `${center[0].toFixed(5)},${center[1].toFixed(5)}:${zoom}:${bounds ? JSON.stringify(bounds) : ""}:${markers.map((m) => `${m.lat},${m.lon},${m.badge ?? ""}`).join("|")}`;
  const prevKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (prevKeyRef.current === null || prevKeyRef.current === targetKey) {
      prevKeyRef.current = targetKey;
      return;
    }
    prevKeyRef.current = targetKey;
    setGeoJsonSource(map, "route", arcGeoJson);
    const nextHome = computeHome(map);
    homeRef.current = nextHome;
    map.jumpTo({ center: nextHome.center, zoom: nextHome.zoom });
    const raf = requestAnimationFrame(syncViewport);
    return () => cancelAnimationFrame(raf);
  }, [targetKey, arcGeoJson, computeHome, syncViewport]);

  const movedFromHome = hasMovedFromHome(view.w, view.lng, view.lat, view.zoom, view.home);
  const anim = (ms: number) => ({ duration: prefersReducedMotion() ? 0 : ms });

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
            onClick={() => mapRef.current?.zoomIn(anim(200))}
          >
            +
          </button>
          <button
            type="button"
            aria-label="Zoom out on event map"
            disabled={view.zoom <= MIN_ZOOM + 0.05}
            onClick={() => mapRef.current?.zoomOut(anim(200))}
          >
            −
          </button>
        </span>
        {movedFromHome ? (
          <button
            type="button"
            className={cn("mono", styles.reset)}
            onClick={() =>
              mapRef.current?.flyTo({ center: view.home.center, zoom: view.home.zoom, ...anim(400), essential: true })
            }
          >
            Reset view
          </button>
        ) : null}
      </div>
    </div>
  );
}
