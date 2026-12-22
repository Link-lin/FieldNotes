"use client";

import dynamic from "next/dynamic";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { PlanItemDTO } from "@/shared/dto";
import { googleDayUrl } from "@/shared/map-links";
import type { RouteLegResult, TravelMode } from "@/shared/route-geometry";
import { Button, ButtonLink } from "@/components/ui/Button/Button";
import { InfoIcon } from "@/components/ui/Icon/icons";
import { SegmentedControl } from "@/components/ui/SegmentedControl/SegmentedControl";
import { useMediaQuery } from "@/lib/client-value";
import { fmtDay } from "@/lib/format";
import { useOnline } from "@/lib/map-support";
import { useDialog } from "@/lib/use-dialog";
import type { Stop } from "../../trip-days";
import { framedStops } from "./DayMap/framing";
import { GoogleRoadMap } from "./GoogleRoadMap/GoogleRoadMap";
import type { MapFocusStore } from "./map-focus";
import { buildMapLegPlan, buildWholeTripFlightArcs, formatMapDistanceNote } from "./map-legs";
import { PathStrip } from "./PathStrip/PathStrip";
import { km, StopList } from "./StopList/StopList";
import styles from "./MapPanel.module.css";

const DayMapStage = dynamic(() => import("./DayMapStage").then((m) => m.DayMapStage), {
  ssr: false,
  loading: () => <div className={styles.mapSkeleton} aria-busy="true" aria-label="Loading map" />,
});

const clientRouteCache = new Map<string, { result: RouteLegResult; expiresAt: number }>();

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
  while (clientRouteCache.size >= 500) {
    const oldest = clientRouteCache.keys().next().value;
    if (oldest === undefined) break;
    clientRouteCache.delete(oldest);
  }
  clientRouteCache.set(key, { result, expiresAt: Date.now() + (result.routed ? 86_400_000 : 30_000) });
}

/**
 * The day's map with cached street routing, PathStrip and the Google road route toggle: a column beside the plan, or
 * where the page has one column, a full-height sheet opened from the day strip. It stays mounted while closed, so
 * the routed drive times the schedule checks use are still worked out.
 */
