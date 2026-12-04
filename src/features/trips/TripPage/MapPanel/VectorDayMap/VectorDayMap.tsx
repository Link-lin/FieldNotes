"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  LngLat,
  Map as MapLibreMap,
  setWorkerUrl,
  type ErrorEvent,
  type GeoJSONSource,
  type MapLibreEvent,
  type MapSourceDataEvent,
} from "maplibre-gl";
import type { Stop } from "@/features/trips/trip-days";
import { BedIcon } from "@/components/ui/Icon/icons";
import { StopNumber } from "@/features/trips/StopNumber/StopNumber";
import { cx as cn } from "@/lib/cx";
import { readActiveTheme } from "@/lib/map-support";
import { haversineKm } from "@/shared/map-links";
import { prefersReducedMotion } from "../../day-motion";
import { compass, edgePointers, framedStops, projectionFor } from "../DayMap/framing";
import type { MapFocusStore } from "../map-focus";
import type { VectorFlightArc } from "../map-legs";
import { km } from "../StopList/StopList";
import { buildThemeMapStyle, vectorMapTransformRequest } from "./mapStyles";
import {
  buildRouteRuns,
  clampEdgePointerPosition,
  clusterPins,
  computePolylineChevrons,
  computeRouteChevrons,
  fitPaddingForWidth,
  layoutDayPins,
  placePinLabels,
  SAME_VENUE_KM,
  type ClusteredPin,
  type DayPin,
} from "./pin-layout";
import styles from "./VectorDayMap.module.css";

const MIN_ZOOM = 1.5;
const MAX_ZOOM = 17.5;
const SINGLE_STOP_ZOOM = 12.8;
const FIT_MAX_ZOOM = 13.8;
const FOCUS_STOP_ZOOM = 13.8;
const DWELL_MS = 200;
const SWITCH_MS = 120;
const LEAVE_MS = 320;
const NICE = [
  10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000, 500000, 1000000, 2000000, 5000000,
];

const short = (s: string, n = 22) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const farKm = (v: number) => (v >= 1000 ? `${Math.round(v).toLocaleString("en-US")} km` : km(v));

function unwrapLon(lon: number, refLon: number): number {
  let d = lon - refLon;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return refLon + d;
}

function boundsOf(stops: readonly Stop[], medianLon: number): [[number, number], [number, number]] {
  const lons = stops.map((s) => unwrapLon(s.lon, medianLon));
  const lats = stops.map((s) => s.lat);
  return [
    [Math.min(...lons), Math.min(...lats)],
    [Math.max(...lons), Math.max(...lats)],
  ];
}

function buildFlightArcGeoJson(
  flightArcs: readonly VectorFlightArc[] | undefined,
  medianLon: number,
): GeoJSON.FeatureCollection<GeoJSON.LineString> {
  const features: GeoJSON.Feature<GeoJSON.LineString>[] = [];
  if (!flightArcs?.length) return { type: "FeatureCollection", features };
  for (const arc of flightArcs) {
    for (const segment of arc.segments) {
      if (segment.length < 2) continue;
      const coords: [number, number][] = [];
      let prevLon = unwrapLon(segment[0]![0], medianLon);
      coords.push([prevLon, segment[0]![1]]);
      for (let i = 1; i < segment.length; i++) {
        const [rawLon, lat] = segment[i]!;
        const lon = unwrapLon(rawLon, prevLon);
        coords.push([lon, lat]);
        prevLon = lon;
      }
      features.push({
        type: "Feature",
        properties: { id: arc.id, depCode: arc.depCode, arrCode: arc.arrCode },
        geometry: { type: "LineString", coordinates: coords },
      });
    }
  }
  return { type: "FeatureCollection", features };
}

export type VectorRouteLeg = {
  legIndex: number;
  day: string;
  /** GeoJSON `[longitude, latitude]` coordinate pairs along the leg. */
  coordinates: Array<[number, number]>;
  /** True when this leg connects consecutive days on the same drivable landmass (`Whole trip`). */
  interDay?: boolean;
};

