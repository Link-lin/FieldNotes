import { geoArea, geoPath, geoProjection, type GeoPermissibleObjects, type GeoProjection } from "d3-geo";
import { merge, mesh } from "topojson-client";
import type { GeometryCollection, MultiPolygon, Polygon, Topology } from "topojson-specification";
import countries10 from "world-atlas/countries-10m.json";
import cities from "@/data/map-cities.json";

type Position = number[];
type PolygonCoords = Position[][];
type LineCoords = Position[];

type IndexedPolygon = {
  coords: PolygonCoords;
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
  wraps: boolean;
  alwaysInclude: boolean;
  points: number;
};

type IndexedLine = {
  coords: LineCoords;
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
  wraps: boolean;
  points: number;
};

export type OutlineProjectionInput = {
  medianLon: number;
  horizontalScale: number;
  fitScale: number;
  centerX: number;
  centerY: number;
  width: number;
  height: number;
};

const topology = countries10 as unknown as Topology;
const countries = topology.objects.countries as GeometryCollection;

// Natural Earth geometry is bundled once from countries-10m.json (land is merged from countries to
// avoid duplicating land-10m.json). Neither layer fetches tiles or sends stops to a map provider.
// The merged land geometry preserves the projected exterior ring; the SVG paints that complement
// as water over the land ground so coastlines and theme patterns stay correct across all zoom levels.
const land = merge(
  topology,
  countries.geometries.filter((g): g is Polygon | MultiPolygon => g.type === "Polygon" || g.type === "MultiPolygon"),
) as GeoPermissibleObjects;
const borders = mesh(topology, countries, (a, b) => a !== b) as GeoPermissibleObjects;

/** Name, longitude, latitude, Natural Earth label rank (lower means more prominent). */
export const MAP_CITIES = cities as unknown as Array<readonly [string, number, number, number]>;

function ringBounds(rings: Position[][]): {
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
  wraps: boolean;
  points: number;
} {
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let wraps = false;
  let points = 0;
  for (const ring of rings) {
    let prevLon: number | null = null;
    for (const pt of ring) {
      points += 1;
      const lon = pt[0]!;
      const lat = pt[1]!;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (prevLon !== null && Math.abs(lon - prevLon) > 180) wraps = true;
      prevLon = lon;
    }
  }
  if (maxLon - minLon > 180) wraps = true;
  return { minLon, maxLon, minLat, maxLat, wraps, points };
}

function collectPolygons(obj: GeoPermissibleObjects): IndexedPolygon[] {
  const out: IndexedPolygon[] = [];
  const pushPoly = (coords: PolygonCoords) => {
    const bounds = ringBounds(coords);
    // Tiny inverted rings in world-atlas/land-10m (spherical area > 2pi) produce the clip-extent
    // exterior water frame needed by the SVG's evenodd land fill, so always keep them.
    const alwaysInclude =
      bounds.points <= 8 && geoArea({ type: "Polygon", coordinates: coords } as GeoPermissibleObjects) > 2 * Math.PI;
    out.push({ coords, ...bounds, alwaysInclude });
  };
  const visit = (g: unknown): void => {
    if (!g || typeof g !== "object") return;
    const rec = g as {
      type?: string;
      features?: unknown[];
      geometry?: unknown;
      geometries?: unknown[];
      coordinates?: unknown;
    };
    if (rec.type === "FeatureCollection" && Array.isArray(rec.features)) rec.features.forEach(visit);
    else if (rec.type === "Feature") visit(rec.geometry);
    else if (rec.type === "GeometryCollection" && Array.isArray(rec.geometries)) rec.geometries.forEach(visit);
    else if (rec.type === "Polygon" && Array.isArray(rec.coordinates)) pushPoly(rec.coordinates as PolygonCoords);
    else if (rec.type === "MultiPolygon" && Array.isArray(rec.coordinates)) {
      for (const poly of rec.coordinates as PolygonCoords[]) pushPoly(poly);
    }
  };
  visit(obj);
  return out;
}

