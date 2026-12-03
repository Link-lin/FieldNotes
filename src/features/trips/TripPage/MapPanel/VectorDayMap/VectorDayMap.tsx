"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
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
import { StopNumber } from "@/features/trips/StopNumber/StopNumber";
import { cx as cn } from "@/lib/cx";
import { haversineKm } from "@/shared/map-links";
import { parseTheme, type Theme } from "@/shared/theme";
import { prefersReducedMotion } from "../../day-motion";
import { DayMap } from "../DayMap/DayMap";
import { compass, edgePointers, framedStops, projectionFor } from "../DayMap/framing";
import type { MapFocusStore } from "../map-focus";
import { km } from "../StopList/StopList";
import { buildThemeMapStyle, vectorMapTransformRequest } from "./mapStyles";
import styles from "./VectorDayMap.module.css";

const MIN_ZOOM = 1.5;
const MAX_ZOOM = 17.5;
const SINGLE_STOP_ZOOM = 12.8;
const FIT_MAX_ZOOM = 13.8;
const FOCUS_STOP_ZOOM = 13.8;
const SAME_VENUE_KM = 0.15;
const DWELL_MS = 200;
const SWITCH_MS = 120;
const LEAVE_MS = 320;
const NICE = [
  10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000, 500000, 1000000, 2000000, 5000000,
];

const short = (s: string, n = 22) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const farKm = (v: number) => (v >= 1000 ? `${Math.round(v).toLocaleString("en-US")} km` : km(v));

function readActiveTheme(): Theme {
  if (typeof document === "undefined") return "instrument";
  return parseTheme(document.documentElement.getAttribute("data-theme")) ?? "instrument";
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

function unwrapLon(lon: number, refLon: number): number {
  let d = lon - refLon;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return refLon + d;
}

function buildRouteGeoJson(stops: readonly Stop[]): GeoJSON.FeatureCollection<GeoJSON.LineString> {
  const features: GeoJSON.Feature<GeoJSON.LineString>[] = [];
  let run: Stop[] = [];
  const flush = () => {
    if (run.length < 2) return;
    const coords: [number, number][] = [];
    let prevLon = run[0]!.lon;
    for (const s of run) {
      const lon = unwrapLon(s.lon, prevLon);
      coords.push([lon, s.lat]);
      prevLon = lon;
    }
    features.push({
      type: "Feature",
      properties: { day: run[0]!.day },
      geometry: { type: "LineString", coordinates: coords },
    });
  };
  for (const s of stops) {
    if (s.flight) {
      flush();
      run = [];
      continue;
    }
    if (run.length && run[run.length - 1]!.day !== s.day) {
      flush();
      run = [];
    }
    run.push(s);
  }
  flush();
  return { type: "FeatureCollection", features };
}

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

type HomeCamera = { center: [number, number]; zoom: number };

function initialCameraFor(
  map: MapLibreMap,
  stops: readonly Stop[],
  coreIndices: readonly number[],
  medianLon: number,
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
    padding: { top: 44, right: 44, bottom: 44, left: 56 },
    maxZoom: FIT_MAX_ZOOM,
  });
  if (!cam || !cam.center) return { center: [medianLon, lats[0]!], zoom: SINGLE_STOP_ZOOM };
  const c = LngLat.convert(cam.center);
  return { center: [c.lng, c.lat], zoom: Math.max(MIN_ZOOM, Math.min(FIT_MAX_ZOOM, cam.zoom ?? SINGLE_STOP_ZOOM)) };
}

/**
 * Interactive MapLibre GL vector day map (MAP-3 to MAP-5, ATLAS-7) with Paper, Instrument, and Archipelago
 * stylesheets, custom numbered markers, cluster dialog, far-stop edge pointers, timeline hover fly-to,
 * and automatic fallback to the upgraded bundled SVG `DayMap` offline or without WebGL.
 */
