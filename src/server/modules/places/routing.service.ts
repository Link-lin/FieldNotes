import "server-only";
import { haversineKm } from "@/shared/map-links";
import {
  greatCircleArc,
  MAX_ROUTED_KM,
  MIN_ROUTED_KM,
  roundRouteCoord,
  type RouteLegRequest,
  type RouteLegResult,
  type TravelMode,
} from "@/shared/route-geometry";

const MAX_CACHE = 1000;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const NEGATIVE_CACHE_TTL_MS = 30 * 1000;
const UPSTREAM_TIMEOUT_MS = 5000;
const PUBLIC_OSM_MIN_INTERVAL_MS = 1000;
const DEFAULT_OSM_CAR_BASE = "https://routing.openstreetmap.de/routed-car";
const DEFAULT_OSM_FOOT_BASE = "https://routing.openstreetmap.de/routed-foot";
const DEFAULT_OSRM_FALLBACK_BASE = "https://router.project-osrm.org";
const LEG_CONCURRENCY = 5;

type CacheEntry = {
  result: RouteLegResult;
  expiresAt: number;
};

const globalForRouteCache = globalThis as unknown as {
  __fnRouteCache?: Map<string, CacheEntry>;
  __fnPublicRouteGate?: Promise<void>;
  __fnPublicLastReqMs?: number;
};

function routeCache(): Map<string, CacheEntry> {
  return (globalForRouteCache.__fnRouteCache ??= new Map());
}

/** Clears the in-memory route cache and public upstream rate gate; for tests. */
export function clearRouteCacheForTests(): void {
  routeCache().clear();
  globalForRouteCache.__fnPublicRouteGate = undefined;
  globalForRouteCache.__fnPublicLastReqMs = undefined;
}

/** Enforces `>= 1000 ms` spacing between public OSM requests (only when no custom base/Geoapify key is set). */
async function waitForPublicRouteSlot(): Promise<void> {
  const prev = globalForRouteCache.__fnPublicRouteGate ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  globalForRouteCache.__fnPublicRouteGate = prev.then(() => gate);
  await prev;
  try {
    const now = Date.now();
    const last = globalForRouteCache.__fnPublicLastReqMs;
    if (last !== undefined) {
      const waitMs = PUBLIC_OSM_MIN_INTERVAL_MS - (now - last);
      if (waitMs > 0) {
        await new Promise<void>((r) => setTimeout(r, waitMs));
      }
    }
    globalForRouteCache.__fnPublicLastReqMs = Date.now();
  } finally {
    release();
  }
}

function cacheKey(mode: TravelMode, from: readonly [number, number], to: readonly [number, number]): string {
  return `${mode}:${roundRouteCoord(from[0]).toFixed(4)},${roundRouteCoord(from[1]).toFixed(4)}->${roundRouteCoord(to[0]).toFixed(4)},${roundRouteCoord(to[1]).toFixed(4)}`;
}

function cloneResult(res: RouteLegResult): RouteLegResult {
  return {
    ...res,
    coordinates: res.coordinates.map(([lon, lat]) => [lon, lat]),
  };
}

function getCached(key: string, now = Date.now()): RouteLegResult | null {
  const cache = routeCache();
  const entry = cache.get(key);
  if (!entry) return null;
  if (now >= entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  // Refresh LRU order on hit.
  cache.delete(key);
  cache.set(key, entry);
  return cloneResult(entry.result);
}

function setCached(key: string, result: RouteLegResult, ttlMs: number, now = Date.now()): void {
  const cache = routeCache();
  if (cache.has(key)) cache.delete(key);
  while (cache.size >= MAX_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  cache.set(key, { result: cloneResult(result), expiresAt: now + ttlMs });
}

function straightFallback(
  from: readonly [number, number],
  to: readonly [number, number],
  distanceKm: number,
): RouteLegResult {
  return {
    coordinates: [
      [from[1], from[0]],
      [to[1], to[0]],
    ],
    distanceKm,
    durationMinutes: null,
    routed: false,
    provider: "straight",
  };
}

function isValidCoordPair(value: unknown): value is [number, number] {
  return (
    Array.isArray(value) &&
    value.length >= 2 &&
    typeof value[0] === "number" &&
    typeof value[1] === "number" &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1]) &&
    Math.abs(value[0]) <= 180 &&
    Math.abs(value[1]) <= 90
  );
}

