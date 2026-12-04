import { z } from "zod";
import { haversineKm } from "@/shared/map-links";

const [DEG_TO_RAD, RAD_TO_DEG] = [Math.PI / 180, 180 / Math.PI];
export const MIN_ROUTED_KM = 0.03;
export const MAX_ROUTED_KM = 250;

export const roundRouteCoord = (value: number) => Math.round(value * 1e4) / 1e4;
export function isGroundLegRoutable(from: readonly [number, number], to: readonly [number, number]): boolean {
  const km = haversineKm(from, to);
  return km >= MIN_ROUTED_KM && km <= MAX_ROUTED_KM;
}

export type TravelMode = "drive" | "walk";
export type LatLonTuple = [number, number];
export type RouteLegRequest = { from: LatLonTuple; to: LatLonTuple };
export type RouteProvider = "geoapify" | "osrm" | "straight";
export type RouteLegResult = {
  coordinates: Array<[number, number]>;
  distanceKm: number;
  durationMinutes: number | null;
  routed: boolean;
  provider: RouteProvider;
};

const latLonTupleSchema = z.tuple([z.number().finite().min(-90).max(90), z.number().finite().min(-180).max(180)]);
export const routeLegRequestSchema = z.object({ from: latLonTupleSchema, to: latLonTupleSchema }).strict();
export const routeLegsPostSchema = z
  .object({ mode: z.enum(["drive", "walk"]).default("drive"), legs: z.array(routeLegRequestSchema).min(1).max(25) })
  .strict();
export type RouteLegsPostInput = z.infer<typeof routeLegsPostSchema>;

const clampLat = (lat: number) => Math.max(-90, Math.min(90, lat));
function normalizeLon(lon: number) {
  if (lon >= -180 && lon <= 180) return lon;
  const out = ((((lon + 180) % 360) + 360) % 360) - 180;
  return out === -180 && lon > 0 ? 180 : out;
}

function toUnitVector(lat: number, lon: number): [number, number, number] {
  const [phi, lam] = [clampLat(lat) * DEG_TO_RAD, normalizeLon(lon) * DEG_TO_RAD];
  return [Math.cos(phi) * Math.cos(lam), Math.cos(phi) * Math.sin(lam), Math.sin(phi)];
}

function vectorToLonLat(vx: number, vy: number, vz: number): [number, number] {
  const norm = Math.hypot(vx, vy, vz) || 1;
  const [nx, ny, nz] = [vx / norm, vy / norm, Math.max(-1, Math.min(1, vz / norm))];
  return [normalizeLon(Math.atan2(ny, nx) * RAD_TO_DEG), clampLat(Math.atan2(nz, Math.hypot(nx, ny)) * RAD_TO_DEG)];
}

