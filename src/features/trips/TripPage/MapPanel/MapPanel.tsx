"use client";

import dynamic from "next/dynamic";
import { useState } from "react";
import { googleDayUrl, haversineKm } from "@/shared/map-links";
import { ButtonLink } from "@/components/ui/Button/Button";
import { SegmentedControl } from "@/components/ui/SegmentedControl/SegmentedControl";
import { fmtDay } from "@/lib/format";
import type { Stop } from "../../trip-days";
import { GoogleRoadMap } from "./GoogleRoadMap/GoogleRoadMap";
import type { MapFocusStore } from "./map-focus";
import { km, StopList } from "./StopList/StopList";
import styles from "./MapPanel.module.css";

const DayMapStage = dynamic(() => import("./DayMapStage").then((m) => m.DayMapStage), {
  ssr: false,
  loading: () => <div className={styles.mapSkeleton} aria-busy="true" aria-label="Loading map" />,
});

/** The sticky map column: theme-matched MapLibre vector map (with bundled SVG fallback), plus an opt-in Google road route on a day tab. */
export function MapPanel({
  day,
  stops,
  focus,
  onPin,
  mapsKey,
  vectorTileUrl,
  vectorGlyphsUrl,
}: {
  day: string;
  stops: Stop[];
  focus: MapFocusStore;
  onPin: (id: string) => void;
  mapsKey: string | null;
  vectorTileUrl?: string;
  vectorGlyphsUrl?: string;
}) {
  const all = day === "all";
  // TripPage keys this component by day, so changing days restores the local view.
  const [showRoad, setShowRoad] = useState(false);
  const [mapMode, setMapMode] = useState<"vector" | "outline">("vector");
  const road = !all && showRoad && !!mapsKey && stops.length > 0;
  const legs = stops.map((s, i) => {
    const prev = stops[i - 1];
    const same = !!prev && prev.day === s.day && !s.flight;
    return {
      s,
      same,
      d: same ? haversineKm([prev!.lat, prev!.lon], [s.lat, s.lon]) : 0,
      chip: all && (!prev || prev.day !== s.day),
    };
  });
  const total = legs.reduce((sum, leg) => sum + leg.d, 0);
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
              {mapsKey ? (
                <SegmentedControl<"outline" | "road">
                  mode="group"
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
            isSingleDay={!all}
            focus={focus}
            onPin={onPin}
            onModeChange={setMapMode}
            vectorTileUrl={vectorTileUrl}
            vectorGlyphsUrl={vectorGlyphsUrl}
          />
        )}
        <StopList legs={legs} onOpen={onPin} />
        {total > 0 ? (
          <p className="note">
            About {km(total)} in straight lines between stops on the same day. Flights are not counted.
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
                ? `Zoom with + and −, the wheel or a pinch, and drag to move. Only public map tile coordinates are requested; zero trip data leaves this page.${all ? " Choose a day to see its road route." : mapsKey ? " Opening Road route sends this day's pinned coordinates to Google." : ""}`
                : `Zoom with + and −, the wheel or a pinch, and drag to move. Bundled coastlines, borders and cities work offline with zero map-service requests.${all ? " Choose a day to see its road route." : mapsKey ? " Opening Road route sends this day's pinned coordinates to Google." : ""}`}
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
