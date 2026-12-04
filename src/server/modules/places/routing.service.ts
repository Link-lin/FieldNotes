import "server-only";
import { createIntervalGate, resolveCustomUpstream, TtlLruCache } from "@/server/core/lru";
import { haversineKm } from "@/shared/map-links";
import * as rg from "@/shared/route-geometry";

const [CACHE_TTL_MS, NEGATIVE_TTL_MS, UPSTREAM_TIMEOUT_MS, LEG_CONCURRENCY] = [24 * 60 * 60 * 1000, 30 * 1000, 5000, 5];
const [DEFAULT_OSM_CAR, DEFAULT_OSM_FOOT, DEFAULT_OSRM_FALLBACK] = [
  "https://routing.openstreetmap.de/routed-car",
  "https://routing.openstreetmap.de/routed-foot",
  "https://router.project-osrm.org",
];

const cloneResult = (res: rg.RouteLegResult): rg.RouteLegResult => ({
  ...res,
  coordinates: res.coordinates.map(([lon, lat]) => [lon, lat]),
});
const routeCache = new TtlLruCache<string, rg.RouteLegResult>({
  maxSize: 1000,
  globalKey: "__fnRouteCache",
  clone: cloneResult,
});
const publicRouteGate = createIntervalGate(1000, "__fnPublicRouteGateState");

/** Clears the in-memory route cache and public upstream rate gate; for tests. */
export function clearRouteCacheForTests(): void {
  routeCache.clear();
  publicRouteGate.reset();
}

const cacheKey = (mode: rg.TravelMode, from: readonly [number, number], to: readonly [number, number]) =>
  `${mode}:${rg.roundRouteCoord(from[0]).toFixed(4)},${rg.roundRouteCoord(from[1]).toFixed(4)}->${rg.roundRouteCoord(to[0]).toFixed(4)},${rg.roundRouteCoord(to[1]).toFixed(4)}`;

const straightFallback = (
  from: readonly [number, number],
  to: readonly [number, number],
  distanceKm: number,
  coordinates: Array<[number, number]> = [
    [from[1], from[0]],
    [to[1], to[0]],
  ],
): rg.RouteLegResult => ({ coordinates, distanceKm, durationMinutes: null, routed: false, provider: "straight" });

const isCoordPair = (v: unknown): v is [number, number] =>
  Array.isArray(v) &&
  v.length >= 2 &&
  typeof v[0] === "number" &&
  typeof v[1] === "number" &&
  Number.isFinite(v[0]) &&
  Number.isFinite(v[1]) &&
  Math.abs(v[0]) <= 180 &&
  Math.abs(v[1]) <= 90;

function parseGeoJsonCoords(geometry: unknown): Array<[number, number]> | null {
  if (!geometry || typeof geometry !== "object") return null;
  const g = geometry as { type?: unknown; coordinates?: unknown };
  if (g.type === "LineString" && Array.isArray(g.coordinates)) {
    const coords = g.coordinates.filter(isCoordPair).map(([lon, lat]): [number, number] => [lon, lat]);
    return coords.length >= 2 ? coords : null;
  }
  if (g.type === "MultiLineString" && Array.isArray(g.coordinates)) {
    const coords = g.coordinates.flatMap((p) =>
      Array.isArray(p) ? p.filter(isCoordPair).map(([lon, lat]): [number, number] => [lon, lat]) : [],
    );
    return coords.length >= 2 ? coords : null;
  }
  return null;
}

async function fetchJson(url: string): Promise<unknown | null> {
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      cache: "no-store",
      headers: { Accept: "application/json", "User-Agent": "FieldNotes/1.0" },
    });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

function buildRouted(
  geometry: unknown,
  distM: unknown,
  timeS: unknown,
  fallbackKm: number,
  provider: "geoapify" | "osrm",
): rg.RouteLegResult | null {
  const coordinates = parseGeoJsonCoords(geometry);
  if (!coordinates) return null;
  return {
    coordinates,
    distanceKm: typeof distM === "number" && Number.isFinite(distM) && distM >= 0 ? distM / 1000 : fallbackKm,
    durationMinutes: typeof timeS === "number" && Number.isFinite(timeS) && timeS >= 0 ? Math.round(timeS / 60) : null,
    routed: true,
    provider,
  };
}

