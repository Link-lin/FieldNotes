import type { PlanItemDTO } from "@/shared/dto";
import { plural } from "@/lib/format";
import { haversineKm } from "@/shared/map-links";
import { isInPlan } from "@/shared/outcome";
import {
  curvedGroundFallback,
  greatCircleArc,
  greatCircleSegments,
  isGroundLegRoutable,
  MIN_ROUTED_KM,
  roundRouteCoord,
  type RouteLegResult,
  type TravelMode,
} from "@/shared/route-geometry";
import { durationText } from "@/shared/trip-insights";
import type { Stop } from "../../trip-days";
import type { PathStripLeg } from "./PathStrip/PathStrip";
import type { Leg } from "./StopList/StopList";
import type { VectorRouteLeg } from "./VectorDayMap/VectorDayMap";

export const MAX_INTERDAY_OVERLAND_KM = 180;
export const MAX_INTERDAY_SEGMENT_JUMP_KM = 15;

export function routeLegCacheKey(
  mode: TravelMode,
  from: Pick<Stop, "lat" | "lon">,
  to: Pick<Stop, "lat" | "lon">,
): string {
  return `${mode}:${roundRouteCoord(from.lat).toFixed(4)},${roundRouteCoord(from.lon).toFixed(4)}->${roundRouteCoord(to.lat).toFixed(4)},${roundRouteCoord(to.lon).toFixed(4)}`;
}

/** Accepts a cross-day connector only when verified as a drivable road without open-water jumps (> 15 km). */
export function isSafeInterDayOverlandRoute(
  cached: RouteLegResult | null,
  straightKm: number,
): cached is RouteLegResult {
  if (!cached || !cached.routed || cached.coordinates.length < 2 || cached.distanceKm > straightKm * 4 + 25)
    return false;
  for (let i = 1; i < cached.coordinates.length; i++) {
    const [a, b] = [cached.coordinates[i - 1]!, cached.coordinates[i]!];
    if (haversineKm([a[1], a[0]], [b[1], b[0]]) > MAX_INTERDAY_SEGMENT_JUMP_KM) return false;
  }
  return true;
}

export type MapLegPlan = {
  stopListLegs: Leg[];
  pathLegs: PathStripLeg[];
  vectorRouteLegs: VectorRouteLeg[];
  uncached: Array<{ key: string; from: [number, number]; to: [number, number] }>;
  driveDurations: Map<string, number>;
  groundCount: number;
  routedCount: number;
  totalKm: number;
  straightTotalKm: number;
  totalDurationMin: number;
  allHaveDuration: boolean;
  dayCount: number;
};

