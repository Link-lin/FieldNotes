"use client";

import dynamic from "next/dynamic";
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { googleDayUrl, haversineKm } from "@/shared/map-links";
import {
  curvedGroundFallback,
  isGroundLegRoutable,
  roundRouteCoord,
  type RouteLegResult,
  type TravelMode,
} from "@/shared/route-geometry";
import { ButtonLink } from "@/components/ui/Button/Button";
import { SegmentedControl } from "@/components/ui/SegmentedControl/SegmentedControl";
import { fmtDay } from "@/lib/format";
import { getOnlineSnapshot, subscribeOnline } from "@/lib/map-support";
import type { Stop } from "../../trip-days";
import { GoogleRoadMap } from "./GoogleRoadMap/GoogleRoadMap";
import type { MapFocusStore } from "./map-focus";
import { PathStrip, type PathStripLeg } from "./PathStrip/PathStrip";
import { km, StopList, type Leg } from "./StopList/StopList";
import type { VectorRouteLeg } from "./VectorDayMap/VectorDayMap";
import styles from "./MapPanel.module.css";

const DayMapStage = dynamic(() => import("./DayMapStage").then((m) => m.DayMapStage), {
  ssr: false,
  loading: () => <div className={styles.mapSkeleton} aria-busy="true" aria-label="Loading map" />,
});

const MAX_CLIENT_ROUTE_CACHE = 500;
const MAX_LEGS_PER_BATCH = 25;
const POSITIVE_CLIENT_TTL_MS = 24 * 60 * 60 * 1000;
const NEGATIVE_CLIENT_TTL_MS = 30 * 1000;
const clientRouteCache = new Map<string, { result: RouteLegResult; expiresAt: number }>();

function routeLegCacheKey(mode: TravelMode, from: Stop, to: Stop): string {
  return `${mode}:${roundRouteCoord(from.lat).toFixed(4)},${roundRouteCoord(from.lon).toFixed(4)}->${roundRouteCoord(to.lat).toFixed(4)},${roundRouteCoord(to.lon).toFixed(4)}`;
}

function getClientCachedRoute(key: string): RouteLegResult | null {
  const entry = clientRouteCache.get(key);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    clientRouteCache.delete(key);
    return null;
  }
  return entry.result;
}

function setClientCachedRoute(key: string, result: RouteLegResult): void {
  if (clientRouteCache.has(key)) clientRouteCache.delete(key);
  while (clientRouteCache.size >= MAX_CLIENT_ROUTE_CACHE) {
    const oldest = clientRouteCache.keys().next().value;
    if (oldest === undefined) break;
    clientRouteCache.delete(oldest);
  }
  const ttlMs = result.routed ? POSITIVE_CLIENT_TTL_MS : NEGATIVE_CLIENT_TTL_MS;
  clientRouteCache.set(key, { result, expiresAt: Date.now() + ttlMs });
}

