import { useSyncExternalStore } from "react";

/**
 * TRIP-13: whether the server can be reached. `navigator.onLine` only says a network exists, not that it works, so the
 * answer also comes from how requests go: offline when the browser says so or a request gets no answer in time, online
 * again on the first answer of any kind. This module is the only reader of `navigator.onLine`.
 */
export const TIMEOUT = { check: 5000, save: 8000, file: 60_000 } as const;
const PROBE = { first: 3000, max: 30_000 } as const;
const NO_BODY = new Set([101, 103, 204, 205, 304]);

export type ConnectionEnv = {
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (id: unknown) => void;
  visible: () => boolean;
  browserOnline: () => boolean;
};

export function createConnection(env: ConnectionEnv) {
  let online = env.browserOnline();
  const listeners = new Set<() => void>();
  let pollers = 0;
  let timer: unknown = null;
  let delay: number = PROBE.first;

  function set(next: boolean) {
    if (next === online) return;
    online = next;
    delay = PROBE.first;
    probeLater();
    listeners.forEach((l) => l());
  }

  /**
   * A request with a time limit, whose outcome also tells us whether we are connected. The limit covers the whole
   * answer: it is read before this resolves, so no caller can be left waiting on a reply that never finishes. A reply
   * that is meant to stream does not go through here.
   *
   * It stays out of the browser's HTTP cache, which lets one request at a time fill an entry: a later one would wait
   * behind a request on a dead network. Only an address that names its content should ask for the cache.
   */
  async function request(input: string, init: RequestInit = {}, timeoutMs: number | null = TIMEOUT.save) {
    const abort = new AbortController();
    const limit = timeoutMs === null ? null : env.setTimeout(() => abort.abort(), timeoutMs);
    init.signal?.addEventListener("abort", () => abort.abort());
    try {
      const res = await env.fetch(input, { cache: "no-store", ...init, signal: abort.signal });
      set(true);
      // A redirect that was not to be followed has nothing to read, and can't be copied.
      if (res.status === 0) return res;
      const body = NO_BODY.has(res.status) ? null : await res.arrayBuffer();
      return new Response(body, res);
    } catch (err) {
      // A request its caller gave up on says nothing about the network.
      if (!init.signal?.aborted) set(false);
      throw err;
    } finally {
      if (limit !== null) env.clearTimeout(limit);
    }
  }

  const check = () =>
    request("/api/health", { credentials: "same-origin" }, TIMEOUT.check).then(
      () => true,
      () => false,
    );

  // There is one poller: a page's revision check where there is one (`claimPolling`), else this probe.
  function probeLater() {
    if (timer !== null) env.clearTimeout(timer);
    timer = null;
    if (online || pollers > 0) return;
    timer = env.setTimeout(async () => {
      timer = null;
      if (env.visible()) await check();
      delay = Math.min(delay * 2, PROBE.max);
      probeLater();
    }, delay);
  }
  probeLater();

  return {
    isOnline: () => online,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    request,
    check,
    /** The browser's own events: it knows at once when there is no network, but not whether one works. */
    browserChanged() {
      if (!env.browserOnline()) set(false);
      else if (!online) void check();
    },
    claimPolling() {
      pollers += 1;
      probeLater();
      return () => {
        pollers -= 1;
        probeLater();
      };
    },
  };
}

const browser = typeof window !== "undefined";

/** The service worker marks a page it serves from the copy on the device (public/sw.js). */
export const isSavedCopy = () => browser && document.documentElement.hasAttribute("data-saved-copy");

export const connection = createConnection({
  fetch: (input, init) => fetch(input, init),
  setTimeout: (fn, ms) => (browser ? window.setTimeout(fn, ms) : setTimeout(fn, ms)),
  clearTimeout: (id) => clearTimeout(id as number),
  visible: () => browser && document.visibilityState === "visible",
  browserOnline: () => !browser || (navigator.onLine !== false && !isSavedCopy()),
});

if (browser) {
  window.addEventListener("online", connection.browserChanged);
  window.addEventListener("offline", connection.browserChanged);
  // A saved copy was served because the server was slow or gone; find out which without waiting for the next probe.
  if (isSavedCopy() && navigator.onLine !== false) void connection.check();
}

export function useOnline(): boolean {
  return useSyncExternalStore(connection.subscribe, connection.isOnline, () => true);
}
