/**
 * Field Notes Service Worker (TRIP-13: privacy-safe offline read-only PWA).
 *
 * Strict privacy & compatibility rules:
 * 1. Immutable Next build chunks (/_next/static/**): cache-first in STATIC_CACHE.
 * 2. Icons & manifest (/icon.png, /apple-icon.png, /favicon.ico, /manifest.webmanifest):
 *    stale-while-revalidate in STATIC_CACHE so updates propagate cleanly.
 * 3. GET HTML navigations to / and /trips/<uuid>, plus explicit CACHE_TRIP messages from the app
 *    on client-side Next <Link> navigations and first-visit mount: network-first; updates
 *    TRIPS_CACHE on 200 HTML and serves the cached copy ONLY when fetch fails offline.
 * 4. NEVER intercepts or caches /api/** (polling, AI SSE streams, Auth.js, Gmail OAuth, mutations).
 * 5. Purges TRIPS_CACHE immediately on CLEAR_OFFLINE_CACHE, /sign-in navigation, 401, or
 *    opaqueredirect; deletes a specific trip from TRIPS_CACHE on 403/404/410 (revoked or deleted).
 */
const STATIC_CACHE = "field-notes-static-v1";
const TRIPS_CACHE = "field-notes-trips-v1";
const ALLOWED_CACHES = new Set([STATIC_CACHE, TRIPS_CACHE]);

const REVALIDATED_PATHS = new Set(["/icon.png", "/apple-icon.png", "/favicon.ico", "/manifest.webmanifest"]);
const TRIP_EXACT_RE = /^\/trips\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TRIP_PAGE_RE =
  /^\/trips\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\/items\/[0-9a-f-]+)?$/i;
const NEXT_STATIC_ASSET_RE = /\/_next\/static\/[^\s"'<>\\)]+/g;

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => !ALLOWED_CACHES.has(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

async function warmStaticAssetsFromHtml(html) {
  try {
    const matches = html.match(NEXT_STATIC_ASSET_RE);
    if (!matches || matches.length === 0) return;
    const unique = Array.from(new Set(matches)).slice(0, 60);
    const cache = await caches.open(STATIC_CACHE);
    await Promise.all(
      unique.map(async (assetPath) => {
        try {
          const req = new Request(self.location.origin + assetPath);
          if (await cache.match(req)) return;
          const res = await fetch(req, { credentials: "same-origin" });
          if (res.ok && res.status === 200) {
            await cache.put(req, res);
          }
        } catch {
          // Best-effort warming of static build chunks only.
        }
      }),
    );
  } catch {
    // Ignore warming errors.
  }
}

async function cacheTripPath(pathname) {
  if (typeof pathname !== "string" || !TRIP_EXACT_RE.test(pathname)) return;
  const cacheKey = new Request(self.location.origin + pathname);
  try {
    const response = await fetch(cacheKey, { credentials: "same-origin", redirect: "manual" });
    if (response.type === "opaqueredirect" || response.status === 401) {
      await caches.delete(TRIPS_CACHE);
      return;
    }
    if (response.status === 403 || response.status === 404 || response.status === 410) {
      const cache = await caches.open(TRIPS_CACHE);
      await cache.delete(cacheKey);
      return;
    }
    const contentType = response.headers.get("content-type") || "";
    if (response.ok && response.status === 200 && response.type === "basic" && contentType.includes("text/html")) {
      const cache = await caches.open(TRIPS_CACHE);
      const htmlCopy = response.clone();
      await cache.put(cacheKey, response);
      await warmStaticAssetsFromHtml(await htmlCopy.text());
    }
  } catch {
    // Ignore network failures when offline.
  }
}

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || typeof data !== "object") return;
  if (data.type === "CLEAR_OFFLINE_CACHE") {
    const work = caches.delete(TRIPS_CACHE).then(() => {
      if (event.ports && event.ports[0]) {
        event.ports[0].postMessage({ cleared: true });
      }
    });
    event.waitUntil(work);
    return;
  }
  if (data.type === "CACHE_TRIP" && typeof data.url === "string") {
    const work = cacheTripPath(data.url).then(() => {
      if (event.ports && event.ports[0]) {
        event.ports[0].postMessage({ cached: true });
      }
    });
    event.waitUntil(work);
  }
});

function isCacheableNavigation(pathname) {
  return pathname === "/" || TRIP_PAGE_RE.test(pathname);
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never intercept API endpoints (Auth.js, TRIP-11 revision polling, AI SSE, Gmail OAuth, mutations).
  if (url.pathname.startsWith("/api/")) return;

  // Immutable content-hashed Next static chunks: cache-first.
  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(
      caches.open(STATIC_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        const response = await fetch(request);
        if (response.ok && response.status === 200) {
          await cache.put(request, response.clone()).catch(() => {});
        }
        return response;
      }),
    );
    return;
  }

  // Manifest and icons: stale-while-revalidate so updates propagate cleanly.
  if (REVALIDATED_PATHS.has(url.pathname)) {
    event.respondWith(
      caches.open(STATIC_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        const networkPromise = fetch(request)
          .then(async (response) => {
            if (response.ok && response.status === 200) {
              await cache.put(request, response.clone()).catch(() => {});
            }
            return response;
          })
          .catch(() => cached);
        if (cached) {
          event.waitUntil(networkPromise);
          return cached;
        }
        return (await networkPromise) || new Response("", { status: 503 });
      }),
    );
    return;
  }

  // Only handle top-level HTML document navigations for offline trip viewing.
  if (request.mode !== "navigate") return;

  // Navigating to /sign-in clears any cached private trip pages immediately.
  if (url.pathname.startsWith("/sign-in")) {
    event.waitUntil(caches.delete(TRIPS_CACHE));
    return;
  }

  if (!isCacheableNavigation(url.pathname)) return;

  const cacheKey = new Request(url.origin + url.pathname);

  event.respondWith(
    (async () => {
      try {
        const response = await fetch(request);
        if (response.type === "opaqueredirect" || response.status === 401) {
          await caches.delete(TRIPS_CACHE);
          return response;
        }
        if (response.status === 403 || response.status === 404 || response.status === 410) {
          const cache = await caches.open(TRIPS_CACHE);
          await cache.delete(cacheKey);
          return response;
        }
        const contentType = response.headers.get("content-type") || "";
        if (response.ok && response.status === 200 && contentType.includes("text/html")) {
          const cache = await caches.open(TRIPS_CACHE);
          await cache.put(cacheKey, response.clone()).catch(() => {});
        }
        return response;
      } catch {
        const cache = await caches.open(TRIPS_CACHE);
        const saved = (await cache.match(cacheKey)) || (await cache.match(request));
        if (saved) return saved;
        return new Response("Offline — this trip has not been saved for offline viewing yet.", {
          status: 503,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      }
    })(),
  );
});
