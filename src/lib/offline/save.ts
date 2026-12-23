import { useSyncExternalStore } from "react";
import type { OfflineManifest, OfflineTrip } from "@/shared/offline";
import { buildThemeMapStyle } from "@/features/trips/TripPage/MapPanel/VectorDayMap/mapStyles";
import { connection, TIMEOUT } from "../connection";
import { fetchForecast } from "../forecast-fetch";
import { forgetForecast } from "../forecast-store";
import { outbox } from "../outbox-client";
import { CACHE } from "./caches";
import { forgottenAt } from "./device";
import { tileKey, tilesAround, type Tile } from "./tiles";

/**
 * TRIP-13: puts the app's files and trips on the device ahead of time: page, cover, and the map around the stops.
 * public/sw.js serves them; `forgetSavedTrips` removes them.
 */
const TRIP_LIMIT = 20;
/** Unicode ranges the map's labels come from: Latin, the ʻokina and other marks, punctuation. */
const GLYPH_RANGES = ["0-255", "256-511", "512-767", "8192-8447"];

export type SavedTrip = {
  id: string;
  title: string;
  startDate: string;
  /** When, on this device's clock. */
  savedAt: number;
  build: string;
  tiles: string[];
  covers: string[];
};

const tripMeta = (id: string) => `/__saved__/trip-${id}.json`;
const buildList = (id: string) => `/__saved__/build-${id}.json`;

/** Work done a few at a time, so the page and the network stay free. */
async function few<T>(list: readonly T[], at: number, work: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: at }, async () => {
      while (next < list.length) await work(list[next++]!);
    }),
  );
}

const idle = () =>
  new Promise<void>((resolve) =>
    "requestIdleCallback" in window ? window.requestIdleCallback(() => resolve(), { timeout: 4000 }) : resolve(),
  );

const readJson = async <T>(cache: Cache, key: string) =>
  (await (await cache.match(key, { ignoreVary: true }))?.json()) as T | undefined;
const writeJson = (cache: Cache, key: string, value: unknown) =>
  cache.put(key, new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } }));

async function savedTrips(cache: Cache): Promise<SavedTrip[]> {
  const keys = (await cache.keys()).filter((r) => new URL(r.url).pathname.startsWith("/__saved__/trip-"));
  const found = await Promise.all(keys.map((r) => readJson<SavedTrip>(cache, r.url)));
  return found.filter((t) => t !== undefined);
}

export type SaveState = { saving: boolean; savedAt: number | null };
const UNSAVED: SaveState = { saving: false, savedAt: null };
const states = new Map<string, SaveState>();
const listeners = new Set<() => void>();
function setState(id: string, next: Partial<SaveState>) {
  states.set(id, { ...(states.get(id) ?? UNSAVED), ...next });
  listeners.forEach((l) => l());
}

export const canSave = () =>
  process.env.NODE_ENV === "production" && typeof window !== "undefined" && "caches" in window;

/** Thrown out of a save when the device was told to forget meanwhile (signing out). */
class Forgotten extends Error {}

async function open() {
  const since = forgottenAt();
  const check = () => {
    if (forgottenAt() !== since) throw new Forgotten();
  };
  const [pages, files, tiles] = await Promise.all(
    [CACHE.private, CACHE.static, CACHE.tiles].map((name) => caches.open(name)),
  );
  return { pages: pages!, files: files!, tiles: tiles!, check };
}
type Caches = Awaited<ReturnType<typeof open>>;

async function getManifest(asked: readonly string[]): Promise<OfflineManifest | null> {
  const query = asked.map((id) => `trip=${id}`).join("&");
  const res = await connection.request(`/api/offline?${query}`, { credentials: "same-origin" });
  return res.ok ? ((await res.json()) as OfflineManifest) : null;
}

/** The page at `path` as the server renders it now; the time it began, on the server's clock. */
async function savePage(at: Caches, path: string): Promise<number | null> {
  const res = await connection.request(path, { credentials: "same-origin", redirect: "manual" });
  if (res.status !== 200 || !res.headers.get("content-type")?.includes("text/html")) return null;
  const began = Number(res.headers.get("x-server-time")) || null;
  const kept = await at.pages.match(path, { ignoreVary: true });
  at.check();
  // A slow old answer never replaces a newer saved copy.
  if (!(Number(kept?.headers.get("x-server-time")) > (began ?? 0))) await at.pages.put(path, res);
  return began;
}