export function VectorDayMap({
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
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);

  const online = useSyncExternalStore(subscribeOnline, getOnlineSnapshot, () => true);
  const [webglReady] = useState(() => canUseWebGL());
  const [tileFailed, setTileFailed] = useState(false);
  const hasLoadedTileRef = useRef(false);
  const useFallback = !online || !webglReady || tileFailed;

  useEffect(() => {
    onModeChange?.(useFallback ? "outline" : "vector");
  }, [useFallback, onModeChange]);

  const focused = useSyncExternalStore(focus.subscribe, focus.get, () => null);
  const litId = focused?.kind === "event" ? focused.id : null;

  const coreIndices = useMemo(() => framedStops(stops), [stops]);
  const coreIdSet = useMemo(() => new Set(coreIndices.map((i) => stops[i]!.id)), [coreIndices, stops]);
  const medianLon = useMemo(() => projectionFor(stops, coreIndices).medianLon, [stops, coreIndices]);
  const routeGeoJson = useMemo(() => buildRouteGeoJson(stops), [stops]);
  const stopsRef = useRef(stops);
  const coreIndicesRef = useRef(coreIndices);
  const medianLonRef = useRef(medianLon);
  const routeGeoJsonRef = useRef(routeGeoJson);
  const stopsLayoutKey = useMemo(
    () => stops.map((s) => `${s.id}:${s.lat}:${s.lon}:${s.day}:${s.flight ? 1 : 0}`).join("|"),
    [stops],
  );
  useEffect(() => {
    stopsRef.current = stops;
    coreIndicesRef.current = coreIndices;
    medianLonRef.current = medianLon;
    routeGeoJsonRef.current = routeGeoJson;
  }, [stops, coreIndices, medianLon, routeGeoJson]);

  const [viewport, setViewport] = useState<{
    w: number;
    h: number;
    zoom: number;
    lat: number;
    lng: number;
    home: HomeCamera;
    projected: Array<{ s: Stop; x: number; y: number }>;
  }>({
    w: 0,
    h: 0,
    zoom: SINGLE_STOP_ZOOM,
    lat: 0,
    lng: 0,
    home: { center: [0, 0], zoom: SINGLE_STOP_ZOOM },
    projected: [],
  });
  const [openLead, setOpenLead] = useState<string | null>(null);
  const homeRef = useRef<HomeCamera>({ center: [0, 0], zoom: SINGLE_STOP_ZOOM });
  const holdRef = useRef(false);
  const tookOverRef = useRef(false);
  const focusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const leaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastMovedAtRef = useRef(0);

  // Initialize MapLibre instance when vector mode is active and stops exist.
  useEffect(() => {
    if (useFallback || !stopsLayoutKey) return;
    const el = containerRef.current;
    if (!el) return;

    const curStops = stopsRef.current;
    const curCore = coreIndicesRef.current;
    const curMedian = medianLonRef.current;

    hasLoadedTileRef.current = false;
    setWorkerUrl(new URL("maplibre-gl/dist/maplibre-gl-worker.mjs", import.meta.url).toString());
    const theme = readActiveTheme();
    const map = new MapLibreMap({
      container: el,
      style: buildThemeMapStyle(theme),
      transformRequest: vectorMapTransformRequest,
      attributionControl: false,
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM,
    });
    mapRef.current = map;

    const home = initialCameraFor(map, curStops, curCore, curMedian);
    homeRef.current = home;
    map.jumpTo({ center: home.center, zoom: home.zoom });

    const syncRoute = () => {
      const src = map.getSource("route") as GeoJSONSource | undefined;
      if (src) src.setData(routeGeoJsonRef.current);
    };

    const syncViewport = () => {
      const rect = el.getBoundingClientRect();
      const center = map.getCenter();
      const projected = stopsRef.current.map((s) => {
        const pt = map.project([unwrapLon(s.lon, medianLonRef.current), s.lat]);
        return { s, x: pt.x, y: pt.y };
      });
      setViewport({
        w: rect.width,
        h: rect.height,
        zoom: map.getZoom(),
        lat: center.lat,
        lng: center.lng,
        home,
        projected,
      });
    };

    map.on("style.load", syncRoute);
    map.on("load", () => {
      syncRoute();
      syncViewport();
    });
    map.on("sourcedata", (e: MapSourceDataEvent) => {
      if (e.sourceId === "openmaptiles" && e.isSourceLoaded) {
        hasLoadedTileRef.current = true;
      }
    });
    map.on("error", (e: ErrorEvent & { sourceId?: string }) => {
      // Fall back cleanly if the vector source fails before loading any tiles.
      const sourceId = e.sourceId;
      if (!hasLoadedTileRef.current && (!sourceId || sourceId === "openmaptiles")) {
        setTileFailed(true);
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

    const ro = new ResizeObserver(() => {
      map.resize();
      syncViewport();
    });
    ro.observe(el);

    const observer = new MutationObserver(() => {
      const nextTheme = readActiveTheme();
      map.setStyle(buildThemeMapStyle(nextTheme));
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

    syncViewport();

    return () => {
      observer.disconnect();
      ro.disconnect();
      mapRef.current = null;
      map.remove();
    };
  }, [useFallback, stopsLayoutKey]);

  // Camera director for timeline / stop-list / day-tab hover & keyboard focus (MAP-5).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || useFallback || !stops.length) return;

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
        const lons = dayStops.map((s) => unwrapLon(s.lon, medianLon));
        const lats = dayStops.map((s) => s.lat);
        m.fitBounds(
          [
            [Math.min(...lons), Math.min(...lats)],
            [Math.max(...lons), Math.max(...lats)],
          ],
          { padding: { top: 44, right: 44, bottom: 44, left: 56 }, maxZoom: FIT_MAX_ZOOM, duration },
        );
      }, delay);
    };

    const unsub = focus.subscribe(runFocus);
    return () => {
      unsub();
      clearTimers();
    };
  }, [focus, useFallback, stops, coreIdSet, medianLon]);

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

  if (useFallback) {
    return <DayMap stops={stops} focus={focus} onPin={onPin} />;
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
  const pr = stops.length > 5 ? 11 : 14;

  // Merge pins closer than 14 screen pixels.
  const lead: number[] = [];
  const members = new Map<number, number[]>();
  pts.forEach((a, i) => {
    lead[i] = i;
    for (let j = 0; j < i; j++) {
      if (lead[j] === j && Math.hypot(a.x - pts[j]!.x, a.y - pts[j]!.y) < 14) {
        lead[i] = j;
        members.set(j, [...(members.get(j) ?? []), i]);
        break;
      }
    }
  });

  const shown = pts
    .map((p, i) => ({ p, i }))
    .filter(({ i }) => lead[i] === i)
    .map(({ p, i }) => {
      const together = [i, ...(members.get(i) ?? [])].map((g) => pts[g]!.s);
      const group = together.map((s) => s.n);
      const joined = group.join("·");
      const text =
        group.length > 1 ? (joined.length <= 5 ? joined : `${group[0]}+${group.length - 1}`) : String(group[0]);
      const r = group.length > 1 ? pr + (text.length > 2 ? 7 : 3) : pr;
      const label = group.length > 1 ? `Stops ${group.join(", ")}` : short(p.s.name);
      return { p, i, group, together, text, r, label, right: p.x < mapW * 0.62 };
    });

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
    return {
      ...ptr,
      group,
      first,
      text,
      dist,
      half,
      left: Math.max(half + 4, Math.min(mapW - half - 4, ptr.x)),
      top: Math.max(16, Math.min(mapH - 16, ptr.y)),
    };
  });

  // Collision-avoidant pin labels.
  const placed: Array<{ x: number; y: number; w: number; h: number }> = [
    ...pointers.map((ptr) => ({ x: ptr.left - ptr.half, y: ptr.top - 12, w: ptr.half * 2, h: 24 })),
    { x: 0, y: 0, w: 56, h: 92 }, // zoom controls keep-out
    { x: mapW - 52, y: 0, w: 52, h: 60 }, // north arrow keep-out
  ];
  const circles = shown.map((d) => ({ x: d.p.x, y: d.p.y, r: d.r + 2 }));
  const labelOn = shown.map((d, ix) => {
    const c = circles[ix]!;
    const w = d.label.length * 6.8 + 10;
    const h = 18;
    const off = d.r + 6;
    const bx = d.right ? c.x + off : c.x - off - w;
    const by = c.y - 9;
    if (bx < 6 || bx + w > mapW - 6 || by < 6 || by + h > mapH - 36) return false;
    let ok = !placed.some((q) => bx < q.x + q.w && bx + w > q.x && by < q.y + q.h && by + h > q.y);
    if (ok) {
      ok = !circles.some(
        (q, j) => j !== ix && bx < q.x + q.r && bx + w > q.x - q.r && by < q.y + q.r && by + h > q.y - q.r,
      );
    }
    if (ok) placed.push({ x: bx, y: by, w, h });
    return ok;
  });

  const open = shown.find((d) => d.p.s.id === openLead && d.group.length > 1) ?? null;

  function closeList(refocus: boolean) {
    const leadId = openLead;
    setOpenLead(null);
    if (refocus && leadId) {
      requestAnimationFrame(() =>
        overlayRef.current?.querySelector<HTMLButtonElement>(`[data-pin="${CSS.escape(leadId)}"]`)?.focus(),
      );
    }
  }

  function activate(d: (typeof shown)[number]) {
    if (d.group.length < 2) {
      onPin(d.p.s.id);
      return;
    }
    const apart = d.together.some((a) =>
      d.together.some((b) => haversineKm([a.lat, a.lon], [b.lat, b.lon]) > SAME_VENUE_KM),
    );
    if (apart && mapRef.current) {
      setOpenLead(null);
      const lons = d.together.map((s) => unwrapLon(s.lon, medianLon));
      const lats = d.together.map((s) => s.lat);
      mapRef.current.fitBounds(
        [
          [Math.min(...lons), Math.min(...lats)],
          [Math.max(...lons), Math.max(...lats)],
        ],
        {
          padding: 56,
          maxZoom: MAX_ZOOM - 1,
          duration: prefersReducedMotion() ? 0 : 450,
        },
      );
      return;
    }
    const opening = openLead !== d.p.s.id;
    setOpenLead(opening ? d.p.s.id : null);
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
            shown.map((d, ix) => {
              const size = d.r * 2;
              const fontSize = d.text.length > 2 ? 10 : pr > 12 ? 13 : 11;
              return (
                <button
                  key={d.p.s.id}
                  type="button"
                  className={styles.pin}
                  style={{ left: d.p.x, top: d.p.y }}
                  data-hl={d.p.s.id}
                  data-hl-also={
                    d.group.length > 1
                      ? d.together
                          .slice(1)
                          .map((s) => s.id)
                          .join(" ")
                      : undefined
                  }
                  data-lit={litId !== null && d.together.some((s) => s.id === litId) ? "" : undefined}
                  data-pin={d.p.s.id}
                  aria-label={
                    d.group.length > 1
                      ? `Stops ${d.group.join(", ")}, at nearly the same place`
                      : `Stop ${d.p.s.n}: ${d.p.s.name}`
                  }
                  aria-haspopup={d.group.length > 1 ? "dialog" : undefined}
                  aria-expanded={d.group.length > 1 ? openLead === d.p.s.id : undefined}
                  onClick={() => activate(d)}
                >
                  <span
                    className={cn(styles.dot, d.p.s.need && styles.need)}
                    style={{ width: size, height: size, fontSize }}
                  >
                    {d.text}
                  </span>
                  {labelOn[ix] ? (
                    <span
                      className={styles.pinLabel}
                      style={d.right ? { left: d.r + 6 } : { right: d.r + 6 }}
                      aria-hidden="true"
                    >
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
              aria-label={`Stops ${open.group.join(", ")}, at nearly the same place`}
              style={{
                left: Math.max(8, Math.min(open.p.x + open.r + 8, mapW - 288)),
                top: Math.max(8, Math.min(open.p.y - 18, mapH - 140)),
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
              <p className={styles.stopsHead}>Same place · {open.group.length} stops</p>
              <ul>
                {open.together.map((s) => (
                  <li key={s.id}>
                    <button
                      type="button"
                      onClick={() => {
                        closeList(true);
                        onPin(s.id);
                      }}
                    >
                      <StopNumber n={s.n} need={s.need} />
                      <span>{s.name}</span>
                      <span className={styles.stopsDay}>{s.dayLabel}</span>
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