async function fetchGeoapifyLeg(
  mode: rg.TravelMode,
  from: readonly [number, number],
  to: readonly [number, number],
  apiKey: string,
  fallbackKm: number,
) {
  const data = await fetchJson(
    `https://api.geoapify.com/v1/routing?waypoints=${from[0]},${from[1]}|${to[0]},${to[1]}&mode=${mode === "walk" ? "walk" : "drive"}&apiKey=${encodeURIComponent(apiKey)}`,
  );
  const feat =
    data && typeof data === "object" && "features" in data && Array.isArray(data.features)
      ? (data.features[0] as { geometry?: unknown; properties?: { distance?: unknown; time?: unknown } } | undefined)
      : undefined;
  return feat
    ? buildRouted(feat.geometry, feat.properties?.distance, feat.properties?.time, fallbackKm, "geoapify")
    : null;
}

async function fetchOsrmLeg(
  mode: rg.TravelMode,
  from: readonly [number, number],
  to: readonly [number, number],
  baseUrl: string,
  fallbackKm: number,
) {
  const data = await fetchJson(
    `${baseUrl}/route/v1/${mode === "walk" ? "foot" : "driving"}/${from[1]},${from[0]};${to[1]},${to[0]}?overview=full&geometries=geojson`,
  );
  if (!data || typeof data !== "object") return null;
  const parsed = data as { code?: unknown; routes?: unknown };
  const route =
    parsed.code === "Ok" && Array.isArray(parsed.routes)
      ? (parsed.routes[0] as { geometry?: unknown; distance?: unknown; duration?: unknown } | undefined)
      : undefined;
  return route ? buildRouted(route.geometry, route.distance, route.duration, fallbackKm, "osrm") : null;
}

/** Resolves one anonymous leg (`[lat, lon] -> [lat, lon]`) via Geoapify or OSRM with caching and `>= 1 req/s` gating on public OSM. */
export async function resolveRouteLeg(mode: rg.TravelMode, leg: rg.RouteLegRequest): Promise<rg.RouteLegResult> {
  const { from, to } = leg;
  const straightKm = haversineKm(from, to);
  if (straightKm < rg.MIN_ROUTED_KM) return straightFallback(from, to, straightKm);
  if (straightKm > rg.MAX_ROUTED_KM) return straightFallback(from, to, straightKm, rg.greatCircleArc(from, to));

  const roundedFrom: [number, number] = [rg.roundRouteCoord(from[0]), rg.roundRouteCoord(from[1])];
  const roundedTo: [number, number] = [rg.roundRouteCoord(to[0]), rg.roundRouteCoord(to[1])];
  const key = cacheKey(mode, roundedFrom, roundedTo);
  const cached = routeCache.get(key);
  if (cached) return cached;

  const geoKey = process.env.GEOAPIFY_API_KEY?.trim();
  const custom = resolveCustomUpstream(process.env.ROUTING_BASE_URL);
  if (!geoKey && custom.kind === "disabled") return straightFallback(from, to, straightKm);

  let routed: rg.RouteLegResult | null = null;
  if (geoKey) routed = await fetchGeoapifyLeg(mode, roundedFrom, roundedTo, geoKey, straightKm);
  else if (custom.kind === "custom")
    routed = await fetchOsrmLeg(mode, roundedFrom, roundedTo, custom.baseUrl.replace(/\/route\/v1$/, ""), straightKm);
  else {
    await publicRouteGate.wait();
    if (mode === "walk") routed = await fetchOsrmLeg("walk", roundedFrom, roundedTo, DEFAULT_OSM_FOOT, straightKm);
    else {
      routed = await fetchOsrmLeg("drive", roundedFrom, roundedTo, DEFAULT_OSM_CAR, straightKm);
      if (!routed) {
        await publicRouteGate.wait();
        routed = await fetchOsrmLeg("drive", roundedFrom, roundedTo, DEFAULT_OSRM_FALLBACK, straightKm);
      }
    }
  }

  const res = routed ?? straightFallback(from, to, straightKm);
  routeCache.set(key, res, routed ? CACHE_TTL_MS : NEGATIVE_TTL_MS);
  return cloneResult(res);
}

/** Resolves a bounded list of legs concurrently (at most 5 in flight at once), preserving order. */
export async function resolveRouteLegs(
  mode: rg.TravelMode,
  legs: readonly rg.RouteLegRequest[],
): Promise<rg.RouteLegResult[]> {
  const results = new Array<rg.RouteLegResult>(legs.length);
  let nextIndex = 0;
  const worker = async () => {
    while (nextIndex < legs.length) {
      const idx = nextIndex++;
      results[idx] = await resolveRouteLeg(mode, legs[idx]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(LEG_CONCURRENCY, legs.length) }, worker));
  return results;
}
