/**
 * Field Notes service worker (TRIP-13): opens the app and saved trips without internet. It answers from the network
 * and falls back to what src/lib/offline/save.ts put on the device; it only reads private data it was given or served.
 *
 * - /_next/static/**: cache-first; production names these files by their content.
 * - Icons and manifest: from the cache, refreshed behind it.
 * - "/" and /trips/<id>: the server's page, or after 3 s without one the saved copy, while the request goes on and
 *   refreshes the copy. A served copy is marked `data-saved-copy` so the page knows.
 * - Next's own page fetches (RSC) are left alone: cutting one short would make Next load the page again and lose
 *   what is being typed. Going to a saved page without waiting for them is the page's job (saved-navigation.ts).
 * - Trip covers: network, else the saved one. No other /api request is touched.
 * - A sign-in page that is really shown, or a 401, removes everything private.
 */
const STATIC = "fn-static-v2";
const PRIVATE = "fn-private-v2";
const TILES = "fn-tiles-v2";
const KEEP = new Set([STATIC, PRIVATE, TILES]);
/** How long the network has before the saved copy is shown. */
const PATIENCE = 3000;
/** With nothing saved, how long before the offline page. */
const GIVE_UP = 20000;
/** When a page's request is ended, though its saved copy was shown long before, so it keeps no connection for good. */
const ABANDON = 60000;

const REVALIDATED = new Set(["/icon.png", "/apple-icon.png", "/favicon.ico", "/manifest.webmanifest"]);
const TRIP = /^\/trips\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const EVENT = /^(\/trips\/[0-9a-f-]{36})\/items\/([0-9a-f-]{36})$/i;
const COVER = /^\/api\/trips\/[0-9a-f-]{36}\/cover$/i;