function parseGeoJsonLineCoords(geometry: unknown): Array<[number, number]> | null {
  if (!geometry || typeof geometry !== "object") return null;
  const g = geometry as { type?: unknown; coordinates?: unknown };
  if (g.type === "LineString" && Array.isArray(g.coordinates)) {
    const coords = g.coordinates.filter(isValidCoordPair).map(([lon, lat]): [number, number] => [lon, lat]);
    return coords.length >= 2 ? coords : null;
  }
  if (g.type === "MultiLineString" && Array.isArray(g.coordinates)) {
    const coords: Array<[number, number]> = [];
    for (const part of g.coordinates) {
      if (!Array.isArray(part)) continue;
      for (const pt of part) {
        if (isValidCoordPair(pt)) coords.push([pt[0], pt[1]]);
      }
    }
    return coords.length >= 2 ? coords : null;
  }
  return null;
}

type UpstreamTarget =
  | { kind: "geoapify"; apiKey: string }
  | { kind: "custom"; baseUrl: string }
  | { kind: "public" }
  | { kind: "disabled" };

function resolveUpstreamTarget(): UpstreamTarget {
  const geoapifyKey = process.env.GEOAPIFY_API_KEY?.trim();
  if (geoapifyKey) return { kind: "geoapify", apiKey: geoapifyKey };

  const raw = process.env.ROUTING_BASE_URL?.trim();
  if (!raw) return { kind: "public" };
  if (raw.toLowerCase() === "off") return { kind: "disabled" };
  try {
    const parsed = new URL(raw);
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username || parsed.password) {
      return { kind: "disabled" };
    }
    return { kind: "custom", baseUrl: raw.replace(/\/+$/, "").replace(/\/route\/v1$/, "") };
  } catch {
    return { kind: "disabled" };
  }
}

async function fetchGeoapifyLeg(
  mode: TravelMode,
  from: readonly [number, number],
  to: readonly [number, number],
  apiKey: string,
  fallbackKm: number,
): Promise<RouteLegResult | null> {
  const geoMode = mode === "walk" ? "walk" : "drive";
  const url = `https://api.geoapify.com/v1/routing?waypoints=${from[0]},${from[1]}|${to[0]},${to[1]}&mode=${geoMode}&apiKey=${encodeURIComponent(apiKey)}`;

  let res: Response;
  try {
    res = await fetch(url, {
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      cache: "no-store",
      headers: { Accept: "application/json", "User-Agent": "FieldNotes/1.0" },
    });
  } catch {
    return null;
  }
  if (!res.ok) return null;

  let data: unknown;
  try {
    data = await res.json();
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || !("features" in data) || !Array.isArray(data.features)) return null;
  const feature = data.features[0] as
    { geometry?: unknown; properties?: { distance?: unknown; time?: unknown } } | undefined;
  if (!feature) return null;

  const coordinates = parseGeoJsonLineCoords(feature.geometry);
  if (!coordinates) return null;

  const distM = feature.properties?.distance;
  const timeS = feature.properties?.time;
  const distanceKm = typeof distM === "number" && Number.isFinite(distM) && distM >= 0 ? distM / 1000 : fallbackKm;
  const durationMinutes =
    typeof timeS === "number" && Number.isFinite(timeS) && timeS >= 0 ? Math.round(timeS / 60) : null;

  return {
    coordinates,
    distanceKm,
    durationMinutes,
    routed: true,
    provider: "geoapify",
  };
}