/** Computes StopList, PathStrip, and VectorDayMap leg geometry. */
export function buildMapLegPlan(
  stops: readonly Stop[],
  all: boolean,
  travelMode: TravelMode,
  getCachedRoute: (key: string) => RouteLegResult | null,
): MapLegPlan {
  const effectiveMode: TravelMode = all ? "drive" : travelMode;
  const stopListLegs: Leg[] = [];
  const pathLegs: PathStripLeg[] = [];
  const vectorRouteLegs: VectorRouteLeg[] = [];
  const uncached: Array<{ key: string; from: [number, number]; to: [number, number] }> = [];
  const seenUncached = new Set<string>();
  const driveDurations = new Map<string, number>();

  const queueUncached = (key: string, prev: Stop, s: Stop) => {
    if (seenUncached.has(key)) return;
    seenUncached.add(key);
    uncached.push({
      key,
      from: [roundRouteCoord(prev.lat), roundRouteCoord(prev.lon)],
      to: [roundRouteCoord(s.lat), roundRouteCoord(s.lon)],
    });
  };

  let [nextLegIndex, groundCount, routedCount, totalKm, straightTotalKm, totalDurationMin, allHaveDuration] = [
    0,
    0,
    0,
    0,
    0,
    0,
    true,
  ];

  for (let i = 0; i < stops.length; i++) {
    const s = stops[i]!;
    const prev = i > 0 ? stops[i - 1]! : undefined;
    const chip = all && (!prev || prev.day !== s.day);

    if (prev && prev.day === s.day && !s.flight) {
      const legIndex = nextLegIndex++;
      groundCount += 1;
      const straightKm = haversineKm([prev.lat, prev.lon], [s.lat, s.lon]);
      straightTotalKm += straightKm;
      const routable = isGroundLegRoutable([prev.lat, prev.lon], [s.lat, s.lon]);
      const key = routeLegCacheKey(effectiveMode, prev, s);
      const cached = routable ? getCachedRoute(key) : null;
      if (routable && !cached) queueUncached(key, prev, s);

      const routed = cached?.routed ?? false;
      const distanceKm = cached ? cached.distanceKm : straightKm;
      const durationMinutes = cached?.durationMinutes ?? null;
      if (routed) routedCount += 1;
      if (durationMinutes !== null) totalDurationMin += durationMinutes;
      else allHaveDuration = false;
      totalKm += distanceKm;

      if (!prev.stayAnchor) {
        const drive =
          effectiveMode === "drive" ? cached : routable ? getCachedRoute(routeLegCacheKey("drive", prev, s)) : null;
        if (drive?.routed && drive.durationMinutes !== null)
          driveDurations.set(`${prev.id}->${s.id}`, drive.durationMinutes);
      }

      const coordinates =
        cached && cached.coordinates.length >= 2
          ? cached.coordinates
          : curvedGroundFallback([prev.lat, prev.lon], [s.lat, s.lon]);
      vectorRouteLegs.push({ legIndex, day: s.day, coordinates });
      stopListLegs.push({ s, same: true, d: distanceKm, chip });
      pathLegs.push({ s, same: true, legIndex, d: distanceKm, durationMinutes, routed });
    } else {
      if (all && prev && prev.day !== s.day && !s.flight) {
        const straightKm = haversineKm([prev.lat, prev.lon], [s.lat, s.lon]);
        if (straightKm >= MIN_ROUTED_KM && straightKm <= MAX_INTERDAY_OVERLAND_KM) {
          const key = routeLegCacheKey(effectiveMode, prev, s);
          const cached = getCachedRoute(key);
          if (!cached) queueUncached(key, prev, s);
          if (isSafeInterDayOverlandRoute(cached, straightKm)) {
            groundCount += 1;
            routedCount += 1;
            totalKm += cached.distanceKm;
            if (cached.durationMinutes !== null) totalDurationMin += cached.durationMinutes;
            else allHaveDuration = false;
            vectorRouteLegs.push({
              legIndex: nextLegIndex++,
              day: s.day,
              coordinates: cached.coordinates,
              interDay: true,
            });
          }
        }
      }
      stopListLegs.push({ s, same: false, d: 0, chip });
      pathLegs.push({ s, same: false, legIndex: null, d: 0, durationMinutes: null, routed: false });
    }
  }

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
    dayCount: new Set(stops.map((s) => s.day)).size,
  };
}

/** The map's one line: "3 stops, 34 km, about 55 min driving", or "17 stops across 8 days" for the whole trip. */
export function mapSummary(
  legPlan: Pick<
    MapLegPlan,
    "groundCount" | "routedCount" | "totalKm" | "totalDurationMin" | "allHaveDuration" | "dayCount"
  >,
  stops: readonly Stop[],
  { all, travelMode, formatKm }: { all: boolean; travelMode: TravelMode; formatKm: (v: number) => string },
): string {
  const count = plural(stops.filter((s) => !s.stayAnchor).length, "stop");
  if (all) return `${count} across ${plural(legPlan.dayCount, "day")}`;
  const timed =
    legPlan.groundCount > 0 && legPlan.routedCount === legPlan.groundCount && legPlan.allHaveDuration
      ? `about ${durationText("activity", legPlan.totalDurationMin)} ${travelMode === "walk" ? "walking" : "driving"}`
      : null;
  return [count, legPlan.totalKm > 0 ? formatKm(legPlan.totalKm) : null, timed].filter(Boolean).join(", ");
}

