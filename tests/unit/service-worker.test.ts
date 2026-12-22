import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** public/sw.js run with a fake browser around it; returns what it did with a navigation to `path`. */
async function navigate(path: string) {
  const origin = "https://notes.test";
  const fetched: RequestInit[] = [];
  let listener: (event: unknown) => void = () => {};
  const self = {
    location: { origin },
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      if (type === "fetch") listener = fn;
    },
  };
  const caches = { open: async () => ({ match: async () => undefined, put: async () => {}, keys: async () => [] }) };
  const fetch = async (_: unknown, init: RequestInit = {}) => {
    fetched.push(init);
    return new Response("ok");
  };
  new Function("self", "caches", "fetch", readFileSync("public/sw.js", "utf8"))(self, caches, fetch);
  let answer: Promise<Response> | undefined;
  listener({
    request: { method: "GET", mode: "navigate", url: origin + path },
    respondWith: (response: Promise<Response>) => (answer = response),
    waitUntil: () => {},
  });
  await answer;
  return fetched;
}

describe("service worker (TRIP-13)", () => {
  const trip = "/trips/0b0e7a52-93c5-4f6e-8b0a-3f1f6c1d2e3a";

  it.each(["/", trip, `${trip}/items/0b0e7a52-93c5-4f6e-8b0a-3f1f6c1d2e3b`])(
    "asks for %s past the HTTP cache, and not for ever",
    async (path) => {
      const [init, ...others] = await navigate(path);
      expect(others).toEqual([]);
      expect(init!.cache).toBe("no-store");
      expect(init!.signal).toBeInstanceOf(AbortSignal);
    },
  );
});
