"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { LngLat, type Map as MapLibreMap, type MapLibreEvent } from "maplibre-gl";
import type { Stop } from "@/features/trips/trip-days";
import { BedIcon } from "@/components/ui/Icon/icons";
import { cx as cn } from "@/lib/cx";
import { focusSoon, prefersReducedMotion } from "@/lib/dom";
import {
  hasMovedFromHome,
  mountMapLibreMap,
  setGeoJsonSource,
  unwrapLine,
  unwrapLon,
  useLatestRef,
} from "@/lib/use-maplibre";
import { haversineKm } from "@/shared/map-links";
import { framedStops, projectionFor } from "../DayMap/framing";
import type { MapFocusStore } from "../map-focus";
import type { VectorFlightArc } from "../map-legs";
import {
  AwayPointers,
  buildAwayPointers,
  ClusterPopover,
  MapControls,
  MapEmptyState,
  pickScaleLength,
  pinMeta,
  useDismissOpenCluster,
} from "../MapChrome";
import {
  buildRouteRuns,
  clusterPins,
  computePolylineChevrons,
  computeRouteChevrons,
  fitPaddingForWidth,
  layoutDayPins,
  placePinLabels,
  type ClusteredPin,
  type DayPin,
} from "./pin-layout";
import styles from "./VectorDayMap.module.css";

const [MIN_ZOOM, MAX_ZOOM, SINGLE_STOP_ZOOM, FIT_MAX_ZOOM, FOCUS_STOP_ZOOM] = [1.5, 17.5, 12.8, 13.8, 13.8];
const [DWELL_MS, SWITCH_MS, LEAVE_MS] = [200, 120, 320];
const FLIGHT_ARROW_PATH =
  "M 6 0 L 2 -1.2 L -2 -5.5 L -3.5 -5.5 L -1.2 -1.2 L -4.5 -1.2 L -6 -2.8 L -7 -2.8 L -5.8 0 L -7 2.8 L -6 2.8 L -4.5 1.2 L -1.2 1.2 L -3.5 5.5 L -2 5.5 L 2 1.2 Z";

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
  for (const arc of flightArcs ?? []) {
    for (const seg of arc.segments) {
      if (seg.length < 2) continue;
      features.push({
        type: "Feature",
        properties: { id: arc.id, depCode: arc.depCode, arrCode: arc.arrCode },
        geometry: { type: "LineString", coordinates: unwrapLine(seg, medianLon) },
      });
    }
  }
  return { type: "FeatureCollection", features };
}

export type VectorRouteLeg = {
  legIndex: number;
  day: string;
  coordinates: Array<[number, number]>;
  interDay?: boolean;
};

function buildRouteGeoJson(
  stops: readonly Stop[],
  routeLegs: readonly VectorRouteLeg[] | undefined,
  litLeg: number | null,
): GeoJSON.FeatureCollection<GeoJSON.LineString> {
  const features: GeoJSON.Feature<GeoJSON.LineString>[] = [];
  if (routeLegs?.length) {
    for (const leg of routeLegs) {
      if (leg.coordinates.length < 2) continue;
      features.push({
        type: "Feature",
        properties: {
          day: leg.day,
          legIndex: leg.legIndex,
          highlighted: litLeg === leg.legIndex,
          dimmed: litLeg !== null && litLeg !== leg.legIndex,
          interDay: Boolean(leg.interDay),
        },
        geometry: { type: "LineString", coordinates: unwrapLine(leg.coordinates) },
      });
    }
  } else {
    for (const run of buildRouteRuns(stops)) {
      const coords = unwrapLine(run.map((s) => [s.lon, s.lat]));
      features.push({
        type: "Feature",
        properties: { day: run[0]!.day, legIndex: -1, highlighted: false, dimmed: false, interDay: false },
        geometry: { type: "LineString", coordinates: coords },
      });
    }
  }
  return { type: "FeatureCollection", features };
}

type HomeCamera = { center: [number, number]; zoom: number };

