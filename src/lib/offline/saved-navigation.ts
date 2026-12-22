import { connection } from "@/lib/connection";
import { CACHE } from "./caches";

/**
 * TRIP-13: going to a page that is saved on the device never waits on a bad network. Without one, and after 3 s of a
 * slow one, the address is loaded as a whole page, which the service worker answers from the copy. A refresh of the page
 * on screen never goes this way: it waits as long as it takes, because loading again would lose what is being typed.
 */
const PATIENCE = 3000;
const EVENT = /^(\/trips\/[0-9a-f-]{36})\/items\/([0-9a-f-]{36})$/i;

export type NavigationEnv = {
  isOnline: () => boolean;
  origin: () => string;
  isSaved: (pathname: string) => Promise<boolean>;
  /** The new page is still only its placeholder. */
  loading: () => boolean;
  load: (url: string, replace: boolean) => void;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (id: unknown) => void;
};

export function createSavedNavigation(env: NavigationEnv) {
  let onScreen: string | null = null;
  let latest = 0;
  let timer: unknown = null;

  /** Where the saved copy of `url` is, if there is one. An event's page is opened in its saved trip. */
  async function savedAddress(url: URL): Promise<string | null> {
    if (await env.isSaved(url.pathname)) return url.href;
    const [, trip, item] = EVENT.exec(url.pathname) ?? [];
    return trip && (await env.isSaved(trip)) ? new URL(`${trip}?event=${item}`, url).href : null;
  }

  return {
    /** The router is showing the page at `pathname`. */
    shown(pathname: string) {
      onScreen = pathname;
    },
    /** The router has been asked to go to `href`. */
    async start(href: string, type: "push" | "replace" | "traverse") {
      const mine = ++latest;
      env.clearTimeout(timer);
      const url = new URL(href, env.origin());
      if (url.origin !== env.origin() || url.pathname === onScreen) return;
      const replace = type !== "push";
      if (!env.isOnline()) {
        // Nothing can arrive: a saved copy, or else the page that says what is saved.
        const address = (await savedAddress(url)) ?? url.href;
        if (mine === latest) env.load(address, replace);
        return;
      }
      timer = env.setTimeout(async () => {
        const address = await savedAddress(url);
        const arrived = onScreen === url.pathname && !env.loading();
        if (address && mine === latest && !arrived) env.load(address, replace);
      }, PATIENCE);
    },
  };
}

export const savedNavigation = createSavedNavigation({
  isOnline: connection.isOnline,
  origin: () => window.location.origin,
  isSaved: async (pathname) =>
    "caches" in window && !!(await (await caches.open(CACHE.private)).match(pathname, { ignoreVary: true })),
  loading: () => !!document.querySelector("[data-page-loading]"),
  load: (url, replace) => (replace ? window.location.replace(url) : window.location.assign(url)),
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: (id) => window.clearTimeout(id as number),
});