/** The sticky map column: theme-matched MapLibre vector map with cached street routing, stepped PathStrip, and optional Google road route. */
export function MapPanel({
  day,
  stops,
  focus,
  onPin,
  mapsKey,
  vectorTileUrl,
  vectorGlyphsUrl,
  onRoutedDriveMinutes,
}: {
  day: string;
  stops: Stop[];
  focus: MapFocusStore;
  onPin: (id: string) => void;
  mapsKey: string | null;
  vectorTileUrl?: string;
  vectorGlyphsUrl?: string;
  onRoutedDriveMinutes?: (durations: Map<string, number>) => void;
}) {
  const all = day === "all";
  const online = useSyncExternalStore(subscribeOnline, getOnlineSnapshot, () => true);

  // TripPage keys this component by day, so changing days restores the local view.
  const [showRoad, setShowRoad] = useState(false);
  const [mapMode, setMapMode] = useState<"vector" | "outline">("vector");
  const [travelMode, setTravelMode] = useState<TravelMode>("drive");
  const [highlightedLegIndex, setHighlightedLegIndex] = useState<number | null>(null);
  const [stopsExpanded, setStopsExpanded] = useState(false);
  const [routeCacheTick, setRouteCacheTick] = useState(0);
  const lastDriveSigRef = useRef("");
  const stopListId = useId();

  const road = !all && showRoad && !!mapsKey && stops.length > 0;

  const legPlan = useMemo(() => {
    // Keep dependency on routeCacheTick explicit so resolved routes recompute geometries and totals.
    void routeCacheTick;
    const stopListLegs: Leg[] = [];
    const pathLegs: PathStripLeg[] = [];
    const vectorRouteLegs: VectorRouteLeg[] = [];
    const uncached: Array<{ key: string; from: [number, number]; to: [number, number] }> = [];
    const seenUncached = new Set<string>();
    const driveDurations = new Map<string, number>();

    let nextLegIndex = 0;
    let groundCount = 0;
    let routedCount = 0;
    let totalKm = 0;
    let straightTotalKm = 0;
    let totalDurationMin = 0;
    let allHaveDuration = true;

    for (let i = 0; i < stops.length; i++) {
      const s = stops[i]!;
      const prev = i > 0 ? stops[i - 1]! : undefined;
      const same = Boolean(prev && prev.day === s.day && !s.flight);
      const chip = all && (!prev || prev.day !== s.day);

      if (same && prev) {
        const legIndex = nextLegIndex++;
        groundCount += 1;
        const straightKm = haversineKm([prev.lat, prev.lon], [s.lat, s.lon]);
        straightTotalKm += straightKm;

        const routable = isGroundLegRoutable([prev.lat, prev.lon], [s.lat, s.lon]);
        const key = routeLegCacheKey(travelMode, prev, s);
        const cached = routable ? getClientCachedRoute(key) : null;
        if (routable && !cached && !seenUncached.has(key)) {
          seenUncached.add(key);
          uncached.push({
            key,
            from: [roundRouteCoord(prev.lat), roundRouteCoord(prev.lon)],
            to: [roundRouteCoord(s.lat), roundRouteCoord(s.lon)],
          });
        }

        const routed = cached?.routed ?? false;
        const distanceKm = cached ? cached.distanceKm : straightKm;
        const durationMinutes = cached?.durationMinutes ?? null;
        if (routed) routedCount += 1;
        if (durationMinutes !== null) totalDurationMin += durationMinutes;
        else allHaveDuration = false;
        totalKm += distanceKm;

        if (travelMode === "drive" && routed && durationMinutes !== null) {
          driveDurations.set(`${prev.id}->${s.id}`, durationMinutes);
        } else if (travelMode !== "drive" && routable) {
          const driveCached = getClientCachedRoute(routeLegCacheKey("drive", prev, s));
          if (driveCached?.routed && driveCached.durationMinutes !== null) {
            driveDurations.set(`${prev.id}->${s.id}`, driveCached.durationMinutes);
          }
        }

        const coordinates =
          cached && cached.coordinates.length >= 2
            ? cached.coordinates
            : curvedGroundFallback([prev.lat, prev.lon], [s.lat, s.lon]);

        vectorRouteLegs.push({ legIndex, day: s.day, coordinates });
        stopListLegs.push({ s, same: true, d: distanceKm, chip });
        pathLegs.push({ s, same: true, legIndex, d: distanceKm, durationMinutes, routed });
      } else {
        stopListLegs.push({ s, same: false, d: 0, chip });
        pathLegs.push({ s, same: false, legIndex: null, d: 0, durationMinutes: null, routed: false });
      }
    }

    const dayCount = new Set(stops.map((s) => s.day)).size;
    return {
      stopListLegs,
      pathLegs,
      vectorRouteLegs,
      uncached,
      driveDurations,
      groundCount,
      routedCount,
      totalKm,
      straightTotalKm,
      totalDurationMin,
      allHaveDuration,
      dayCount,
    };
  }, [stops, all, travelMode, routeCacheTick]);

  // Fetch uncached street-routing legs in batches of 25 without touching api() write timestamps.
  useEffect(() => {
    if (!online || road || legPlan.uncached.length === 0) return;
    const controller = new AbortController();
    let active = true;

    async function loadRoutes() {
      let updated = false;
      for (let i = 0; i < legPlan.uncached.length; i += MAX_LEGS_PER_BATCH) {
        if (!active) return;
        const chunk = legPlan.uncached.slice(i, i + MAX_LEGS_PER_BATCH);
        try {
          const res = await fetch("/api/routes/legs", {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              mode: travelMode,
              legs: chunk.map((item) => ({ from: item.from, to: item.to })),
            }),
            signal: controller.signal,
          });
          if (!res.ok) continue;
          const payload = (await res.json()) as { legs?: RouteLegResult[] };
          if (!Array.isArray(payload.legs)) continue;
          payload.legs.forEach((legResult, idx) => {
            const reqItem = chunk[idx];
            if (reqItem && legResult) {
              setClientCachedRoute(reqItem.key, legResult);
              updated = true;
            }
          });
        } catch {
          // Graceful fallback: keep curved/straight lines when offline, aborted, or unreachable.
        }
      }
      if (active && updated) {
        setRouteCacheTick((t) => t + 1);
      }
    }

    void loadRoutes();
    return () => {
      active = false;
      controller.abort();
    };
  }, [online, road, travelMode, legPlan.uncached]);

  // Report routed driving durations up to TripPage for PLAN-8 transfer checks.
  useEffect(() => {
    if (!onRoutedDriveMinutes) return;
    const sig = [...legPlan.driveDurations.entries()].map(([k, v]) => `${k}=${v}`).join("|");
    if (sig === lastDriveSigRef.current) return;
    lastDriveSigRef.current = sig;
    if (legPlan.driveDurations.size > 0) {
      onRoutedDriveMinutes(legPlan.driveDurations);
    }
  }, [legPlan.driveDurations, onRoutedDriveMinutes]);

  const allRouted = legPlan.groundCount > 0 && legPlan.routedCount === legPlan.groundCount;
  const someRouted = legPlan.routedCount > 0;
  const subtitle = road
    ? "Road map · Google"
    : !stops.length
      ? "Map · no pins yet"
      : mapMode === "vector"
        ? "Vector map · OpenStreetMap"
        : "Offline map · bundled coastlines";

  return (
    <aside className={styles.aside} aria-label="Map" data-map-panel>
      <div className={styles.card}>
        {/* Day, map kind and the day's controls in one row, so the map starts near the top. */}
        <div className={styles.top}>
          <div className={styles.cap}>
            <b>{all ? "Whole trip" : fmtDay(day)}</b>
            <span className="mono">{subtitle}</span>
          </div>
          {!all && stops.length ? (
            <div className={styles.controls} data-print-hide>
              {!road && legPlan.groundCount > 0 ? (
                <SegmentedControl<TravelMode>
                  mode="group"
                  size="sm"
                  aria-label="Travel mode"
                  value={travelMode}
                  onChange={(next) => {
                    setHighlightedLegIndex(null);
                    setTravelMode(next);
                  }}
                  options={[
                    { value: "drive", label: "Drive" },
                    { value: "walk", label: "Walk" },
                  ]}
                />
              ) : null}
              {mapsKey ? (
                <SegmentedControl<"outline" | "road">
                  mode="group"
                  size="sm"
                  aria-label="Map view"
                  value={road ? "road" : "outline"}
                  onChange={(next) => setShowRoad(next === "road")}
                  options={[
                    { value: "outline", label: "Map" },
                    { value: "road", label: "Road route" },
                  ]}
                />
              ) : null}
              <ButtonLink
                variant="quiet"
                external
                href={googleDayUrl(stops.map((s) => [s.lat, s.lon] as const)) ?? "#"}
                aria-label={stops.length > 1 ? "Open this day in Google Maps" : "Open in Google Maps"}
              >
                Google Maps ↗
              </ButtonLink>
            </div>
          ) : null}
        </div>
        {road && mapsKey ? (
          <GoogleRoadMap key={day} stops={stops} apiKey={mapsKey} />
        ) : (
          <DayMapStage
            key={day}
            stops={stops}
            routeLegs={legPlan.vectorRouteLegs}
            highlightedLegIndex={highlightedLegIndex}
            isSingleDay={!all}
            focus={focus}
            onPin={onPin}
            onModeChange={setMapMode}
            vectorTileUrl={vectorTileUrl}
            vectorGlyphsUrl={vectorGlyphsUrl}
          />
        )}
        {!all && stops.length ? (
          <PathStrip
            legs={legPlan.pathLegs}
            highlightedLegIndex={highlightedLegIndex}
            onHighlightLeg={setHighlightedLegIndex}
            onOpen={onPin}
          />
        ) : all && stops.length > 6 ? (
          <div className={styles.stopDisclosure}>
            <button
              type="button"
              className={styles.stopToggle}
              aria-expanded={stopsExpanded}
              aria-controls={stopListId}
              data-stop-list-toggle
              onClick={() => setStopsExpanded((v) => !v)}
            >
              <span>
                {stops.length} pinned stops across {legPlan.dayCount} {legPlan.dayCount === 1 ? "day" : "days"}
              </span>
              <span className={styles.stopToggleLabel}>
                {stopsExpanded ? "Hide stop list ▴" : `Show all ${stops.length} stops ▾`}
              </span>
            </button>
            <div id={stopListId}>{stopsExpanded ? <StopList legs={legPlan.stopListLegs} onOpen={onPin} /> : null}</div>
          </div>
        ) : (
          <StopList legs={legPlan.stopListLegs} onOpen={onPin} />
        )}
        {legPlan.totalKm > 0 ? (
          <p className="note" data-map-distance-note>
            {mapMode === "vector" && allRouted ? (
              <>
                {travelMode === "walk" ? "Walking" : "Driving"}: about {km(legPlan.totalKm)}
                {legPlan.allHaveDuration ? ` · ~${legPlan.totalDurationMin} min total` : ""} by{" "}
                {travelMode === "walk" ? "footpaths & streets" : "road"} (OpenStreetMap routing). Flights are not
                counted.
              </>
            ) : mapMode === "vector" && someRouted ? (
              <>
                About {km(legPlan.totalKm)} across same-day ground legs (routed where available, straight-line
                otherwise). Flights are not counted.
              </>
            ) : (
              <>
                About {km(mapMode === "outline" ? legPlan.straightTotalKm : legPlan.totalKm)} in straight lines between
                stops on the same day. Flights are not counted.
              </>
            )}
          </p>
        ) : null}
        {!all && stops.length ? (
          <p className="note">
            Google Maps opens with this day&apos;s pinned locations
            {stops.length > 10 ? ", the first 10 stops only" : ""}.
          </p>
        ) : null}
        {stops.length ? (
          <p className="note">
            {road
              ? "The road route is provided by Google. Stop-list distances remain straight-line estimates."
              : mapMode === "vector"
                ? `Zoom with + and −, the wheel or a pinch, and drag to move. Only public map tile coordinates and anonymous leg coordinates are requested; zero trip data leaves this page.${all ? " Choose a day to see its route controls." : mapsKey ? " Opening Road route sends this day's pinned coordinates to Google." : ""}`
                : `Zoom with + and −, the wheel or a pinch, and drag to move. Bundled coastlines, borders and cities work offline with zero map-service requests.${all ? " Choose a day to see its route controls." : mapsKey ? " Opening Road route sends this day's pinned coordinates to Google." : ""}`}
          </p>
        ) : null}
        {stops.length ? (
          <p className="note">
            {!road && mapMode === "vector" ? (
              <>
                Map tiles:{" "}
                <a href="https://openfreemap.org/" target="_blank" rel="noopener noreferrer">
                  OpenFreeMap
                </a>{" "}
                ·{" "}
                <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">
                  © OpenStreetMap contributors
                </a>
                .{" "}
              </>
            ) : null}
            Place lookup:{" "}
            <a href="https://www.geoapify.com/" target="_blank" rel="noopener noreferrer">
              Powered by Geoapify
            </a>{" "}
            ·{" "}
            <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">
              © OpenStreetMap contributors
            </a>
            .
          </p>
        ) : null}
      </div>
    </aside>
  );
}
