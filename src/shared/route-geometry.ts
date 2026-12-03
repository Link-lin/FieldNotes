import { z } from "zod";
import { haversineKm } from "@/shared/map-links";

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export const MIN_ROUTED_KM = 0.03;
export const MAX_ROUTED_KM = 250;

/**
 * Rounds coordinates to 4 decimal places (~11 m street-level accuracy) before routing cache keys
 * or upstream requests so exact 5–7 decimal doorstep coordinates never leave the page or server.
 */
export function roundRouteCoord(value: number): number {
  return Math.round(value * 1e4) / 1e4;
}

/**
 * True iff a ground leg (`>= 0.03 km` and `<= 250 km`) warrants street/footpath routing rather than
 * a same-spot straight segment or an inter-island / air gap.
 */
export function isGroundLegRoutable(from: readonly [number, number], to: readonly [number, number]): boolean {
  const km = haversineKm(from, to);
  return km >= MIN_ROUTED_KM && km <= MAX_ROUTED_KM;
}

export type TravelMode = "drive" | "walk";

/** Coordinate pair ordered as `[latitude, longitude]`. */
export type LatLonTuple = [number, number];

export type RouteLegRequest = {
  from: LatLonTuple;
  to: LatLonTuple;
};

export type RouteProvider = "geoapify" | "osrm" | "straight";

export type RouteLegResult = {
  /** GeoJSON `[longitude, latitude]` coordinate pairs along the path. */
  coordinates: Array<[number, number]>;
  distanceKm: number;
  durationMinutes: number | null;
  routed: boolean;
  provider: RouteProvider;
};

const latSchema = z.number().finite().min(-90).max(90);
const lonSchema = z.number().finite().min(-180).max(180);
const latLonTupleSchema = z.tuple([latSchema, lonSchema]);

export const routeLegRequestSchema = z
  .object({
    from: latLonTupleSchema,
    to: latLonTupleSchema,
  })
  .strict();

export const routeLegsPostSchema = z
  .object({
    mode: z.enum(["drive", "walk"]).default("drive"),
    legs: z.array(routeLegRequestSchema).min(1).max(25),
  })
  .strict();

export type RouteLegsPostInput = z.infer<typeof routeLegsPostSchema>;

function clampLat(lat: number): number {
  return Math.max(-90, Math.min(90, lat));
}

function normalizeLon(lon: number): number {
  if (lon >= -180 && lon <= 180) return lon;
  let out = ((((lon + 180) % 360) + 360) % 360) - 180;
  if (out === -180 && lon > 0) out = 180;
  return out;
}

function toUnitVector(lat: number, lon: number): [number, number, number] {
  const phi = clampLat(lat) * DEG_TO_RAD;
  const lambda = normalizeLon(lon) * DEG_TO_RAD;
  const cosPhi = Math.cos(phi);
  return [cosPhi * Math.cos(lambda), cosPhi * Math.sin(lambda), Math.sin(phi)];
}

function vectorToLonLat(vx: number, vy: number, vz: number): [number, number] {
  const norm = Math.hypot(vx, vy, vz) || 1;
  const nx = vx / norm;
  const ny = vy / norm;
  const nz = Math.max(-1, Math.min(1, vz / norm));
  const lat = Math.atan2(nz, Math.hypot(nx, ny)) * RAD_TO_DEG;
  const lon = Math.atan2(ny, nx) * RAD_TO_DEG;
  return [normalizeLon(lon), clampLat(lat)];
}

/**
 * Interpolates a spherical great-circle path between two `[latitude, longitude]` points,
 * returning GeoJSON `[longitude, latitude]` coordinate pairs in `[-180, 180]`.
 */