function buildRouteGeoJson(
  stops: readonly Stop[],
  routeLegs: readonly VectorRouteLeg[] | undefined,
  highlightedLegIndex: number | null,
): GeoJSON.FeatureCollection<GeoJSON.LineString> {
  const features: GeoJSON.Feature<GeoJSON.LineString>[] = [];
  if (routeLegs && routeLegs.length > 0) {
    for (const leg of routeLegs) {
      if (leg.coordinates.length < 2) continue;
      const coords: [number, number][] = [];
      let prevLon = leg.coordinates[0]![0];
      for (const [rawLon, lat] of leg.coordinates) {
        const lon = unwrapLon(rawLon, prevLon);
        coords.push([lon, lat]);
        prevLon = lon;
      }
      features.push({
        type: "Feature",
        properties: {
          day: leg.day,
          legIndex: leg.legIndex,
          highlighted: highlightedLegIndex === leg.legIndex,
          dimmed: highlightedLegIndex !== null && highlightedLegIndex !== leg.legIndex,
          interDay: Boolean(leg.interDay),
        },
        geometry: { type: "LineString", coordinates: coords },
      });
    }
    return { type: "FeatureCollection", features };
  }

  for (const run of buildRouteRuns(stops)) {
    const coords: [number, number][] = [];
    let prevLon = run[0]!.lon;
    for (const s of run) {
      const lon = unwrapLon(s.lon, prevLon);
      coords.push([lon, s.lat]);
      prevLon = lon;
    }
    features.push({
      type: "Feature",
      properties: { day: run[0]!.day, legIndex: -1, highlighted: false, dimmed: false, interDay: false },
      geometry: { type: "LineString", coordinates: coords },
    });
  }
  return { type: "FeatureCollection", features };
}

type HomeCamera = { center: [number, number]; zoom: number };

function initialCameraFor(
  map: MapLibreMap,
  stops: readonly Stop[],
  coreIndices: readonly number[],
  medianLon: number,
  containerWidth: number,
): HomeCamera {
  const pick = (coreIndices.length ? coreIndices : stops.map((_, i) => i)).map((i) => stops[i]!);
  if (pick.length === 0) return { center: [0, 20], zoom: 2 };
  if (pick.length === 1) {
    return { center: [pick[0]!.lon, pick[0]!.lat], zoom: SINGLE_STOP_ZOOM };
  }
  const lons = pick.map((s) => unwrapLon(s.lon, medianLon));
  const lats = pick.map((s) => s.lat);
  const sw: [number, number] = [Math.min(...lons), Math.min(...lats)];
  const ne: [number, number] = [Math.max(...lons), Math.max(...lats)];
  if (sw[0] === ne[0] && sw[1] === ne[1]) {
    return { center: sw, zoom: SINGLE_STOP_ZOOM };
  }
  const cam = map.cameraForBounds([sw, ne], {
    padding: fitPaddingForWidth(containerWidth),
    maxZoom: FIT_MAX_ZOOM,
  });
  if (!cam || !cam.center) return { center: [medianLon, lats[0]!], zoom: SINGLE_STOP_ZOOM };
  const c = LngLat.convert(cam.center);
  return { center: [c.lng, c.lat], zoom: Math.max(MIN_ZOOM, Math.min(FIT_MAX_ZOOM, cam.zoom ?? SINGLE_STOP_ZOOM)) };
}

/**
 * Interactive MapLibre GL vector day map (MAP-3 to MAP-5, ATLAS-7) with Paper, Instrument, and Archipelago
 * stylesheets, diameter-aware pin clustering, far-stop edge pointers, timeline hover fly-to, and in-place
 * route/pin updates without recreating the WebGL context when stops change on the active day.
 */