async function fetchOsrmLeg(
  mode: TravelMode,
  from: readonly [number, number],
  to: readonly [number, number],
  baseUrl: string,
  fallbackKm: number,
): Promise<RouteLegResult | null> {
  const profile = mode === "walk" ? "foot" : "driving";
  const url = `${baseUrl}/route/v1/${profile}/${from[1]},${from[0]};${to[1]},${to[0]}?overview=full&geometries=geojson`;

  let res: Response;
  try {
    res = await fetch(url, {
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      cache: "no-store",
      headers: { Accept: "application/json", "User-Agent": "FieldNotes/1.0" },
    });
  } catch {
    return null;
  }
  if (!res.ok) return null;

  let data: unknown;
  try {
    data = await res.json();
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  const parsed = data as { code?: unknown; routes?: unknown };
  if (parsed.code !== "Ok" || !Array.isArray(parsed.routes)) return null;
  const firstRoute = parsed.routes[0] as { geometry?: unknown; distance?: unknown; duration?: unknown } | undefined;
  if (!firstRoute) return null;

  const coordinates = parseGeoJsonLineCoords(firstRoute.geometry);
  if (!coordinates) return null;

  const distM = firstRoute.distance;
  const durS = firstRoute.duration;
  const distanceKm = typeof distM === "number" && Number.isFinite(distM) && distM >= 0 ? distM / 1000 : fallbackKm;
  const durationMinutes = typeof durS === "number" && Number.isFinite(durS) && durS >= 0 ? Math.round(durS / 60) : null;

  return {
    coordinates,
    distanceKm,
    durationMinutes,
    routed: true,
    provider: "osrm",
  };
}

/**
 * Resolves one anonymous coordinate leg (`[lat, lon] -> [lat, lon]`) via Geoapify or OSRM,
 * rounding coordinates to 4 decimal places (~11 m), short-circuiting same-spot (`< 0.03 km`) and
 * inter-island/air (`> 250 km`) gaps, gating public OSM servers to `>= 1 req/s`, and caching successes
 * for 24h and transient failures for 30s without throwing.
 */
export async function resolveRouteLeg(mode: TravelMode, leg: RouteLegRequest): Promise<RouteLegResult> {
  const { from, to } = leg;
  const straightKm = haversineKm(from, to);

  if (straightKm < MIN_ROUTED_KM) {
    return straightFallback(from, to, straightKm);
  }
  if (straightKm > MAX_ROUTED_KM) {
    return {
      coordinates: greatCircleArc(from, to),
      distanceKm: straightKm,
      durationMinutes: null,
      routed: false,
      provider: "straight",
    };
  }

  const roundedFrom: [number, number] = [roundRouteCoord(from[0]), roundRouteCoord(from[1])];
  const roundedTo: [number, number] = [roundRouteCoord(to[0]), roundRouteCoord(to[1])];

  const key = cacheKey(mode, roundedFrom, roundedTo);
  const cached = getCached(key);
  if (cached) return cached;

  const target = resolveUpstreamTarget();
  if (target.kind === "disabled") {
    return straightFallback(from, to, straightKm);
  }

  let routed: RouteLegResult | null = null;
  if (target.kind === "geoapify") {
    routed = await fetchGeoapifyLeg(mode, roundedFrom, roundedTo, target.apiKey, straightKm);
  } else if (target.kind === "custom") {
    routed = await fetchOsrmLeg(mode, roundedFrom, roundedTo, target.baseUrl, straightKm);
  } else {
    await waitForPublicRouteSlot();
    if (mode === "walk") {
      routed = await fetchOsrmLeg("walk", roundedFrom, roundedTo, DEFAULT_OSM_FOOT_BASE, straightKm);
    } else {
      routed = await fetchOsrmLeg("drive", roundedFrom, roundedTo, DEFAULT_OSM_CAR_BASE, straightKm);
      if (!routed) {
        await waitForPublicRouteSlot();
        routed = await fetchOsrmLeg("drive", roundedFrom, roundedTo, DEFAULT_OSRM_FALLBACK_BASE, straightKm);
      }
    }
  }

  if (routed) {
    setCached(key, routed, CACHE_TTL_MS);
    return cloneResult(routed);
  }

  const fallback = straightFallback(from, to, straightKm);
  setCached(key, fallback, NEGATIVE_CACHE_TTL_MS);
  return cloneResult(fallback);
}

/** Resolves a bounded list of legs concurrently (at most 5 in flight at once), preserving order. */
export async function resolveRouteLegs(mode: TravelMode, legs: readonly RouteLegRequest[]): Promise<RouteLegResult[]> {
  const results = new Array<RouteLegResult>(legs.length);
  let nextIndex = 0;
  const workerCount = Math.min(LEG_CONCURRENCY, legs.length);

  async function worker(): Promise<void> {
    while (nextIndex < legs.length) {
      const idx = nextIndex++;
      results[idx] = await resolveRouteLeg(mode, legs[idx]!);
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}