export function greatCircleArc(
  from: readonly [number, number],
  to: readonly [number, number],
  steps = 32,
): Array<[number, number]> {
  const n = Math.max(1, Math.floor(steps));
  const start: [number, number] = [normalizeLon(from[1]), clampLat(from[0])];
  const end: [number, number] = [normalizeLon(to[1]), clampLat(to[0])];

  const v1 = toUnitVector(from[0], from[1]);
  const v2 = toUnitVector(to[0], to[1]);
  const dot = Math.max(-1, Math.min(1, v1[0] * v2[0] + v1[1] * v2[1] + v1[2] * v2[2]));
  const omega = Math.acos(dot);

  if (omega < 1e-10) {
    return [start, end];
  }

  // Handle nearly antipodal points smoothly via an orthogonal reference axis.
  if (Math.PI - omega < 1e-6) {
    const ref: [number, number, number] = Math.abs(v1[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const cx = v1[1] * ref[2] - v1[2] * ref[1];
    const cy = v1[2] * ref[0] - v1[0] * ref[2];
    const cz = v1[0] * ref[1] - v1[1] * ref[0];
    const cNorm = Math.hypot(cx, cy, cz) || 1;
    const perp: [number, number, number] = [cx / cNorm, cy / cNorm, cz / cNorm];

    const points: Array<[number, number]> = [start];
    for (let i = 1; i < n; i++) {
      const theta = (i / n) * Math.PI;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      points.push(
        vectorToLonLat(cosT * v1[0] + sinT * perp[0], cosT * v1[1] + sinT * perp[1], cosT * v1[2] + sinT * perp[2]),
      );
    }
    points.push(end);
    return points;
  }

  const sinOmega = Math.sin(omega);
  const points: Array<[number, number]> = [start];
  for (let i = 1; i < n; i++) {
    const t = i / n;
    const a = Math.sin((1 - t) * omega) / sinOmega;
    const b = Math.sin(t * omega) / sinOmega;
    points.push(vectorToLonLat(a * v1[0] + b * v2[0], a * v1[1] + b * v2[1], a * v1[2] + b * v2[2]));
  }
  points.push(end);
  return points;
}

/**
 * Splits a great-circle arc into GeoJSON `MultiLineString` coordinate segments whenever
 * consecutive longitudes cross the antimeridian (±180°), interpolating the exact crossing latitude.
 */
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
    const prev = points[i - 1]!;
    const curr = points[i]!;
    const dLon = curr[0] - prev[0];

    if (Math.abs(dLon) > 180) {
      if (dLon > 180) {
        // Crossed westward across -180° to +180°.
        const currUnwrapped = curr[0] - 360;
        const denom = currUnwrapped - prev[0];
        const f = denom !== 0 ? Math.max(0, Math.min(1, (-180 - prev[0]) / denom)) : 0.5;
        const latCross = clampLat(prev[1] + f * (curr[1] - prev[1]));
        if (prev[0] !== -180) current.push([-180, latCross]);
        if (current.length >= 2) segments.push(current);
        current = curr[0] !== 180 ? [[180, latCross], curr] : [curr];
      } else {
        // Crossed eastward across +180° to -180°.
        const currUnwrapped = curr[0] + 360;
        const denom = currUnwrapped - prev[0];
        const f = denom !== 0 ? Math.max(0, Math.min(1, (180 - prev[0]) / denom)) : 0.5;
        const latCross = clampLat(prev[1] + f * (curr[1] - prev[1]));
        if (prev[0] !== 180) current.push([180, latCross]);
        if (current.length >= 2) segments.push(current);
        current = curr[0] !== -180 ? [[-180, latCross], curr] : [curr];
      }
    } else {
      current.push(curr);
    }
  }

  if (current.length >= 2 || segments.length === 0) {
    segments.push(current);
  }
  return segments;
}

/**
 * Generates a gentle quadratic curve between two `[latitude, longitude]` ground stops,
 * returning GeoJSON `[longitude, latitude]` pairs for offline or unrouted legs.
 */
export function curvedGroundFallback(
  from: readonly [number, number],
  to: readonly [number, number],
  steps = 16,
): Array<[number, number]> {
  const lat1 = clampLat(from[0]);
  const lon1 = normalizeLon(from[1]);
  const lat2 = clampLat(to[0]);
  const lon2 = normalizeLon(to[1]);

  let dLon = lon2 - lon1;
  if (dLon > 180) dLon -= 360;
  if (dLon < -180) dLon += 360;
  const dLat = lat2 - lat1;

  if (Math.hypot(dLon, dLat) < 1e-6) {
    return [
      [lon1, lat1],
      [lon2, lat2],
    ];
  }

  const n = Math.max(2, Math.floor(steps));
  const cosMid = Math.max(0.2, Math.cos(((lat1 + lat2) / 2) * DEG_TO_RAD));
  const dx = dLon * cosMid;
  const dy = dLat;
  const len = Math.hypot(dx, dy);
  const bulge = 0.14 * len;
  const ctrlLon = lon1 + dLon * 0.5 + ((-dy / len) * bulge) / cosMid;
  const ctrlLat = lat1 + dLat * 0.5 + (dx / len) * bulge;

  const points: Array<[number, number]> = [[lon1, lat1]];
  for (let i = 1; i < n; i++) {
    const t = i / n;
    const omt = 1 - t;
    const lon = omt * omt * lon1 + 2 * omt * t * ctrlLon + t * t * (lon1 + dLon);
    const lat = omt * omt * lat1 + 2 * omt * t * ctrlLat + t * t * lat2;
    points.push([normalizeLon(lon), clampLat(lat)]);
  }
  points.push([lon2, lat2]);
  return points;
}