export function VectorDayMap({
  stops,
  routeLegs,
  flightArcs,
  highlightedLegIndex = null,
  isSingleDay = false,
  focus,
  onPin,
  onTileFailed,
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
  onTileFailed?: () => void;
  vectorTileUrl?: string;
  vectorGlyphsUrl?: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const hasLoadedTileRef = useRef(false);
  const onTileFailedRef = useRef(onTileFailed);

  useEffect(() => {
    onTileFailedRef.current = onTileFailed;
  }, [onTileFailed]);

  const focused = useSyncExternalStore(focus.subscribe, focus.get, () => null);
  const litId = focused?.kind === "event" ? focused.id : null;

  const coreIndices = useMemo(() => framedStops(stops), [stops]);
  const coreIdSet = useMemo(() => new Set(coreIndices.map((i) => stops[i]!.id)), [coreIndices, stops]);
  const medianLon = useMemo(() => projectionFor(stops, coreIndices).medianLon, [stops, coreIndices]);
  const routeGeoJson = useMemo(
    () => buildRouteGeoJson(stops, routeLegs, highlightedLegIndex),
    [stops, routeLegs, highlightedLegIndex],
  );
  const flightArcGeoJson = useMemo(() => buildFlightArcGeoJson(flightArcs, medianLon), [flightArcs, medianLon]);
  const stopsLayoutKey = useMemo(
    () =>
      stops
        .map((s) => `${s.id}:${s.n}:${s.lat}:${s.lon}:${s.day}:${s.flight ? 1 : 0}:${s.stayAnchor ? 1 : 0}`)
        .join("|"),
    [stops],
  );
  const hasStops = stops.length > 0;

  const stopsRef = useRef(stops);
  const routeLegsRef = useRef(routeLegs);
  const flightArcsRef = useRef(flightArcs);
  const coreIndicesRef = useRef(coreIndices);
  const medianLonRef = useRef(medianLon);
  const routeGeoJsonRef = useRef(routeGeoJson);
  const flightArcGeoJsonRef = useRef(flightArcGeoJson);
  useEffect(() => {
    stopsRef.current = stops;
    routeLegsRef.current = routeLegs;
    flightArcsRef.current = flightArcs;
    coreIndicesRef.current = coreIndices;
    medianLonRef.current = medianLon;
    routeGeoJsonRef.current = routeGeoJson;
    flightArcGeoJsonRef.current = flightArcGeoJson;
  }, [stops, routeLegs, flightArcs, coreIndices, medianLon, routeGeoJson, flightArcGeoJson]);

  const [viewport, setViewport] = useState<{
    w: number;
    h: number;
    zoom: number;
    lat: number;
    lng: number;
    home: HomeCamera;
    projected: Array<{ s: Stop; x: number; y: number }>;
    projectedLegs: Array<{ legIndex: number; points: Array<{ x: number; y: number }> }>;
    projectedFlightArrows: Array<{ id: string; x: number; y: number; angleDeg: number }>;
  }>({
    w: 0,
    h: 0,
    zoom: SINGLE_STOP_ZOOM,
    lat: 0,
    lng: 0,
    home: { center: [0, 0], zoom: SINGLE_STOP_ZOOM },
    projected: [],
    projectedLegs: [],
    projectedFlightArrows: [],
  });
  const [openLead, setOpenLead] = useState<string | null>(null);
  const homeRef = useRef<HomeCamera>({ center: [0, 0], zoom: SINGLE_STOP_ZOOM });
  const holdRef = useRef(false);
  const tookOverRef = useRef(false);
  const focusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const leaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastMovedAtRef = useRef(0);
  const mountedLayoutKeyRef = useRef<string | null>(null);

  const syncViewport = useCallback(() => {
    const map = mapRef.current;
    const el = containerRef.current;
    if (!map || !el) return;
    const rect = el.getBoundingClientRect();
    const center = map.getCenter();
    const projected = stopsRef.current.map((s) => {
      const pt = map.project([unwrapLon(s.lon, medianLonRef.current), s.lat]);
      return { s, x: pt.x, y: pt.y };
    });
    const projectedLegs = (routeLegsRef.current ?? []).map((leg) => ({
      legIndex: leg.legIndex,
      points: leg.coordinates.map(([lon, lat]) => {
        const pt = map.project([unwrapLon(lon, medianLonRef.current), lat]);
        return { x: pt.x, y: pt.y };
      }),
    }));
    const projectedFlightArrows = (flightArcsRef.current ?? []).map((arc) => {
      const u0 = unwrapLon(arc.arrowSegment[0][0], medianLonRef.current);
      const u1 = unwrapLon(arc.arrowSegment[1][0], u0);
      const aPt = map.project([u0, arc.arrowSegment[0][1]]);
      const bPt = map.project([u1, arc.arrowSegment[1][1]]);
      return {
        id: arc.id,
        x: (aPt.x + bPt.x) / 2,
        y: (aPt.y + bPt.y) / 2,
        angleDeg: (Math.atan2(bPt.y - aPt.y, bPt.x - aPt.x) * 180) / Math.PI,
      };
    });
    setViewport({
      w: rect.width,
      h: rect.height,
      zoom: map.getZoom(),
      lat: center.lat,
      lng: center.lng,
      home: homeRef.current,
      projected,
      projectedLegs,
      projectedFlightArrows,
    });
  }, []);

  // Initialize MapLibre instance once per mount/day (`stops` edits update GeoJSON and pins in place).
  useEffect(() => {
    if (!hasStops) return;
    const el = containerRef.current;
    if (!el) return;

    const curStops = stopsRef.current;
    const curCore = coreIndicesRef.current;
    const curMedian = medianLonRef.current;

    hasLoadedTileRef.current = false;
    setWorkerUrl(new URL("maplibre-gl/dist/maplibre-gl-worker.mjs", import.meta.url).toString());
    const theme = readActiveTheme();
    const styleOptions = { tileJsonUrl: vectorTileUrl, glyphsUrl: vectorGlyphsUrl };
    const map = new MapLibreMap({
      container: el,
      style: buildThemeMapStyle(theme, styleOptions),
      transformRequest: vectorMapTransformRequest,
      attributionControl: false,
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM,
    });
    mapRef.current = map;

    const initialW = el.getBoundingClientRect().width || 400;
    const home = initialCameraFor(map, curStops, curCore, curMedian, initialW);
    homeRef.current = home;
    map.jumpTo({ center: home.center, zoom: home.zoom });

    const syncSources = () => {
      const routeSrc = map.getSource("route") as GeoJSONSource | undefined;
      if (routeSrc) routeSrc.setData(routeGeoJsonRef.current);
      const flightSrc = map.getSource("flight-arc") as GeoJSONSource | undefined;
      if (flightSrc) flightSrc.setData(flightArcGeoJsonRef.current);
    };

    map.on("style.load", syncSources);
    map.on("load", () => {
      syncSources();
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
    map.on("movestart", (e: MapLibreEvent<MouseEvent | TouchEvent | WheelEvent | undefined>) => {
      if (e.originalEvent) {
        tookOverRef.current = true;
        setOpenLead(null);
      }
    });
    map.on("move", syncViewport);
    map.on("zoom", syncViewport);
    map.on("resize", syncViewport);

    let lastWidth = initialW;
    const ro = new ResizeObserver(() => {
      map.resize();
      const nextWidth = el.getBoundingClientRect().width;
      if (!tookOverRef.current && nextWidth > 0 && Math.abs(nextWidth - lastWidth) > 12) {
        lastWidth = nextWidth;
        const resizedHome = initialCameraFor(
          map,
          stopsRef.current,
          coreIndicesRef.current,
          medianLonRef.current,
          nextWidth,
        );
        homeRef.current = resizedHome;
        map.jumpTo({ center: resizedHome.center, zoom: resizedHome.zoom });
      }
      syncViewport();
    });
    ro.observe(el);

    const observer = new MutationObserver(() => {
      const nextTheme = readActiveTheme();
      map.setStyle(buildThemeMapStyle(nextTheme, styleOptions));
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

    syncViewport();

    return () => {
      observer.disconnect();
      ro.disconnect();
      mountedLayoutKeyRef.current = null;
      mapRef.current = null;
      map.remove();
    };
  }, [hasStops, vectorTileUrl, vectorGlyphsUrl, syncViewport]);

  // Update GeoJSON route and regional flight arcs immediately whenever legs, arcs, or highlighted leg change.
  useEffect(() => {
    routeGeoJsonRef.current = routeGeoJson;
    routeLegsRef.current = routeLegs;
    flightArcGeoJsonRef.current = flightArcGeoJson;
    flightArcsRef.current = flightArcs;
    const map = mapRef.current;
    if (!map) return;
    const routeSrc = map.getSource("route") as GeoJSONSource | undefined;
    if (routeSrc) routeSrc.setData(routeGeoJson);
    const flightSrc = map.getSource("flight-arc") as GeoJSONSource | undefined;
    if (flightSrc) flightSrc.setData(flightArcGeoJson);
    const raf = requestAnimationFrame(syncViewport);
    return () => cancelAnimationFrame(raf);
  }, [routeGeoJson, routeLegs, flightArcGeoJson, flightArcs, syncViewport]);

  // Update home bounds and markers in place without tearing down the WebGL context.
  useEffect(() => {
    const map = mapRef.current;
    const el = containerRef.current;
    if (!map || !el || !hasStops) return;

    if (mountedLayoutKeyRef.current === null) {
      mountedLayoutKeyRef.current = stopsLayoutKey;
      return;
    }
    if (mountedLayoutKeyRef.current === stopsLayoutKey) return;
    mountedLayoutKeyRef.current = stopsLayoutKey;

    const src = map.getSource("route") as GeoJSONSource | undefined;
    if (src) src.setData(routeGeoJson);
    const flightSrc = map.getSource("flight-arc") as GeoJSONSource | undefined;
    if (flightSrc) flightSrc.setData(flightArcGeoJson);

    const width = el.getBoundingClientRect().width || 400;
    homeRef.current = initialCameraFor(map, stops, coreIndices, medianLon, width);

    const raf = requestAnimationFrame(syncViewport);
    return () => cancelAnimationFrame(raf);
  }, [hasStops, stopsLayoutKey, stops, coreIndices, medianLon, routeGeoJson, flightArcGeoJson, syncViewport]);

  // Camera director for timeline / stop-list / day-tab hover & keyboard focus (MAP-5).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !stops.length) return;

    const clearTimers = () => {
      if (focusTimerRef.current) {
        clearTimeout(focusTimerRef.current);
        focusTimerRef.current = null;
      }
      if (leaveTimerRef.current) {
        clearTimeout(leaveTimerRef.current);
        leaveTimerRef.current = null;
      }
    };

    const runFocus = () => {
      clearTimers();
      const target = focus.get();
      if (!target) {
        if (holdRef.current || tookOverRef.current) return;
        leaveTimerRef.current = setTimeout(() => {
          if (holdRef.current || tookOverRef.current) return;
          const m = mapRef.current;
          if (!m) return;
          const curZoom = m.getZoom();
          const relaxed = Math.max(homeRef.current.zoom, curZoom - 1.1);
          if (curZoom - relaxed < 0.15) return;
          m.easeTo({ zoom: relaxed, duration: prefersReducedMotion() ? 0 : 420 });
        }, LEAVE_MS);
        return;
      }

      tookOverRef.current = false;
      const delay = Date.now() - lastMovedAtRef.current < 400 ? SWITCH_MS : DWELL_MS;
      focusTimerRef.current = setTimeout(() => {
        const m = mapRef.current;
        if (!m || tookOverRef.current) return;
        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect || rect.width <= 0 || rect.bottom <= 0 || rect.top >= window.innerHeight) return;

        const duration = prefersReducedMotion() ? 0 : 650;
        if (target.kind === "event") {
          const stop = stops.find((s) => s.id === target.id);
          if (!stop || !coreIdSet.has(stop.id)) return;
          lastMovedAtRef.current = Date.now();
          const nextZoom = Math.min(14.8, Math.max(m.getZoom(), FOCUS_STOP_ZOOM));
          m.flyTo({ center: [stop.lon, stop.lat], zoom: nextZoom, duration, essential: true });
          return;
        }

        const dayStops = stops.filter((s) => s.day === target.day && coreIdSet.has(s.id));
        if (!dayStops.length) return;
        lastMovedAtRef.current = Date.now();
        if (dayStops.length === 1) {
          m.flyTo({
            center: [dayStops[0]!.lon, dayStops[0]!.lat],
            zoom: Math.min(14, Math.max(m.getZoom(), SINGLE_STOP_ZOOM)),
            duration,
            essential: true,
          });
          return;
        }
        m.fitBounds(boundsOf(dayStops, medianLon), {
          padding: fitPaddingForWidth(rect.width),
          maxZoom: FIT_MAX_ZOOM,
          duration,
        });
      }, delay);
    };

    const unsub = focus.subscribe(runFocus);
    return () => {
      unsub();
      clearTimers();
    };
  }, [focus, stops, coreIdSet, medianLon]);

  // Close cluster dialog on outside press.
  useEffect(() => {
    if (!openLead) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (!listRef.current?.contains(t) && !t?.closest?.(`[data-pin="${CSS.escape(openLead)}"]`)) {
        setOpenLead(null);
      }
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [openLead]);

  if (!stops.length) {
    return (
      <div className={styles.empty}>
        <b>No places on this map yet</b>
        <span>
          Events appear here once they have a pin: from a map link, a place found by name, or a flight&apos;s arrival
          airport.
        </span>
      </div>
    );
  }

  const mapW = viewport.w || 400;
  const mapH = viewport.h || 340;
  const projected =
    viewport.projected.length === stops.length
      ? viewport.projected
      : stops.map((s) => ({ s, x: mapW / 2, y: mapH / 2 }));

  const onMap = (q: { x: number; y: number }) => q.x >= -16 && q.x <= mapW + 16 && q.y >= -16 && q.y <= mapH + 16;
  const pts = projected.filter(onMap);
  const away = projected.filter((q) => !onMap(q));
  const pr = isSingleDay ? 10 : stops.length > 5 ? 11 : 14;

  const shown: DayPin[] = isSingleDay
    ? layoutDayPins(pts, pr, mapW, mapH)
    : clusterPins(pts, pr, mapW).map((p) => ({ ...p, anchorX: p.x, anchorY: p.y, displaced: false }));

  const projectedById = new Map(projected.map((p) => [p.s.id, { x: p.x, y: p.y }]));
  const projectedRuns = buildRouteRuns(stops).map((run) =>
    run.map((s) => projectedById.get(s.id)).filter((pt): pt is { x: number; y: number } => pt !== undefined),
  );
  const chevrons =
    viewport.w > 0
      ? viewport.projectedLegs.length > 0
        ? computePolylineChevrons(
            viewport.projectedLegs.map((l) => l.points),
            shown,
            mapW,
            mapH,
          )
        : computeRouteChevrons(projectedRuns, shown, mapW, mapH)
      : [];

  const nearestKm = (s: Stop) => {
    const refList = pts.length ? pts : projected;
    return Math.min(...refList.map((q) => haversineKm([q.s.lat, q.s.lon], [s.lat, s.lon])));
  };
  const pointers = edgePointers(
    away.map((q, index) => ({ index, x: q.x, y: q.y })),
    mapW,
    mapH,
  ).map((ptr) => {
    const group = ptr.members.map((m) => away[m]!.s).sort((a, b) => a.n - b.n);
    const first = group[0]!;
    const text =
      group.length > 1
        ? `${group.map((s) => s.n).join("·")} · ${group.length} stops`
        : `${first.n} · ${first.airport ?? short(first.name, 16)}`;
    const dist = farKm(Math.min(...group.map(nearestKm)));
    const half = ((text.length + dist.length + 3) * 6.4 + 30) / 2;
    const pos = clampEdgePointerPosition(ptr.x, ptr.y, half, mapW, mapH);
    return {
      ...ptr,
      group,
      first,
      text,
      dist,
      half,
      left: pos.left,
      top: pos.top,
    };
  });

  const labelPlacements = placePinLabels(
    shown,
    mapW,
    mapH,
    pointers.map((ptr) => ({ x: ptr.left - ptr.half, y: ptr.top - 14, w: ptr.half * 2, h: 28 })),
  );

  const open = shown.find((d) => d.together[0]!.id === openLead && d.group.length > 1) ?? null;

  function closeList(refocus: boolean) {
    const leadId = openLead;
    setOpenLead(null);
    if (refocus && leadId) {
      requestAnimationFrame(() =>
        overlayRef.current?.querySelector<HTMLButtonElement>(`[data-pin="${CSS.escape(leadId)}"]`)?.focus(),
      );
    }
  }

  function activate(d: ClusteredPin) {
    const leadId = d.together[0]!.id;
    if (d.group.length < 2) {
      onPin(leadId);
      return;
    }
    const apart = d.together.some((a) =>
      d.together.some((b) => haversineKm([a.lat, a.lon], [b.lat, b.lon]) > SAME_VENUE_KM),
    );
    if (apart && mapRef.current) {
      setOpenLead(null);
      mapRef.current.fitBounds(boundsOf(d.together, medianLon), {
        padding: fitPaddingForWidth(mapW),
        maxZoom: MAX_ZOOM - 1,
        duration: prefersReducedMotion() ? 0 : 450,
      });
      return;
    }
    const opening = openLead !== leadId;
    setOpenLead(opening ? leadId : null);
    if (opening) requestAnimationFrame(() => listRef.current?.querySelector<HTMLButtonElement>("button")?.focus());
  }

  // Metric scale bar at current latitude and zoom (MapLibre 512px world scale).
  const mpx = (40075016.686 * Math.cos((viewport.lat * Math.PI) / 180)) / (512 * Math.pow(2, viewport.zoom));
  let pick = NICE[0]!;
  for (const n of NICE) if (n / mpx <= 90) pick = n;

  const home = viewport.home;
  const movedFromHome =
    viewport.w > 0 &&
    (Math.abs(viewport.zoom - home.zoom) > 0.25 ||
      Math.abs(viewport.lat - home.center[1]) > 0.005 ||
      Math.abs(unwrapLon(viewport.lng, home.center[0]) - home.center[0]) > 0.005);

  const visibleFlightArrows =
    viewport.w > 0
      ? viewport.projectedFlightArrows.filter((f) => f.x >= 12 && f.x <= mapW - 12 && f.y >= 12 && f.y <= mapH - 12)
      : [];

  const canSpread =
    open !== null &&
    open.together.length > 1 &&
    open.together.some((a, i) =>
      open.together.slice(i + 1).some((b) => haversineKm([a.lat, a.lon], [b.lat, b.lon]) > 0.05),
    );

  return (
    <div
      className={styles.wrap}
      data-vector-map
      onPointerEnter={() => {
        holdRef.current = true;
      }}
      onPointerLeave={() => {
        holdRef.current = false;
      }}
    >
      <div className={styles.stage} role="group" aria-label="Interactive vector street and terrain map of stops.">
        <div ref={containerRef} className={styles.mapCanvas} />
        <div ref={overlayRef} className={styles.overlay}>
          {viewport.w > 0 &&
          (chevrons.length > 0 || visibleFlightArrows.length > 0 || shown.some((d) => d.displaced)) ? (
            <svg className={styles.routeOverlay} viewBox={`0 0 ${mapW} ${mapH}`} aria-hidden="true">
              {visibleFlightArrows.map((f) => (
                <g
                  key={`flight-arrow-${f.id}`}
                  transform={`translate(${f.x.toFixed(1)} ${f.y.toFixed(1)}) rotate(${f.angleDeg.toFixed(1)})`}
                >
                  <path
                    className={styles.flightArrowHalo}
                    d="M 6 0 L 2 -1.2 L -2 -5.5 L -3.5 -5.5 L -1.2 -1.2 L -4.5 -1.2 L -6 -2.8 L -7 -2.8 L -5.8 0 L -7 2.8 L -6 2.8 L -4.5 1.2 L -1.2 1.2 L -3.5 5.5 L -2 5.5 L 2 1.2 Z"
                  />
                  <path
                    className={styles.flightArrow}
                    d="M 6 0 L 2 -1.2 L -2 -5.5 L -3.5 -5.5 L -1.2 -1.2 L -4.5 -1.2 L -6 -2.8 L -7 -2.8 L -5.8 0 L -7 2.8 L -6 2.8 L -4.5 1.2 L -1.2 1.2 L -3.5 5.5 L -2 5.5 L 2 1.2 Z"
                  />
                </g>
              ))}
              {chevrons.map((c, idx) => (
                <g
                  key={`chevron-${idx}`}
                  transform={`translate(${c.x.toFixed(1)} ${c.y.toFixed(1)}) rotate(${c.angleDeg.toFixed(1)})`}
                >
                  <path className={styles.chevronHalo} d="M -4.5 -4 L 3 0 L -4.5 4" />
                  <path className={styles.chevron} d="M -4.5 -4 L 3 0 L -4.5 4" />
                </g>
              ))}
              {shown.map((d) =>
                d.displaced ? (
                  <g key={`leader-${d.together[0]!.id}`}>
                    <line className={styles.leaderHalo} x1={d.anchorX} y1={d.anchorY} x2={d.x} y2={d.y} />
                    <line className={styles.leaderLine} x1={d.anchorX} y1={d.anchorY} x2={d.x} y2={d.y} />
                    <circle className={styles.anchorDot} cx={d.anchorX} cy={d.anchorY} r={3} />
                  </g>
                ) : null,
              )}
            </svg>
          ) : null}
          {viewport.w > 0 &&
            shown.map((d, ix) => {
              const leadStop = d.together[0]!;
              const isStayAnchor = d.group.length === 1 && Boolean(leadStop.stayAnchor);
              const size = d.r * 2;
              const fontSize = d.text.length > 3 ? 9 : d.text.length > 2 ? 9.5 : pr <= 10 ? 10.5 : pr > 12 ? 13 : 11;
              const placement = labelPlacements[ix]!;
              return (
                <button
                  key={leadStop.id}
                  type="button"
                  className={styles.pin}
                  style={{ left: d.x, top: d.y }}
                  data-hl={leadStop.id}
                  data-hl-also={
                    d.group.length > 1
                      ? d.together
                          .slice(1)
                          .map((s) => s.id)
                          .join(" ")
                      : undefined
                  }
                  data-lit={litId !== null && d.together.some((s) => s.id === litId) ? "" : undefined}
                  data-pin={leadStop.id}
                  data-stay-anchor={isStayAnchor ? "true" : undefined}
                  aria-label={
                    d.group.length > 1
                      ? `Stops ${d.group.join(", ")}, at nearly the same place`
                      : isStayAnchor
                        ? `Staying at ${leadStop.name}`
                        : `Stop ${leadStop.n}: ${leadStop.name}`
                  }
                  aria-haspopup={d.group.length > 1 ? "dialog" : undefined}
                  aria-expanded={d.group.length > 1 ? openLead === leadStop.id : undefined}
                  onClick={() => activate(d)}
                >
                  <span
                    className={cn(styles.dot, leadStop.need && styles.need, isStayAnchor && styles.stayDot)}
                    style={{ width: size, height: size, fontSize }}
                  >
                    {isStayAnchor ? <BedIcon /> : d.text}
                  </span>
                  {placement.visible ? (
                    <span className={styles.pinLabel} data-label-side={placement.side} aria-hidden="true">
                      {d.label}
                    </span>
                  ) : null}
                </button>
              );
            })}

          {open ? (
            <div
              ref={listRef}
              className={styles.stops}
              role="dialog"
              aria-label={`Stops ${open.group.join(", ")}, ${canSpread ? "nearby" : "at nearly the same place"}`}
              style={{
                left: Math.max(8, Math.min(open.x + open.r + 8, mapW - 288)),
                top: Math.max(8, Math.min(open.y - 18, mapH - 140)),
              }}
              onKeyDown={(e) => {
                if (e.key !== "Escape") return;
                e.preventDefault();
                e.stopPropagation();
                closeList(true);
              }}
              onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpenLead(null);
              }}
            >
              <div className={styles.stopsHeader}>
                <p className={styles.stopsHead}>
                  {canSpread ? `Nearby · ${open.group.length} stops` : `Same place · ${open.group.length} stops`}
                </p>
                {canSpread ? (
                  <button
                    type="button"
                    className={styles.clusterZoom}
                    data-cluster-zoom
                    onClick={() => {
                      tookOverRef.current = true;
                      const targets = open.together;
                      setOpenLead(null);
                      mapRef.current?.fitBounds(boundsOf(targets, medianLon), {
                        padding: fitPaddingForWidth(mapW),
                        maxZoom: 16,
                        duration: prefersReducedMotion() ? 0 : 450,
                      });
                    }}
                  >
                    Zoom in
                  </button>
                ) : null}
              </div>
              <ul>
                {open.together.map((s) => (
                  <li key={s.id}>
                    <button
                      type="button"
                      data-stay-anchor={s.stayAnchor ? "true" : undefined}
                      aria-label={s.stayAnchor ? `Staying at ${s.name}` : undefined}
                      onClick={() => {
                        closeList(true);
                        onPin(s.id);
                      }}
                    >
                      {s.stayAnchor ? (
                        <span className={styles.stayBadge} aria-hidden="true">
                          <BedIcon />
                        </span>
                      ) : (
                        <StopNumber n={s.n} need={s.need} />
                      )}
                      <span>{s.name}</span>
                      <span className={styles.stopsDay}>{s.stayAnchor ? "Staying here" : s.dayLabel}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {viewport.w > 0 &&
            pointers.map((ptr) => (
              <button
                key={ptr.first.id}
                type="button"
                className={styles.away}
                data-hl={ptr.first.id}
                data-hl-also={
                  ptr.group.length > 1
                    ? ptr.group
                        .slice(1)
                        .map((s) => s.id)
                        .join(" ")
                    : undefined
                }
                style={{ left: ptr.left, top: ptr.top }}
                aria-label={`${ptr.group.length > 1 ? `Stops ${ptr.group.map((s) => s.n).join(", ")}` : `Stop ${ptr.first.n}: ${ptr.first.name}`}, ${ptr.dist} to the ${compass(ptr.angle)}, beyond this map`}
                onClick={() => onPin(ptr.first.id)}
              >
                <span
                  className={styles.awayArrow}
                  style={{ transform: `rotate(${Math.round(ptr.angle)}deg)` }}
                  aria-hidden="true"
                >
                  →
                </span>
                <span>{ptr.text}</span>
                <span className={styles.awayKm}>{ptr.dist}</span>
              </button>
            ))}
        </div>

        <div className={styles.controls}>
          <span className={styles.zoom}>
            <button
              type="button"
              aria-label="Zoom in on the map"
              disabled={viewport.zoom >= MAX_ZOOM - 0.05}
              onClick={() => {
                tookOverRef.current = true;
                mapRef.current?.zoomIn({ duration: prefersReducedMotion() ? 0 : 220 });
              }}
            >
              +
            </button>
            <button
              type="button"
              aria-label="Zoom out on the map"
              disabled={viewport.zoom <= MIN_ZOOM + 0.05}
              onClick={() => {
                tookOverRef.current = true;
                mapRef.current?.zoomOut({ duration: prefersReducedMotion() ? 0 : 220 });
              }}
            >
              −
            </button>
          </span>
          <span className={styles.scale}>
            <i style={{ width: Math.max(8, pick / mpx) }} />
            <span className="mono">{pick >= 1000 ? `${pick / 1000} km` : `${pick} m`}</span>
          </span>
          <svg className={styles.north} viewBox="0 0 22 40" aria-hidden="true">
            <path
              d="M11 30V6M5 13l6-8 6 8"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <text x="11" y="40" textAnchor="middle" fontFamily="var(--font-data)" fontSize="10" fill="currentColor">
              N
            </text>
          </svg>
          {movedFromHome ? (
            <button
              className={cn("mono", styles.reset)}
              type="button"
              onClick={() => {
                tookOverRef.current = false;
                mapRef.current?.flyTo({
                  center: home.center,
                  zoom: home.zoom,
                  duration: prefersReducedMotion() ? 0 : 450,
                  essential: true,
                });
              }}
            >
              Reset view
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