export function MapPanel({
  day,
  stops,
  items,
  focus,
  onPin,
  mapsKey,
  vectorTileUrl,
  vectorGlyphsUrl,
  onRoutedDriveMinutes,
  open,
  onClose,
}: {
  day: string;
  stops: Stop[];
  items?: readonly PlanItemDTO[];
  focus: MapFocusStore;
  onPin: (id: string) => void;
  mapsKey: string | null;
  vectorTileUrl?: string;
  vectorGlyphsUrl?: string;
  onRoutedDriveMinutes?: (durations: Map<string, number>) => void;
  /** Whether the sheet is open; a column is always shown. */
  open: boolean;
  onClose: () => void;
}) {
  const all = day === "all";
  const online = useOnline();
  const [prevDay, setPrevDay] = useState(day);
  const [showRoad, setShowRoad] = useState(false);
  const [mapMode, setMapMode] = useState<"vector" | "outline">("vector");
  const [travelMode, setTravelMode] = useState<TravelMode>("drive");
  const [highlightedLegIndex, setHighlightedLegIndex] = useState<number | null>(null);
  if (day !== prevDay) {
    setPrevDay(day);
    if (showRoad) setShowRoad(false);
    if (highlightedLegIndex !== null) setHighlightedLegIndex(null);
  }
  const [stopsExpanded, setStopsExpanded] = useState(false);
  const [routeCacheTick, setRouteCacheTick] = useState(0);
  const lastDriveSigRef = useRef("");
  const stopListId = useId();
  const aboutId = useId();
  const [aboutOpen, setAboutOpen] = useState(false);
  const isSheet = useMediaQuery("(max-width: 1060px)");
  const sheetRef = useRef<HTMLElement>(null);
  const { onKeyDown, close } = useDialog(sheetRef, {
    active: isSheet && open,
    onClose,
    triggerSelector: "[data-open-map]",
    initialFocus: () => sheetRef.current?.querySelector<HTMLElement>("[data-map-close]") ?? null,
  });

  const road = !all && showRoad && !!mapsKey && stops.length > 0;
  const effectiveMode: TravelMode = all ? "drive" : travelMode;

  const legPlan = useMemo(() => {
    void routeCacheTick;
    return buildMapLegPlan(stops, all, effectiveMode, getClientCachedRoute);
  }, [stops, all, effectiveMode, routeCacheTick]);

  const flightArcs = useMemo(() => {
    if (!all || !items?.length) return undefined;
    return buildWholeTripFlightArcs(
      items,
      framedStops(stops).map((i) => stops[i]!),
    );
  }, [all, items, stops]);

  useEffect(() => {
    if (!online || road || legPlan.uncached.length === 0) return;
    const controller = new AbortController();
    let active = true;
    void (async () => {
      let updated = false;
      for (let i = 0; i < legPlan.uncached.length && active; i += 25) {
        const chunk = legPlan.uncached.slice(i, i + 25);
        try {
          const res = await fetch("/api/routes/legs", {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ mode: effectiveMode, legs: chunk.map((c) => ({ from: c.from, to: c.to })) }),
            signal: controller.signal,
          });
          if (!res.ok) continue;
          const payload = (await res.json()) as { legs?: RouteLegResult[] };
          payload.legs?.forEach((legResult, idx) => {
            if (chunk[idx] && legResult) {
              setClientCachedRoute(chunk[idx].key, legResult);
              updated = true;
            }
          });
        } catch {}
      }
      if (active && updated) setRouteCacheTick((t) => t + 1);
    })();
    return () => {
      active = false;
      controller.abort();
    };
  }, [online, road, effectiveMode, legPlan.uncached]);

  useEffect(() => {
    if (!onRoutedDriveMinutes) return;
    const sig = [...legPlan.driveDurations.entries()].map(([k, v]) => `${k}=${v}`).join("|");
    if (sig === lastDriveSigRef.current) return;
    lastDriveSigRef.current = sig;
    if (legPlan.driveDurations.size > 0) onRoutedDriveMinutes(legPlan.driveDurations);
  }, [legPlan.driveDurations, onRoutedDriveMinutes]);

  const distanceNote = formatMapDistanceNote(legPlan, { all, mapMode, travelMode: effectiveMode, formatKm: km });
  const subtitle = road
    ? "Road map · Google"
    : !stops.length
      ? "Map · no pins yet"
      : mapMode === "vector"
        ? "Vector map · OpenStreetMap"
        : "Offline map · bundled coastlines";
  const scopeNote = all
    ? " Choose a day to see its route controls."
    : mapsKey
      ? " Opening Road route sends this day's pinned coordinates to Google."
      : "";

  const panel = (
    <aside
      ref={sheetRef}
      className={styles.aside}
      aria-label="Map"
      data-map-panel
      {...(isSheet ? { role: "dialog", "aria-modal": true, onKeyDown } : null)}
    >
      <div className={styles.card}>
        <div className={styles.top}>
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
          <div className={styles.topActions} data-print-hide>
            <button
              type="button"
              className={styles.info}
              aria-label="About this map"
              aria-expanded={aboutOpen}
              aria-controls={aboutOpen ? aboutId : undefined}
              data-map-info
              onClick={() => setAboutOpen((v) => !v)}
            >
              <InfoIcon />
            </button>
            {isSheet ? (
              <Button data-map-close onClick={close}>
                Close
              </Button>
            ) : null}
          </div>
        </div>
        {road && mapsKey ? (
          <GoogleRoadMap key={day} stops={stops} apiKey={mapsKey} />
        ) : (
          <DayMapStage
            stops={stops}
            routeLegs={legPlan.vectorRouteLegs}
            flightArcs={flightArcs}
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
        {stops.length ? (
          <p className={styles.credit}>
            {!road && mapMode === "vector" ? (
              <>
                <a href="https://openfreemap.org/" target="_blank" rel="noopener noreferrer">
                  OpenFreeMap
                </a>
                {" · "}
              </>
            ) : null}
            <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">
              © OpenStreetMap contributors
            </a>
            {" · "}
            <a href="https://www.geoapify.com/" target="_blank" rel="noopener noreferrer">
              Powered by Geoapify
            </a>
          </p>
        ) : null}
        {aboutOpen ? (
          <div id={aboutId} className={styles.about} data-map-about>
            <p>
              {all ? "Whole trip" : fmtDay(day)}. {subtitle}.
            </p>
            {distanceNote ? <p data-map-distance-note>{distanceNote}</p> : null}
            {!all && stops.length ? (
              <p>
                Google Maps opens with this day&apos;s pinned locations
                {stops.length > 10 ? ", the first 10 stops only" : ""}.
              </p>
            ) : null}
            <p>
              {road
                ? "The road route is provided by Google. Stop-list distances remain straight-line estimates."
                : mapMode === "vector"
                  ? `Zoom with + and −, the wheel or a pinch, and drag to move. Only public map tile coordinates and anonymous leg coordinates are requested; zero trip data leaves this page.${scopeNote}`
                  : `Zoom with + and −, the wheel or a pinch, and drag to move. Bundled coastlines, borders and cities work offline with zero map-service requests.${scopeNote}`}
            </p>
          </div>
        ) : null}
      </div>
    </aside>
  );

  if (!isSheet) return panel;
  return createPortal(
    <div className={styles.sheet} data-modal={open || undefined} data-open={open || undefined} inert={!open}>
      {panel}
    </div>,
    document.body,
  );
}