/** Interpolates a spherical great-circle path between two `[latitude, longitude]` points (`[lon, lat]` GeoJSON). */
export function greatCircleArc(
  from: readonly [number, number],
  to: readonly [number, number],
  steps = 32,
): Array<[number, number]> {
  const n = Math.max(1, Math.floor(steps));
  const [start, end]: [[number, number], [number, number]] = [
    [normalizeLon(from[1]), clampLat(from[0])],
    [normalizeLon(to[1]), clampLat(to[0])],
  ];
  const [v1, v2] = [toUnitVector(from[0], from[1]), toUnitVector(to[0], to[1])];
  const omega = Math.acos(Math.max(-1, Math.min(1, v1[0] * v2[0] + v1[1] * v2[1] + v1[2] * v2[2])));
  if (omega < 1e-10) return [start, end];

  const points: Array<[number, number]> = [start];
  if (Math.PI - omega < 1e-6) {
    const ref: [number, number, number] = Math.abs(v1[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const [cx, cy, cz] = [
      v1[1] * ref[2] - v1[2] * ref[1],
      v1[2] * ref[0] - v1[0] * ref[2],
      v1[0] * ref[1] - v1[1] * ref[0],
    ];
    const cNorm = Math.hypot(cx, cy, cz) || 1;
    const perp = [cx / cNorm, cy / cNorm, cz / cNorm] as const;
    for (let i = 1; i < n; i++) {
      const [cosT, sinT] = [Math.cos((i / n) * Math.PI), Math.sin((i / n) * Math.PI)];
      points.push(
        vectorToLonLat(cosT * v1[0] + sinT * perp[0], cosT * v1[1] + sinT * perp[1], cosT * v1[2] + sinT * perp[2]),
      );
    }
  } else {
    const sinOmega = Math.sin(omega);
    for (let i = 1; i < n; i++) {
      const [a, b] = [Math.sin((1 - i / n) * omega) / sinOmega, Math.sin((i / n) * omega) / sinOmega];
      points.push(vectorToLonLat(a * v1[0] + b * v2[0], a * v1[1] + b * v2[1], a * v1[2] + b * v2[2]));
    }
  }
  points.push(end);
  return points;
}

/** Splits a great-circle arc at antimeridian crossings (`±180°`). */
export function greatCircleSegments(
  from: readonly [number, number],
  to: readonly [number, number],
  steps = 32,
): Array<Array<[number, number]>> {
  const points = greatCircleArc(from, to, steps);
  if (points.length < 2) return [points];
  const segments: Array<Array<[number, number]>> = [];
  let current: Array<[number, number]> = [points[0]!];
  for (let i = 1; i < points.length; i++) {
    const [prev, curr] = [points[i - 1]!, points[i]!];
    const dLon = curr[0] - prev[0];
    if (Math.abs(dLon) > 180) {
      const sign = dLon > 180 ? 1 : -1;
      const denom = curr[0] - 360 * sign - prev[0];
      const f = denom !== 0 ? Math.max(0, Math.min(1, (-180 * sign - prev[0]) / denom)) : 0.5;
      const latCross = clampLat(prev[1] + f * (curr[1] - prev[1]));
      if (prev[0] !== -180 * sign) current.push([-180 * sign, latCross]);
      if (current.length >= 2) segments.push(current);
      current = curr[0] !== 180 * sign ? [[180 * sign, latCross], curr] : [curr];
    } else current.push(curr);
  }
  if (current.length >= 2 || !segments.length) segments.push(current);
  return segments;
}

/** Gentle quadratic curve between two `[latitude, longitude]` ground stops (`[lon, lat]` GeoJSON). */
export function curvedGroundFallback(
  from: readonly [number, number],
  to: readonly [number, number],
  steps = 16,
): Array<[number, number]> {
  const [lat1, lon1, lat2, lon2] = [clampLat(from[0]), normalizeLon(from[1]), clampLat(to[0]), normalizeLon(to[1])];
  let dLon = lon2 - lon1;
  if (dLon > 180) dLon -= 360;
  if (dLon < -180) dLon += 360;
  const dLat = lat2 - lat1;
  if (Math.hypot(dLon, dLat) < 1e-6)
    return [
      [lon1, lat1],
      [lon2, lat2],
    ];

  const n = Math.max(2, Math.floor(steps));
  const cosMid = Math.max(0.2, Math.cos(((lat1 + lat2) / 2) * DEG_TO_RAD));
  const [dx, dy] = [dLon * cosMid, dLat];
  const len = Math.hypot(dx, dy);
  const bulge = 0.14 * len;
  const [ctrlLon, ctrlLat] = [
    lon1 + dLon * 0.5 + ((-dy / len) * bulge) / cosMid,
    lat1 + dLat * 0.5 + (dx / len) * bulge,
  ];

  const points: Array<[number, number]> = [[lon1, lat1]];
  for (let i = 1; i < n; i++) {
    const t = i / n;
    const omt = 1 - t;
    points.push([
      normalizeLon(omt * omt * lon1 + 2 * omt * t * ctrlLon + t * t * (lon1 + dLon)),
      clampLat(omt * omt * lat1 + 2 * omt * t * ctrlLat + t * t * lat2),
    ]);
  }
  points.push([lon2, lat2]);
  return points;
}