/** Formats the distance summary note below the map. */
export function formatMapDistanceNote(
  legPlan: Pick<
    MapLegPlan,
    "groundCount" | "routedCount" | "totalKm" | "straightTotalKm" | "totalDurationMin" | "allHaveDuration"
  >,
  {
    all,
    mapMode,
    travelMode,
    formatKm,
  }: { all: boolean; mapMode: "vector" | "outline"; travelMode: TravelMode; formatKm: (v: number) => string },
): string | null {
  if (legPlan.totalKm <= 0) return null;
  const effectiveMode: TravelMode = all ? "drive" : travelMode;
  if (mapMode === "vector" && legPlan.groundCount > 0 && legPlan.routedCount === legPlan.groundCount) {
    return `${effectiveMode === "walk" ? "Walking" : "Driving"}: about ${formatKm(legPlan.totalKm)}${legPlan.allHaveDuration ? ` · ~${legPlan.totalDurationMin} min total` : ""} by ${effectiveMode === "walk" ? "footpaths & streets" : "road"}${all ? " across overland legs" : ""} (OpenStreetMap routing). Flights are not counted.`;
  }
  if (mapMode === "vector" && legPlan.routedCount > 0) {
    return `About ${formatKm(legPlan.totalKm)} across ${all ? "overland" : "same-day ground"} legs (routed where available, straight-line otherwise). Flights are not counted.`;
  }
  const shownKm = mapMode === "outline" ? legPlan.straightTotalKm : legPlan.totalKm;
  return shownKm > 0
    ? `About ${formatKm(shownKm)} in straight lines between stops on the same day. Flights are not counted.`
    : null;
}

export type VectorFlightArc = {
  id: string;
  depCode: string;
  arrCode: string;
  segments: Array<Array<[number, number]>>;
  arrowSegment: [[number, number], [number, number]];
};

/** Builds regional great-circle flight arcs (20–1,600 km) for `Whole trip` vector maps. */
export function buildWholeTripFlightArcs(
  items: readonly PlanItemDTO[],
  framedCoreStops: readonly Stop[],
): VectorFlightArc[] {
  if (framedCoreStops.length === 0) return [];
  const arcs: VectorFlightArc[] = [];
  for (const item of items.filter(isInPlan)) {
    if (item.type !== "flight" || !item.flightDetails || !item.timelineDate || !item.coordinates) continue;
    const [dep, arr] = [item.flightDetails.departure.coordinates, item.flightDetails.arrival.coordinates];
    if (!dep || !arr) continue;
    const [fromLL, toLL]: [[number, number], [number, number]] = [
      [dep.latitude, dep.longitude],
      [arr.latitude, arr.longitude],
    ];
    const dist = haversineKm(fromLL, toLL);
    const within = (pt: [number, number]) =>
      framedCoreStops.some((stop) => haversineKm(pt, [stop.lat, stop.lon]) <= 800);
    if (dist < 20 || dist > 1_600 || !within(fromLL) || !within(toLL)) continue;

    const points = greatCircleArc(fromLL, toLL, 32);
    const midIdx = Math.max(0, Math.min(points.length - 2, Math.floor((points.length - 1) / 2)));
    const [a, bRaw] = [points[midIdx]!, points[midIdx + 1]!];
    const bLon = bRaw[0] - a[0] > 180 ? bRaw[0] - 360 : bRaw[0] - a[0] < -180 ? bRaw[0] + 360 : bRaw[0];
    arcs.push({
      id: item.id,
      depCode: item.flightDetails.departure.airportCode ?? "",
      arrCode: item.flightDetails.arrival.airportCode ?? "",
      segments: greatCircleSegments(fromLL, toLL, 32),
      arrowSegment: [a, [bLon, bRaw[1]]],
    });
  }
  return arcs;
}