function collectLines(obj: GeoPermissibleObjects): IndexedLine[] {
  const out: IndexedLine[] = [];
  const rec = obj as { type?: string; coordinates?: unknown };
  if (rec.type === "MultiLineString" && Array.isArray(rec.coordinates)) {
    for (const line of rec.coordinates as LineCoords[]) {
      out.push({ coords: line, ...ringBounds([line]) });
    }
  } else if (rec.type === "LineString" && Array.isArray(rec.coordinates)) {
    const line = rec.coordinates as LineCoords;
    out.push({ coords: line, ...ringBounds([line]) });
  }
  return out;
}

let indexedLand: IndexedPolygon[] | null = null;
let indexedBorders: IndexedLine[] | null = null;

function ensureIndex() {
  if (!indexedLand) indexedLand = collectPolygons(land);
  if (!indexedBorders) indexedBorders = collectLines(borders);
  return { landPolys: indexedLand, borderLines: indexedBorders };
}

const projectionMeta = new WeakMap<GeoProjection, OutlineProjectionInput>();
const PATH_CACHE_MAX = 48;
const pathCache = new Map<string, { land: string; borders: string }>();

function cacheKey(input: OutlineProjectionInput): string {
  const r = (n: number) => Math.round(n * 1e6) / 1e6;
  return `${r(input.medianLon)}|${r(input.horizontalScale)}|${r(input.fitScale)}|${r(input.centerX)}|${r(input.centerY)}|${input.width}|${input.height}`;
}

function wrap180(delta: number): number {
  if (delta > 180) return delta - 360;
  if (delta < -180) return delta + 360;
  return delta;
}

function lonIntervalsOverlap(aMin: number, aMax: number, bMin: number, bMax: number): boolean {
  // Check across -360, 0, +360 shifts to handle antimeridian wrap cleanly.
  for (const shift of [-360, 0, 360]) {
    if (aMax + shift >= bMin && aMin + shift <= bMax) return true;
  }
  return false;
}

/**
 * Compress contiguous runs of vertices that stay strictly inside the same outside half-plane of
 * the padded clip box, keeping waypoints at most 15 degrees apart so spherical arcs stay outside
 * the box and every vertex inside or crossing the box is preserved identically.
 */
function compressOutsideRuns(
  coords: Position[],
  medianLon: number,
  minDLon: number,
  maxDLon: number,
  minLat: number,
  maxLat: number,
): Position[] {
  const n = coords.length;
  if (n <= 16) return coords;
  const out: Position[] = [];
  const maskOf = (dLon: number, lat: number) =>
    (dLon < minDLon ? 1 : 0) | (dLon > maxDLon ? 2 : 0) | (lat < minLat ? 4 : 0) | (lat > maxLat ? 8 : 0);

  const p0 = coords[0]!;
  const d0 = wrap180(p0[0]! - medianLon);
  out.push(p0);
  let lastKeptDLon = d0;
  let lastKeptLat = p0[1]!;
  let runMask = maskOf(d0, p0[1]!);
  let prevDLon = d0;

  for (let i = 1; i < n; i++) {
    const p = coords[i]!;
    const d = wrap180(p[0]! - medianLon);
    const lat = p[1]!;
    const m = maskOf(d, lat);
    const common = runMask & m;
    if (
      common !== 0 &&
      Math.abs(d - prevDLon) < 90 &&
      Math.abs(d - lastKeptDLon) <= 15 &&
      Math.abs(lat - lastKeptLat) <= 15
    ) {
      runMask = common;
      prevDLon = d;
      continue;
    }
    const prev = coords[i - 1]!;
    if (out[out.length - 1] !== prev) out.push(prev);
    out.push(p);
    lastKeptDLon = d;
    lastKeptLat = lat;
    runMask = m;
    prevDLon = d;
  }
  const last = coords[n - 1]!;
  if (out[out.length - 1] !== last) out.push(last);
  return out;
}