async function saveFiles(at: Caches, manifest: OfflineManifest) {
  await few(manifest.assets, 6, async (path) => {
    if (await at.files.match(path, { ignoreVary: true })) return;
    const res = await connection.request(path, { cache: "default" }, TIMEOUT.file);
    if (!res.ok) throw new Error(`${path}: ${res.status}`);
    await at.files.put(path, res);
  });
  await writeJson(at.pages, buildList(manifest.build), manifest.assets);
}

const saveCovers = (at: Caches, urls: string[]) =>
  few(urls, 2, async (url) => {
    if (await at.pages.match(url, { ignoreVary: true })) return;
    const res = await connection.request(url, { cache: "default", credentials: "same-origin" }, TIMEOUT.file);
    if (res.ok) await at.pages.put(url, res);
  });

async function saveTripPage(at: Caches, manifest: OfflineManifest, trip: OfflineTrip): Promise<number | null> {
  setState(trip.id, { saving: true });
  try {
    const began = await savePage(at, `/trips/${trip.id}`);
    if (began === null) return null;
    await saveCovers(at, trip.covers);
    const before = await readJson<SavedTrip>(at.pages, tripMeta(trip.id));
    at.check();
    const saved: SavedTrip = {
      id: trip.id,
      title: trip.title,
      startDate: trip.startDate,
      savedAt: Date.now(),
      build: manifest.build,
      tiles: before?.tiles ?? [],
      covers: trip.covers,
    };
    for (const url of before?.covers ?? []) if (!trip.covers.includes(url)) await at.pages.delete(url);
    await writeJson(at.pages, tripMeta(trip.id), saved);
    setState(trip.id, { savedAt: saved.savedAt });
    return began;
  } finally {
    setState(trip.id, { saving: false });
  }
}

async function removeTrip(at: Caches, saved: SavedTrip) {
  for (const url of [`/trips/${saved.id}`, tripMeta(saved.id), ...saved.covers]) await at.pages.delete(url);
  setState(saved.id, { savedAt: null });
  forgetForecast(saved.id);
}

/**
 * Old builds' files go once no saved page needs them; a cover once no saved page shows it; tiles with the last trip
 * that used them.
 */
async function sweep(at: Caches, { build: current, dashboardCovers }: OfflineManifest) {
  const trips = await savedTrips(at.pages);
  const builds = new Set([current, ...trips.map((t) => t.build)]);
  const needed = new Set<string>();
  const covers = new Set([...dashboardCovers, ...trips.flatMap((t) => t.covers)]);
  for (const request of await at.pages.keys()) {
    const { pathname, search } = new URL(request.url);
    if (pathname.endsWith("/cover") && !covers.has(pathname + search)) await at.pages.delete(request);
    const id = /\/__saved__\/build-(.+)\.json$/.exec(new URL(request.url).pathname)?.[1];
    if (!id) continue;
    if (!builds.has(id)) await at.pages.delete(request);
    else for (const path of (await readJson<string[]>(at.pages, request.url)) ?? []) needed.add(path);
  }
  for (const request of await at.files.keys()) {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith("/_next/static/") && !needed.has(pathname)) await at.files.delete(request);
  }
  const tiles = new Set(trips.flatMap((t) => t.tiles));
  for (const request of await at.tiles.keys()) {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith("/__tiles__/") && !tiles.has(pathname)) await at.tiles.delete(request);
  }
}

/** Only when the browser isn't asking to save data. */
const mayUseData = () => !(navigator as { connection?: { saveData?: boolean } }).connection?.saveData;

