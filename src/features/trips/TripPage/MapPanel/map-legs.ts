import type { PlanItemDTO } from "@/shared/dto";
import { haversineKm } from "@/shared/map-links";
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

/**
 * Accepts a cross-day connector only when the routing engine verified a drivable road (`routed: true`)
 * without excessive detours or open-water/ferry jumps (`> 15 km` between consecutive geometry points).
 */
export function isSafeInterDayOverlandRoute(
  cached: RouteLegResult | null,
  straightKm: number,
): cached is RouteLegResult {
  if (!cached || !cached.routed || cached.coordinates.length < 2) return false;
  if (cached.distanceKm > straightKm * 4 + 25) return false;
  for (let i = 1; i < cached.coordinates.length; i++) {
    const a = cached.coordinates[i - 1]!;
    const b = cached.coordinates[i]!;
    if (haversineKm([a[1], a[0]], [b[1], b[0]]) > MAX_INTERDAY_SEGMENT_JUMP_KM) {
      return false;
    }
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

/**
 * Computes StopList, PathStrip, and VectorDayMap leg geometry. Single-day totals, PathStrip, and
 * PLAN-8 drive durations strictly evaluate same-day ground legs; Whole trip routes exclusively in
 * drive mode and folds drawn cross-day overland connectors (`interDay: true`) into distance, duration,
 * and leg-count totals while keeping StopList and PLAN-8 drive durations strictly same-day.
 */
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
    const sameDayGround = Boolean(prev && prev.day === s.day && !s.flight);
    const chip = all && (!prev || prev.day !== s.day);

    if (sameDayGround && prev) {
      const legIndex = nextLegIndex++;
      groundCount += 1;
      const straightKm = haversineKm([prev.lat, prev.lon], [s.lat, s.lon]);
      straightTotalKm += straightKm;

      const routable = isGroundLegRoutable([prev.lat, prev.lon], [s.lat, s.lon]);
      const key = routeLegCacheKey(effectiveMode, prev, s);
      const cached = routable ? getCachedRoute(key) : null;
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

      if (!prev.stayAnchor) {
        if (effectiveMode === "drive" && routed && durationMinutes !== null) {
          driveDurations.set(`${prev.id}->${s.id}`, durationMinutes);
        } else if (effectiveMode !== "drive" && routable) {
          const driveCached = getCachedRoute(routeLegCacheKey("drive", prev, s));
          if (driveCached?.routed && driveCached.durationMinutes !== null) {
            driveDurations.set(`${prev.id}->${s.id}`, driveCached.durationMinutes);
          }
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
      if (all && prev && prev.day !== s.day && !s.flight) {
        const straightKm = haversineKm([prev.lat, prev.lon], [s.lat, s.lon]);
        if (straightKm >= MIN_ROUTED_KM && straightKm <= MAX_INTERDAY_OVERLAND_KM) {
          const key = routeLegCacheKey(effectiveMode, prev, s);
          const cached = getCachedRoute(key);
          if (!cached && !seenUncached.has(key)) {
            seenUncached.add(key);
            uncached.push({
              key,
              from: [roundRouteCoord(prev.lat), roundRouteCoord(prev.lon)],
              to: [roundRouteCoord(s.lat), roundRouteCoord(s.lon)],
            });
          }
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
}

/** Formats the distance summary note below the map for single-day or Whole trip views. */
export function formatMapDistanceNote(
  legPlan: Pick<
    MapLegPlan,
    "groundCount" | "routedCount" | "totalKm" | "straightTotalKm" | "totalDurationMin" | "allHaveDuration"
  >,
  options: {
    all: boolean;
    mapMode: "vector" | "outline";
    travelMode: TravelMode;
    formatKm: (v: number) => string;
  },
): string | null {
  if (legPlan.totalKm <= 0) return null;
  const { all, mapMode, formatKm } = options;
  const effectiveMode: TravelMode = all ? "drive" : options.travelMode;
  const allRouted = legPlan.groundCount > 0 && legPlan.routedCount === legPlan.groundCount;
  const someRouted = legPlan.routedCount > 0;

  if (mapMode === "vector" && allRouted) {
    const modeLabel = effectiveMode === "walk" ? "Walking" : "Driving";
    const durationPart = legPlan.allHaveDuration ? ` · ~${legPlan.totalDurationMin} min total` : "";
    const surface = effectiveMode === "walk" ? "footpaths & streets" : "road";
    const scope = all ? " across overland legs" : "";
    return `${modeLabel}: about ${formatKm(legPlan.totalKm)}${durationPart} by ${surface}${scope} (OpenStreetMap routing). Flights are not counted.`;
  }
  if (mapMode === "vector" && someRouted) {
    const legLabel = all ? "overland" : "same-day ground";
    return `About ${formatKm(legPlan.totalKm)} across ${legLabel} legs (routed where available, straight-line otherwise). Flights are not counted.`;
  }
  const shownKm = mapMode === "outline" ? legPlan.straightTotalKm : legPlan.totalKm;
  if (shownKm <= 0) return null;
  return `About ${formatKm(shownKm)} in straight lines between stops on the same day. Flights are not counted.`;
}

export type VectorFlightArc = {
  id: string;
  depCode: string;
  arrCode: string;
  segments: Array<Array<[number, number]>>;
  arrowSegment: [[number, number], [number, number]];
};

const MIN_FLIGHT_ARC_KM = 20;
const MAX_FLIGHT_ARC_KM = 1_600;
const MAX_FLIGHT_ARC_ANCHOR_KM = 800;

/**
 * Builds regional/inter-island great-circle flight arcs (20–1,600 km, both endpoints within 800 km
 * of at least one framed core stop) for `Whole trip` vector maps while excluding transoceanic legs.
 */
export function buildWholeTripFlightArcs(
  items: readonly PlanItemDTO[],
  framedCoreStops: readonly Stop[],
): VectorFlightArc[] {
  if (framedCoreStops.length === 0) return [];
  const arcs: VectorFlightArc[] = [];

  for (const item of items) {
    if (item.type !== "flight" || !item.flightDetails || !item.timelineDate || !item.coordinates) continue;
    const dep = item.flightDetails.departure.coordinates;
    const arr = item.flightDetails.arrival.coordinates;
    if (!dep || !arr) continue;

    const fromLatLon: [number, number] = [dep.latitude, dep.longitude];
    const toLatLon: [number, number] = [arr.latitude, arr.longitude];
    const km = haversineKm(fromLatLon, toLatLon);
    if (km < MIN_FLIGHT_ARC_KM || km > MAX_FLIGHT_ARC_KM) continue;

    const withinTrip = (pt: [number, number]) =>
      framedCoreStops.some((stop) => haversineKm(pt, [stop.lat, stop.lon]) <= MAX_FLIGHT_ARC_ANCHOR_KM);
    if (!withinTrip(fromLatLon) || !withinTrip(toLatLon)) continue;

    const points = greatCircleArc(fromLatLon, toLatLon, 32);
    const segments = greatCircleSegments(fromLatLon, toLatLon, 32);
    const midIdx = Math.max(0, Math.min(points.length - 2, Math.floor((points.length - 1) / 2)));
    const a = points[midIdx]!;
    const bRaw = points[midIdx + 1]!;
    let bLon = bRaw[0];
    if (bLon - a[0] > 180) bLon -= 360;
    else if (bLon - a[0] < -180) bLon += 360;

    arcs.push({
      id: item.id,
      depCode: item.flightDetails.departure.airportCode ?? "",
      arrCode: item.flightDetails.arrival.airportCode ?? "",
      segments,
      arrowSegment: [a, [bLon, bRaw[1]]],
    });
  }

  return arcs;
}