/** Match the stop map's locally distance-corrected equirectangular fit. */
export function outlineProjection(input: OutlineProjectionInput): GeoProjection {
  const { medianLon, horizontalScale, fitScale, centerX, centerY, width, height } = input;
  const proj = geoProjection((lon: number, lat: number): [number, number] => [lon * horizontalScale, lat])
    .rotate([-medianLon, 0])
    .scale((fitScale * 180) / Math.PI)
    .translate([width / 2 + (medianLon * horizontalScale - centerX) * fitScale, height / 2 - centerY * fitScale])
    // The user can pan half a map beyond the initial view. Clip the geometry there rather than
    // building SVG paths for every coastline in the world at a local stop's scale.
    .clipExtent([
      [-width / 2, -height / 2],
      [width * 1.5, height * 1.5],
    ]);
  projectionMeta.set(proj, input);
  return proj;
}

/** Full-world unculled projection, kept internal for parity tests. */
export function outlinePathsFull(projection: GeoProjection): { land: string; borders: string } {
  const path = geoPath(projection);
  return { land: path(land) ?? "", borders: path(borders) ?? "" };
}

export function outlinePaths(projection: GeoProjection): { land: string; borders: string } {
  const meta = projectionMeta.get(projection);
  if (!meta) return outlinePathsFull(projection);

  const key = cacheKey(meta);
  const cached = pathCache.get(key);
  if (cached) {
    pathCache.delete(key);
    pathCache.set(key, cached);
    return cached;
  }

  const { medianLon, horizontalScale, fitScale, centerX, centerY, width, height } = meta;
  const lonHalf = width / Math.max(fitScale * horizontalScale, 1e-9) + 6;
  const latHalf = height / Math.max(fitScale, 1e-9) + 6;

  let result: { land: string; borders: string };
  if (lonHalf >= 165 || latHalf >= 80) {
    result = outlinePathsFull(projection);
  } else {
    const lonCenter = centerX / Math.max(horizontalScale, 1e-9);
    const latCenter = -centerY;
    const dCenter = wrap180(lonCenter - medianLon);
    const minDLon = dCenter - lonHalf;
    const maxDLon = dCenter + lonHalf;
    const viewMinLon = lonCenter - lonHalf;
    const viewMaxLon = lonCenter + lonHalf;
    const viewMinLat = Math.max(-90, latCenter - latHalf);
    const viewMaxLat = Math.min(90, latCenter + latHalf);

    const { landPolys, borderLines } = ensureIndex();
    const visibleLand: PolygonCoords[] = [];
    for (const p of landPolys) {
      if (p.alwaysInclude) {
        visibleLand.push(p.coords);
        continue;
      }
      if (p.maxLat < viewMinLat || p.minLat > viewMaxLat) continue;
      if (!p.wraps && !lonIntervalsOverlap(p.minLon, p.maxLon, viewMinLon, viewMaxLon)) continue;
      visibleLand.push(
        p.points > 64
          ? p.coords.map((ring) => compressOutsideRuns(ring, medianLon, minDLon, maxDLon, viewMinLat, viewMaxLat))
          : p.coords,
      );
    }
    const visibleBorders: LineCoords[] = [];
    for (const b of borderLines) {
      if (b.maxLat < viewMinLat || b.minLat > viewMaxLat) continue;
      if (!b.wraps && !lonIntervalsOverlap(b.minLon, b.maxLon, viewMinLon, viewMaxLon)) continue;
      visibleBorders.push(
        b.points > 64 ? compressOutsideRuns(b.coords, medianLon, minDLon, maxDLon, viewMinLat, viewMaxLat) : b.coords,
      );
    }

    const path = geoPath(projection);
    const landObj: GeoPermissibleObjects = { type: "MultiPolygon", coordinates: visibleLand } as GeoPermissibleObjects;
    const borderObj: GeoPermissibleObjects | null = visibleBorders.length
      ? ({ type: "MultiLineString", coordinates: visibleBorders } as GeoPermissibleObjects)
      : null;

    result = {
      land: path(landObj) ?? "",
      borders: borderObj ? (path(borderObj) ?? "") : "",
    };
  }

  if (pathCache.size >= PATH_CACHE_MAX) {
    const oldest = pathCache.keys().next().value;
    if (oldest !== undefined) pathCache.delete(oldest);
  }
  pathCache.set(key, result);
  return result;
}