async function saveMap(at: Caches, manifest: OfflineManifest) {
  if (!mayUseData()) return;
  const style = buildThemeMapStyle("paper", { tileJsonUrl: manifest.map.tileUrl, glyphsUrl: manifest.map.glyphsUrl });
  const source = style.sources.openmaptiles as { url: string };
  const fetchMap = async (url: string) => {
    const res = await fetch(url, { credentials: "omit", signal: AbortSignal.timeout(15_000), priority: "low" });
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    return res;
  };
  const described = await fetchMap(source.url);
  const template = ((await described.clone().json()) as { tiles: string[] }).tiles[0]!;
  at.check();
  await at.tiles.put(source.url, described);
  const fonts = new Set(
    style.layers.flatMap((l) => (l.type === "symbol" ? ((l.layout?.["text-font"] as string[] | undefined) ?? []) : [])),
  );
  const glyphs = [...fonts].flatMap((font) =>
    GLYPH_RANGES.map((range) =>
      style.glyphs!.replace("{fontstack}", encodeURIComponent(font)).replace("{range}", range),
    ),
  );
  await few(glyphs, 3, async (url) => {
    if (await at.tiles.match(url, { ignoreVary: true })) return;
    const res = await fetchMap(url);
    at.check();
    await at.tiles.put(url, res);
  });
  const urlOf = ({ z, x, y }: Tile) =>
    template.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y));
  for (const trip of manifest.trips) {
    const saved = await readJson<SavedTrip>(at.pages, tripMeta(trip.id));
    if (!saved) continue;
    const wanted = tilesAround(trip.points);
    await few(wanted, 4, async (tile) => {
      const key = tileKey(tile);
      if (await at.tiles.match(key, { ignoreVary: true })) return;
      await idle();
      const res = await fetchMap(urlOf(tile));
      at.check();
      await at.tiles.put(key, res);
    });
    at.check();
    await writeJson(at.pages, tripMeta(trip.id), { ...saved, tiles: wanted.map(tileKey) });
  }
}

/** One save at a time, across tabs. A failure leaves what was saved before; the next opening tries again. */
async function oneAtATime(work: (at: Caches) => Promise<void>) {
  if (!canSave() || !connection.isOnline()) return;
  await navigator.locks.request("fn-offline-save", async () => {
    try {
      await work(await open());
    } catch (err) {
      if (!(err instanceof Forgotten)) console.warn("Saving for offline use stopped.", err);
    }
  });
}

/** On opening the app: the trips under way or about to start, and those saved before. */
export const saveAll = () =>
  oneAtATime(async (at) => {
    const before = await savedTrips(at.pages);
    const manifest = await getManifest(before.map((t) => t.id));
    if (!manifest) return;
    void navigator.storage?.persist?.();
    // A trip no longer in the answer was deleted, or this account lost it.
    const readable = new Set(manifest.trips.map((t) => t.id));
    for (const saved of before) if (!readable.has(saved.id)) await removeTrip(at, saved);
    const trips = [...manifest.trips].sort((a, b) => b.startDate.localeCompare(a.startDate)).slice(0, TRIP_LIMIT);
    await saveFiles(at, manifest);
    await savePage(at, "/");
    await saveCovers(at, manifest.dashboardCovers);
    for (const trip of trips) {
      const began = await saveTripPage(at, manifest, trip);
      if (began !== null) await outbox.settle(trip.id, began);
    }
    // Once everything is saved: a slow forecast service holds up none of it (TRIP-20).
    await few(trips, 3, async (trip) => void (await fetchForecast(trip.id)));
    await saveMap(at, { ...manifest, trips });
    await sweep(at, manifest);
  });

/** A trip being looked at: saved again whenever what is shown is newer. `shownAt` is its data's `readAt`. */
export async function saveTrip(tripId: string, shownAt: number) {
  // Where nothing can be saved, the page on screen is the only copy there is.
  if (!canSave()) return outbox.settle(tripId, shownAt);
  await oneAtATime(async (at) => {
    const manifest = await getManifest([tripId]);
    const trip = manifest?.trips.find((t) => t.id === tripId);
    if (!manifest || !trip) return;
    await saveFiles(at, manifest);
    const began = await saveTripPage(at, manifest, trip);
    if (began === null) return;
    await outbox.settle(tripId, Math.min(began, shownAt));
    const kept = await savedTrips(at.pages);
    for (const old of kept.sort((a, b) => b.savedAt - a.savedAt).slice(TRIP_LIMIT)) await removeTrip(at, old);
    await saveMap(at, { ...manifest, trips: [trip] });
  });
}

function subscribe(tripId: string) {
  return (listener: () => void) => {
    listeners.add(listener);
    if (canSave() && !states.has(tripId))
      void caches
        .open(CACHE.private)
        .then((pages) => readJson<SavedTrip>(pages, tripMeta(tripId)))
        .then((saved) => saved && setState(tripId, { savedAt: saved.savedAt }));
    return () => void listeners.delete(listener);
  };
}

/** Whether a trip is on this device, for the line that says so. */
export function useSaveState(tripId: string): SaveState {
  return useSyncExternalStore(
    subscribe(tripId),
    () => states.get(tripId) ?? UNSAVED,
    () => UNSAVED,
  );
}
