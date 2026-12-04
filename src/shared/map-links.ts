export const MAX_URL_LENGTH = 2048;

const TRACKING_PARAM = /^(utm_.*|g_ep|g_st|entry|authuser|shorturl|ved|ei|sca_esv|fbclid|gclid)$/i;
const GOOGLE_HOST = /^(www\.)?google\.(com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/;
const GOOGLE_MAPS_HOST = /^maps\.google\.(com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/;

export type MapProvider = "Google Maps" | "Apple Maps" | "OpenStreetMap" | "Amap" | "Baidu Maps";

function parseUrl(value: string, protocols: ReadonlySet<string>): URL | null {
  if (typeof value !== "string" || value.length > MAX_URL_LENGTH) return null;
  try {
    const url = new URL(value);
    return protocols.has(url.protocol) && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

const [HTTPS_ONLY, WEB_PROTOCOLS] = [new Set(["https:"]), new Set(["https:", "http:"])];
export const parseHttpsUrl = (value: string) => parseUrl(value, HTTPS_ONLY);
export const parseWebUrl = (value: string) => parseUrl(value, WEB_PROTOCOLS);

export function knownProvider(url: URL): MapProvider | null {
  const h = url.hostname.toLowerCase();
  if ((GOOGLE_HOST.test(h) && url.pathname.startsWith("/maps")) || GOOGLE_MAPS_HOST.test(h) || h === "maps.app.goo.gl")
    return "Google Maps";
  if (h === "maps.apple.com") return "Apple Maps";
  if (h === "openstreetmap.org" || h === "www.openstreetmap.org") return "OpenStreetMap";
  if (h === "amap.com" || h.endsWith(".amap.com")) return "Amap";
  return h === "map.baidu.com" ? "Baidu Maps" : null;
}

export function providerLabel(value: string): string | null {
  const url = parseWebUrl(value);
  return url ? (knownProvider(url) ?? url.hostname) : null;
}

export function cleanMapUrl(value: string): string | null {
  const url = parseHttpsUrl(value.trim());
  if (!url) return null;
  for (const k of [...url.searchParams.keys()]) if (TRACKING_PARAM.test(k)) url.searchParams.delete(k);
  const out = url.toString();
  return out.length <= MAX_URL_LENGTH ? out : null;
}

export function parseMapUrl(value: string): string | null {
  const cleaned = cleanMapUrl(value);
  const parsed = cleaned ? parseHttpsUrl(cleaned) : null;
  return parsed && knownProvider(parsed) ? cleaned : null;
}

export const firstMapUrl = (links: ReadonlyArray<{ url: string }>) =>
  links.map((l) => parseMapUrl(l.url)).find(Boolean) ?? null;

export const firstPinnableMapUrl = (links: ReadonlyArray<{ url: string }>) =>
  links.map((l) => parseMapUrl(l.url)).find((c): c is string => Boolean(c && coordinatesFromMapUrl(c) !== null)) ??
  null;

function coordinate(lat: string | undefined, lon: string | undefined): [number, number] | null {
  if (lat === undefined || lon === undefined) return null;
  const [a, b] = [Number(lat), Number(lon)];
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a) <= 90 && Math.abs(b) <= 180
    ? [Math.round(a * 1e5) / 1e5, Math.round(b * 1e5) / 1e5]
    : null;
}

const COORD_PATTERNS = [
  /!3d(-?\d{1,3}(?:\.\d+)?)!4d(-?\d{1,3}(?:\.\d+)?)/,
  /[?&]mlat=(-?\d{1,3}(?:\.\d+)?)&mlon=(-?\d{1,3}(?:\.\d+)?)/,
  /#map=\d+(?:\.\d+)?\/(-?\d{1,3}(?:\.\d+)?)\/(-?\d{1,3}(?:\.\d+)?)/,
  /[?&](?:ll|q|query|destination)=(-?\d{1,3}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)/,
  /@(-?\d{1,3}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)/,
];

export function coordinatesFromMapUrl(value: string): [number, number] | null {
  const url = parseHttpsUrl(value);
  const provider = url ? knownProvider(url) : null;
  if (
    !url ||
    (provider !== "Google Maps" && provider !== "Apple Maps" && provider !== "OpenStreetMap") ||
    url.hostname.toLowerCase() === "maps.app.goo.gl"
  )
    return null;
  let text: string;
  try {
    text = decodeURIComponent(url.toString());
  } catch {
    text = url.toString();
  }
  for (const p of COORD_PATTERNS) {
    const m = p.exec(text);
    const c = m ? coordinate(m[1], m[2]) : null;
    if (c) return c;
  }
  return null;
}

export function parseCoordinateText(value: string): [number, number] | null {
  const m = /^\s*\(?\s*(-?\d{1,2}(?:\.\d+)?)\s*(?:,\s*|\s+)(-?\d{1,3}(?:\.\d+)?)\s*\)?\s*$/.exec(value);
  return m ? coordinate(m[1], m[2]) : null;
}

export const googleSearchUrl = (query: string) =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
export const mapLinkFromInput = (value: string) => {
  const c = parseCoordinateText(value);
  return c ? googleSearchUrl(`${c[0]},${c[1]}`) : value;
};
export const openStreetMapPointUrl = (latitude: number, longitude: number) =>
  `https://www.openstreetmap.org/?mlat=${latitude.toFixed(5)}&mlon=${longitude.toFixed(5)}`;

export type EmbedTarget = { mode: "place"; q: string } | { mode: "directions"; origin: string; destination: string };
type EmbedItem = {
  location: string | null;
  coordinates: { latitude: number; longitude: number } | null;
  flightDetails: { departure: { airportCode: string | null }; arrival: { airportCode: string | null } } | null;
};

export function embedTarget(item: EmbedItem, destination: string): EmbedTarget | null {
  const f = item.flightDetails;
  if (f) {
    const [from, to] = [f.departure.airportCode, f.arrival.airportCode];
    if (from && to) return { mode: "directions", origin: `${from} airport`, destination: `${to} airport` };
    const one = to ?? from;
    return one ? { mode: "place", q: `${one} airport` } : null;
  }
  if (item.coordinates)
    return { mode: "place", q: `${item.coordinates.latitude.toFixed(5)},${item.coordinates.longitude.toFixed(5)}` };
  const place = item.location?.trim();
  if (!place) return null;
  const city = destination.split(",")[0]?.trim().toLowerCase() ?? "";
  return { mode: "place", q: city && !place.toLowerCase().includes(city) ? `${place}, ${destination}` : place };
}

export const googleEmbedUrl = (key: string, t: EmbedTarget) =>
  t.mode === "directions"
    ? `https://www.google.com/maps/embed/v1/directions?key=${encodeURIComponent(key)}&origin=${encodeURIComponent(t.origin)}&destination=${encodeURIComponent(t.destination)}&mode=flying`
    : `https://www.google.com/maps/embed/v1/place?key=${encodeURIComponent(key)}&q=${encodeURIComponent(t.q)}`;

export type RoutePoint = readonly [number, number] | { airport: string };

export function googleDayEmbedUrl(
  key: string,
  stops: ReadonlyArray<RoutePoint>,
  mode: "driving" | "walking",
): string | null {
  const points = stops.slice(0, 22);
  if (!points.length) return null;
  const pt = (c: RoutePoint) => ("airport" in c ? `${c.airport} airport` : `${c[0].toFixed(5)},${c[1].toFixed(5)}`);
  const [base, tok] = [`https://www.google.com/maps/embed/v1/`, `key=${encodeURIComponent(key)}`];
  if (points.length === 1) return `${base}place?${tok}&q=${encodeURIComponent(pt(points[0]!))}`;
  const mid = points.slice(1, -1).map(pt);
  return `${base}directions?${tok}&origin=${encodeURIComponent(pt(points[0]!))}&destination=${encodeURIComponent(pt(points.at(-1)!))}${mid.length ? `&waypoints=${encodeURIComponent(mid.join("|"))}` : ""}&mode=${mode}`;
}

export function googleDayUrl(stops: ReadonlyArray<readonly [number, number]>): string | null {
  const s = stops.slice(0, 10);
  if (!s.length) return null;
  const f = (c: readonly [number, number]) => `${c[0].toFixed(5)},${c[1].toFixed(5)}`;
  if (s.length === 1) return googleSearchUrl(f(s[0]!));
  const mid = s.slice(1, -1).map(f);
  return `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(f(s[0]!))}&destination=${encodeURIComponent(f(s.at(-1)!))}${mid.length ? `&waypoints=${encodeURIComponent(mid.join("|"))}` : ""}`;
}

export function haversineKm(a: readonly [number, number], b: readonly [number, number]): number {
  const r = Math.PI / 180;
  const [dLat, dLon] = [(b[0] - a[0]) * r, (b[1] - a[1]) * r];
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}