// Addresses of saved trips that an event's page just gave up on: the network has had its time, so no second wait.
const givenUp = new Set();

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => !KEEP.has(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

const forget = () => Promise.all([caches.delete(PRIVATE), caches.delete(TILES)]);
const wait = (ms, value) => new Promise((resolve) => setTimeout(() => resolve(value), ms));
const isHtml = (response) => (response.headers.get("content-type") || "").includes("text/html");

/**
 * A page from the server, past the browser's HTTP cache: that lets one request at a time fill an entry, so a reload
 * would wait behind a request still hanging on a dead network.
 */
const fromServer = (request) => fetch(request, { cache: "no-store", signal: AbortSignal.timeout(ABANDON) });

const madeAt = (response) => Number(response?.headers.get("x-server-time")) || 0;

/** A slow old answer never replaces a newer saved copy. */
async function keep(name, key, response) {
  const cache = await caches.open(name);
  if (madeAt(await cache.match(key, { ignoreVary: true })) > madeAt(response)) return;
  await cache.put(key, response).catch(() => {});
}

async function staticFile(request) {
  const cache = await caches.open(STATIC);
  const cached = await cache.match(request, { ignoreVary: true });
  if (cached) return cached;
  const response = await fetch(request);
  if (response.status === 200) await cache.put(request, response.clone()).catch(() => {});
  return response;
}

async function revalidated(event) {
  const cache = await caches.open(STATIC);
  const cached = await cache.match(event.request);
  const fresh = fetch(event.request)
    .then(async (response) => {
      if (response.status === 200) await cache.put(event.request, response.clone()).catch(() => {});
      return response;
    })
    .catch(() => cached || Response.error());
  if (!cached) return fresh;
  event.waitUntil(fresh);
  return cached;
}

/** The saved page at `path`, marked so that it knows it is a copy. Its headers, the CSP among them, stay. */
async function savedPage(path) {
  const cache = await caches.open(PRIVATE);
  const saved = await cache.match(path, { ignoreVary: true });
  if (!saved) return null;
  const html = (await saved.text()).replace("<html ", "<html data-saved-copy ");
  return new Response(html, { status: 200, headers: saved.headers });
}

async function page(event, url) {
  const { pathname, search } = url;
  const network = fromServer(event.request).then(async (response) => {
    // Only the plain address is kept: the page reads its own query.
    if (response.status === 200 && isHtml(response) && !search) await keep(PRIVATE, pathname, response.clone());
    if (response.status === 401) await forget();
    if (response.status === 403 || response.status === 404 || response.status === 410) {
      const cache = await caches.open(PRIVATE);
      await cache.delete(pathname);
    }
    if (response.status >= 500) return (await savedPage(pathname)) || response;
    return response;
  });
  const settled = network.catch(() => null);
  event.waitUntil(settled);
  const patience = givenUp.delete(pathname + search) ? 0 : PATIENCE;
  const first = await Promise.race([settled, wait(patience, undefined)]);
  if (first) return first;
  const saved = await savedPage(pathname);
  if (saved) return saved;
  return (first === undefined && (await Promise.race([settled, wait(GIVE_UP, null)]))) || offlinePage();
}

async function eventPage(event, trip, item) {
  const network = fromServer(event.request).catch(() => null);
  const first = await Promise.race([network, wait(PATIENCE, undefined)]);
  if (first) return first;
  const cache = await caches.open(PRIVATE);
  // The event's own page is not saved; the saved trip opens it.
  if (await cache.match(trip, { ignoreVary: true })) {
    givenUp.add(`${trip}?event=${item}`);
    return Response.redirect(`${trip}?event=${item}`, 302);
  }
  return (first === undefined && (await network)) || offlinePage();
}

async function cover(request) {
  const cache = await caches.open(PRIVATE);
  try {
    return await fetch(request);
  } catch (err) {
    const saved = await cache.match(request, { ignoreVary: true });
    if (saved) return saved;
    throw err;
  }
}

const escapeHtml = (text) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** For an address with nothing saved: says so and lists what can be opened. */
async function offlinePage() {
  const cache = await caches.open(PRIVATE);
  const trips = [];
  for (const request of await cache.keys()) {
    if (!new URL(request.url).pathname.startsWith("/__saved__/trip-")) continue;
    const saved = await (await cache.match(request)).json();
    if (await cache.match(`/trips/${saved.id}`, { ignoreVary: true })) trips.push(saved);
  }
  trips.sort((a, b) => a.startDate.localeCompare(b.startDate));
  const list = trips.length
    ? `<p>Saved on this device:</p><ul>${trips
        .map((t) => `<li><a href="/trips/${t.id}">${escapeHtml(t.title)}</a></li>`)
        .join("")}</ul>`
    : "<p>No trips are saved on this device yet.</p>";
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
      `<meta name="viewport" content="width=device-width, initial-scale=1"><title>Offline | Field Notes</title>` +
      `<style>:root{color-scheme:light dark}body{font:1rem/1.5 system-ui,sans-serif;max-width:32rem;` +
      `margin:0 auto;padding:2rem 1.25rem}li a{display:block;padding:.75rem 0}</style></head><body>` +
      `<h1>You’re offline</h1><p>This page isn’t saved on this device.</p>${list}</body></html>`,
    { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } },
  );
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  const { pathname } = url;

  if (pathname.startsWith("/_next/static/")) return event.respondWith(staticFile(request));
  if (REVALIDATED.has(pathname)) return event.respondWith(revalidated(event));
  if (COVER.test(pathname)) return event.respondWith(cover(request));
  if (pathname.startsWith("/api/")) return;

  const home = pathname === "/" || TRIP.test(pathname);
  if (request.mode === "navigate") {
    const ofTrip = EVENT.exec(pathname);
    if (home) event.respondWith(page(event, url));
    else if (ofTrip) event.respondWith(eventPage(event, ofTrip[1], ofTrip[2]));
    else if (pathname.startsWith("/sign-in")) {
      event.respondWith(
        fetch(request).then(async (response) => {
          if (response.status === 200) await forget();
          return response;
        }, offlinePage),
      );
    } else event.respondWith(fetch(request).catch(offlinePage));
    return;
  }
});