function initialCameraFor(
  map: MapLibreMap,
  stops: readonly Stop[],
  coreIndices: readonly number[],
  medianLon: number,
  width: number,
): HomeCamera {
  const pick = (coreIndices.length ? coreIndices : stops.map((_, i) => i)).map((i) => stops[i]!);
  if (!pick.length) return { center: [0, 20], zoom: 2 };
  if (pick.length === 1) return { center: [pick[0]!.lon, pick[0]!.lat], zoom: SINGLE_STOP_ZOOM };
  const [sw, ne] = boundsOf(pick, medianLon);
  if (sw[0] === ne[0] && sw[1] === ne[1]) return { center: sw, zoom: SINGLE_STOP_ZOOM };
  const cam = map.cameraForBounds([sw, ne], { padding: fitPaddingForWidth(width), maxZoom: FIT_MAX_ZOOM });
  if (!cam?.center) return { center: [medianLon, pick[0]!.lat], zoom: SINGLE_STOP_ZOOM };
  const c = LngLat.convert(cam.center);
  return { center: [c.lng, c.lat], zoom: Math.max(MIN_ZOOM, Math.min(FIT_MAX_ZOOM, cam.zoom ?? SINGLE_STOP_ZOOM)) };
}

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
  const homeRef = useRef<HomeCamera>({ center: [0, 0], zoom: SINGLE_STOP_ZOOM });
  const holdRef = useRef(false);
  const tookOverRef = useRef(false);
  const focusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const leaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastMovedAtRef = useRef(0);
  const mountedLayoutKeyRef = useRef<string | null>(null);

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

  const r = {
    stops: useLatestRef(stops),
    legs: useLatestRef(routeLegs),
    arcs: useLatestRef(flightArcs),
    core: useLatestRef(coreIndices),
    median: useLatestRef(medianLon),
    routeGeo: useLatestRef(routeGeoJson),
    flightGeo: useLatestRef(flightArcGeoJson),
    onTileFailed: useLatestRef(onTileFailed),
  };

  const [viewport, setViewport] = useState({
    w: 0,
    h: 0,
    zoom: SINGLE_STOP_ZOOM,
    lat: 0,
    lng: 0,
    home: { center: [0, 0], zoom: SINGLE_STOP_ZOOM } as HomeCamera,
    projected: [] as Array<{ s: Stop; x: number; y: number }>,
    projectedLegs: [] as Array<{ legIndex: number; points: Array<{ x: number; y: number }> }>,
    projectedFlightArrows: [] as Array<{ id: string; x: number; y: number; angleDeg: number }>,
  });
  const [openLead, setOpenLead] = useState<string | null>(null);
  const [prevLayoutKey, setPrevLayoutKey] = useState(stopsLayoutKey);
  if (stopsLayoutKey !== prevLayoutKey) {
    setPrevLayoutKey(stopsLayoutKey);
    if (openLead !== null) setOpenLead(null);
  }

  const syncViewport = useCallback(() => {
    const [map, el] = [mapRef.current, containerRef.current];
    if (!map || !el) return;
    const [rect, center, med] = [el.getBoundingClientRect(), map.getCenter(), r.median.current];
    const project = (lon: number, lat: number) => {
      const pt = map.project([unwrapLon(lon, med), lat]);
      return { x: pt.x, y: pt.y };
    };
    setViewport({
      w: rect.width,
      h: rect.height,
      zoom: map.getZoom(),
      lat: center.lat,
      lng: center.lng,
      home: homeRef.current,
      projected: r.stops.current.map((s) => ({ s, ...project(s.lon, s.lat) })),
      projectedLegs: (r.legs.current ?? []).map((leg) => ({
        legIndex: leg.legIndex,
        points: leg.coordinates.map(([lon, lat]) => project(lon, lat)),
      })),
      projectedFlightArrows: (r.arcs.current ?? []).map((arc) => {
        const [u0, la0] = [unwrapLon(arc.arrowSegment[0][0], med), arc.arrowSegment[0][1]];
        const [aPt, bPt] = [
          map.project([u0, la0]),
          map.project([unwrapLon(arc.arrowSegment[1][0], u0), arc.arrowSegment[1][1]]),
        ];
        return {
          id: arc.id,
          x: (aPt.x + bPt.x) / 2,
          y: (aPt.y + bPt.y) / 2,
          angleDeg: (Math.atan2(bPt.y - aPt.y, bPt.x - aPt.x) * 180) / Math.PI,
        };
      }),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!containerRef.current) return;
    let lastW = containerRef.current.getBoundingClientRect().width || 400;
    let lastH = containerRef.current.getBoundingClientRect().height;
    const mounted = mountMapLibreMap({
      container: containerRef.current,
      vectorTileUrl,
      vectorGlyphsUrl,
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM,
      initCamera: (map, width) =>
        (homeRef.current = initialCameraFor(map, r.stops.current, r.core.current, r.median.current, width)),
      onSyncSources: (map) => {
        setGeoJsonSource(map, "route", r.routeGeo.current);
        setGeoJsonSource(map, "flight-arc", r.flightGeo.current);
      },
      onViewport: syncViewport,
      onResize: (map, w) => {
        if (w <= 0) {
          lastW = 0;
          return;
        }
        const h = map.getContainer().clientHeight;
        if (!tookOverRef.current && (Math.abs(w - lastW) > 12 || Math.abs(h - lastH) > 12)) {
          [lastW, lastH] = [w, h];
          const next = initialCameraFor(map, r.stops.current, r.core.current, r.median.current, w);
          homeRef.current = next;
          map.jumpTo({ center: next.center, zoom: next.zoom });
        }
      },
      onTileFailed: () => r.onTileFailed.current?.(),
      onMount: (map) => {
        mapRef.current = map;
        map.on("movestart", (e: MapLibreEvent<MouseEvent | TouchEvent | WheelEvent | undefined>) => {
          if (e.originalEvent) {
            tookOverRef.current = true;
            setOpenLead(null);
          }
        });
        return () => {
          mountedLayoutKeyRef.current = null;
          mapRef.current = null;
        };
      },
    });
    return mounted.cleanup;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vectorTileUrl, vectorGlyphsUrl, syncViewport]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    setGeoJsonSource(map, "route", routeGeoJson);
    setGeoJsonSource(map, "flight-arc", flightArcGeoJson);
    const raf = requestAnimationFrame(syncViewport);
    return () => cancelAnimationFrame(raf);
  }, [routeGeoJson, routeLegs, flightArcGeoJson, flightArcs, syncViewport]);

  useEffect(() => {
    const [map, el] = [mapRef.current, containerRef.current];
    if (!map || !el) return;
    if (!hasStops) {
      mountedLayoutKeyRef.current = "";
      return;
    }
    if (mountedLayoutKeyRef.current === null || mountedLayoutKeyRef.current === stopsLayoutKey) {
      mountedLayoutKeyRef.current = stopsLayoutKey;
      return;
    }
    mountedLayoutKeyRef.current = stopsLayoutKey;
    tookOverRef.current = false;
    setGeoJsonSource(map, "route", routeGeoJson);
    setGeoJsonSource(map, "flight-arc", flightArcGeoJson);
    map.resize();
    const nextHome = initialCameraFor(map, stops, coreIndices, medianLon, el.getBoundingClientRect().width || 400);
    homeRef.current = nextHome;
    const duration = prefersReducedMotion() ? 0 : 380;
    if (duration === 0) map.jumpTo({ center: nextHome.center, zoom: nextHome.zoom });
    else map.easeTo({ center: nextHome.center, zoom: nextHome.zoom, duration, essential: true });
    const raf = requestAnimationFrame(syncViewport);
    return () => cancelAnimationFrame(raf);
  }, [hasStops, stopsLayoutKey, stops, coreIndices, medianLon, routeGeoJson, flightArcGeoJson, syncViewport]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !stops.length) return;
    const clear = () => {
      if (focusTimerRef.current) clearTimeout(focusTimerRef.current);
      if (leaveTimerRef.current) clearTimeout(leaveTimerRef.current);
      focusTimerRef.current = leaveTimerRef.current = null;
    };
    const runFocus = () => {
      clear();
      const target = focus.get();
      if (!target) {
        if (holdRef.current || tookOverRef.current) return;
        leaveTimerRef.current = setTimeout(() => {
          const m = mapRef.current;
          if (!m || holdRef.current || tookOverRef.current) return;
          const relaxed = Math.max(homeRef.current.zoom, m.getZoom() - 1.1);
          if (m.getZoom() - relaxed >= 0.15) m.easeTo({ zoom: relaxed, duration: prefersReducedMotion() ? 0 : 420 });
        }, LEAVE_MS);
        return;
      }
      tookOverRef.current = false;
      focusTimerRef.current = setTimeout(
        () => {
          const m = mapRef.current;
          const rect = containerRef.current?.getBoundingClientRect();
          if (
            !m ||
            tookOverRef.current ||
            !rect ||
            rect.width <= 0 ||
            rect.bottom <= 0 ||
            rect.top >= window.innerHeight
          )
            return;
          const duration = prefersReducedMotion() ? 0 : 650;
          if (target.kind === "event") {
            const stop = stops.find((s) => s.id === target.id);
            if (!stop || !coreIdSet.has(stop.id)) return;
            lastMovedAtRef.current = Date.now();
            m.flyTo({
              center: [stop.lon, stop.lat],
              zoom: Math.min(14.8, Math.max(m.getZoom(), FOCUS_STOP_ZOOM)),
              duration,
              essential: true,
            });
            return;
          }
          const dayStops = stops.filter((s) => s.day === target.day && coreIdSet.has(s.id));
          if (!dayStops.length) return;
          lastMovedAtRef.current = Date.now();
          if (dayStops.length === 1)
            m.flyTo({
              center: [dayStops[0]!.lon, dayStops[0]!.lat],
              zoom: Math.min(14, Math.max(m.getZoom(), SINGLE_STOP_ZOOM)),
              duration,
              essential: true,
            });
          else
            m.fitBounds(boundsOf(dayStops, medianLon), {
              padding: fitPaddingForWidth(rect.width),
              maxZoom: FIT_MAX_ZOOM,
              duration,
            });
        },
        Date.now() - lastMovedAtRef.current < 400 ? SWITCH_MS : DWELL_MS,
      );
    };
    const unsub = focus.subscribe(runFocus);
    return () => {
      unsub();
      clear();
    };
  }, [focus, stops, coreIdSet, medianLon]);

  useDismissOpenCluster(openLead, listRef, setOpenLead);

  const [mapW, mapH] = [viewport.w || 400, viewport.h || 340];
  const projected =
    viewport.projected.length === stops.length
      ? viewport.projected
      : stops.map((s) => ({ s, x: mapW / 2, y: mapH / 2 }));
  const onMap = (q: { x: number; y: number }) => q.x >= -16 && q.x <= mapW + 16 && q.y >= -16 && q.y <= mapH + 16;
  const [pts, away, pr] = [
    projected.filter(onMap),
    projected.filter((q) => !onMap(q)),
    isSingleDay ? 10 : stops.length > 5 ? 11 : 14,
  ];

  const shown: DayPin[] = isSingleDay
    ? layoutDayPins(pts, pr, mapW, mapH)
    : clusterPins(pts, pr, mapW).map((p) => ({ ...p, anchorX: p.x, anchorY: p.y, displaced: false }));

  const projectedById = new Map(projected.map((p) => [p.s.id, { x: p.x, y: p.y }]));
  const projectedRuns = buildRouteRuns(stops).map((run) =>
    run.map((s) => projectedById.get(s.id)).filter((pt): pt is { x: number; y: number } => Boolean(pt)),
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

  const pointers = buildAwayPointers(away, pts.length ? pts : projected, mapW, mapH, true);

  const labelPlacements = placePinLabels(
    shown,
    mapW,
    mapH,
    pointers.map((p) => ({ x: p.left - p.half, y: p.top - 14, w: p.half * 2, h: 28 })),
  );
  const open = shown.find((d) => d.together[0]!.id === openLead && d.group.length > 1) ?? null;

  const closeList = (refocus: boolean) => {
    const leadId = openLead;
    setOpenLead(null);
    if (refocus && leadId)
      focusSoon(() => overlayRef.current?.querySelector<HTMLButtonElement>(`[data-pin="${CSS.escape(leadId)}"]`));
  };
  const activate = (d: ClusteredPin) => {
    const leadId = d.together[0]!.id;
    if (d.group.length < 2) return onPin(leadId);
    const opening = openLead !== leadId;
    setOpenLead(opening ? leadId : null);
    if (opening) focusSoon(() => listRef.current?.querySelector<HTMLButtonElement>("button"));
  };

  const mpx = (40075016.686 * Math.cos((viewport.lat * Math.PI) / 180)) / (512 * Math.pow(2, viewport.zoom));
  const pick = pickScaleLength(mpx);

  const home = viewport.home;
  const movedFromHome = hasMovedFromHome(viewport.w, viewport.lng, viewport.lat, viewport.zoom, home);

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
  const dur = (ms: number) => (prefersReducedMotion() ? 0 : ms);

  return (
    <div
      className={styles.wrap}
      data-day-map
      data-vector-map
      onPointerEnter={() => {
        holdRef.current = true;
      }}
      onPointerLeave={() => {
        holdRef.current = false;
      }}
    >
      {!stops.length ? <MapEmptyState /> : null}
      <div
        className={styles.stage}
        hidden={!stops.length}
        role="group"
        aria-label="Interactive vector street and terrain map of stops."
      >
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
                  <path className={styles.flightArrowHalo} d={FLIGHT_ARROW_PATH} />
                  <path className={styles.flightArrow} d={FLIGHT_ARROW_PATH} />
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
              const { lead, isStay, alsoIds, label } = pinMeta(d);
              const size = d.r * 2;
              const fontSize = d.text.length > 3 ? 9 : d.text.length > 2 ? 9.5 : pr <= 10 ? 10.5 : pr > 12 ? 13 : 11;
              const placement = labelPlacements[ix]!;
              return (
                <button
                  key={lead.id}
                  type="button"
                  className={styles.pin}
                  style={{
                    transform: `translate3d(${d.x.toFixed(1)}px, ${d.y.toFixed(1)}px, 0) translate(-50%, -50%)`,
                  }}
                  data-hl={lead.id}
                  data-hl-also={alsoIds}
                  data-lit={litId !== null && d.together.some((s) => s.id === litId) ? "" : undefined}
                  data-pin={lead.id}
                  data-stay-anchor={isStay ? "true" : undefined}
                  aria-label={label}
                  aria-haspopup={d.group.length > 1 ? "dialog" : undefined}
                  aria-expanded={d.group.length > 1 ? openLead === lead.id : undefined}
                  onClick={() => activate(d)}
                >
                  <span
                    className={cn(styles.dot, lead.need && styles.need, isStay && styles.stayDot)}
                    style={{ width: size, height: size, fontSize }}
                  >
                    {isStay ? <BedIcon /> : d.text}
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
            <ClusterPopover
              open={open}
              left={Math.max(8, Math.min(open.x + open.r + 8, mapW - 288))}
              top={Math.max(8, Math.min(open.y - 18, mapH - 140))}
              heading={`${canSpread ? "Nearby" : "Same place"} · ${open.group.length} stops`}
              ariaNote={canSpread ? "nearby" : "at nearly the same place"}
              headerAction={
                canSpread && viewport.zoom < 15.8 ? (
                  <button
                    type="button"
                    className={styles.clusterZoom}
                    data-cluster-zoom
                    onClick={() => {
                      tookOverRef.current = true;
                      const targets = open.together;
                      closeList(true);
                      mapRef.current?.fitBounds(boundsOf(targets, medianLon), {
                        padding: fitPaddingForWidth(mapW),
                        maxZoom: 16,
                        duration: dur(450),
                      });
                    }}
                  >
                    Zoom in
                  </button>
                ) : undefined
              }
              listRef={listRef}
              onCloseList={closeList}
              onClearOpen={() => setOpenLead(null)}
              onPin={onPin}
            />
          ) : null}

          {viewport.w > 0 ? <AwayPointers pointers={pointers} onPin={onPin} /> : null}
        </div>

        <MapControls
          disableZoomIn={viewport.zoom >= MAX_ZOOM - 0.05}
          disableZoomOut={viewport.zoom <= MIN_ZOOM + 0.05}
          onZoomIn={() => {
            tookOverRef.current = true;
            mapRef.current?.zoomIn({ duration: dur(220) });
          }}
          onZoomOut={() => {
            tookOverRef.current = true;
            mapRef.current?.zoomOut({ duration: dur(220) });
          }}
          scaleMeters={pick}
          mpx={mpx}
          showReset={movedFromHome}
          onReset={() => {
            tookOverRef.current = false;
            mapRef.current?.flyTo({ center: home.center, zoom: home.zoom, duration: dur(450), essential: true });
          }}
        />
      </div>
    </div>
  );
}
