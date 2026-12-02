/**
 * Field Notes Service Worker (TRIP-13: privacy-safe offline read-only PWA).
 *
 * Strict privacy & compatibility rules:
 * 1. Static build assets (/_next/static/**, app icons, manifest): cache-first in STATIC_CACHE.
 * 2. GET HTML navigations to / and /trips/<uuid>: network-first; updates TRIPS_CACHE on 200 HTML
 *    and serves the cached copy ONLY when fetch fails offline.
 * 3. NEVER intercepts or caches /api/** (polling, AI SSE streams, Auth.js, Gmail OAuth, mutations).
 * 4. Purges TRIPS_CACHE immediately on CLEAR_OFFLINE_CACHE message, 401 response, or redirect/nav to /sign-in.
 */
const STATIC_CACHE = "field-notes-static-v1";
const TRIPS_CACHE = "field-notes-trips-v1";
const ALLOWED_CACHES = new Set([STATIC_CACHE, TRIPS_CACHE]);

const STATIC_PATHS = new Set(["/icon.png", "/apple-icon.png", "/favicon.ico", "/manifest.webmanifest"]);
const TRIP_PAGE_RE =
  /^\/trips\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\/items\/[0-9a-f-]+)?$/i;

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

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "CLEAR_OFFLINE_CACHE") {
    const work = caches.delete(TRIPS_CACHE).then(() => {
      if (event.ports && event.ports[0]) {
        event.ports[0].postMessage({ cleared: true });
      }
    });
    event.waitUntil(work);
  }
});

function isStaticAsset(pathname) {
  return pathname.startsWith("/_next/static/") || STATIC_PATHS.has(pathname);
}

function isCacheableNavigation(pathname) {
  return pathname === "/" || TRIP_PAGE_RE.test(pathname);
}

function isSignInUrl(urlString) {
  try {
    return new URL(urlString).pathname.startsWith("/sign-in");
  } catch {
    return false;
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never intercept API endpoints (Auth.js, TRIP-11 revision polling, AI SSE, Gmail OAuth, mutations).
  if (url.pathname.startsWith("/api/")) return;

  // Cache-first for immutable static build assets and icons.
  if (isStaticAsset(url.pathname)) {
    event.respondWith(
      caches.open(STATIC_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        const response = await fetch(request);
        if (response.ok && response.status === 200) {
          cache.put(request, response.clone()).catch(() => {});
        }
        return response;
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
        if (response.status === 401 || (response.redirected && isSignInUrl(response.url))) {
          await caches.delete(TRIPS_CACHE);
          return response;
        }
        const contentType = response.headers.get("content-type") || "";
        if (response.ok && response.status === 200 && contentType.includes("text/html")) {
          const cache = await caches.open(TRIPS_CACHE);
          cache.put(cacheKey, response.clone()).catch(() => {});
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
