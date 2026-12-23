import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TIMEOUT } from "@/lib/connection";

vi.mock("@/lib/outbox-client", () => ({ outbox: { settle: vi.fn() }, useWaitingCount: () => 0 }));

const manifest = {
  build: "build",
  assets: ["/_next/static/app.js"],
  dashboardCovers: ["/api/trips/1/cover?v=a"],
  trips: [],
  map: {},
};

describe("saving for offline (TRIP-13)", () => {
  const asked: { url: string; init: RequestInit }[] = [];

  beforeEach(() => {
    asked.length = 0;
    vi.useFakeTimers();
    vi.resetModules();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubGlobal("window", { setTimeout, addEventListener() {}, caches: {} });
    vi.stubGlobal("document", { documentElement: { hasAttribute: () => false } });
    vi.stubGlobal("localStorage", { getItem: () => null });
    vi.stubGlobal("navigator", {
      onLine: true,
      connection: { saveData: true },
      locks: { request: (_: string, work: () => Promise<void>) => work() },
    });
    const empty = { match: async () => undefined, put: async () => {}, keys: async () => [], delete: async () => true };
    vi.stubGlobal("caches", { open: async () => empty });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const serve = (answer: (url: string, init: RequestInit) => Promise<Response>) =>
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      asked.push({ url, init });
      return answer(url, init);
    });
  const reply = async (url: string) =>
    url.startsWith("/api/offline")
      ? Response.json(manifest)
      : new Response("", { headers: { "Content-Type": "text/html" } });

  it("asks past the HTTP cache, except for files whose address names their content", async () => {
    serve(reply);
    const { saveAll } = await import("@/lib/offline/save");
    await saveAll();
    expect(asked.map(({ url, init }) => [url, init.cache])).toEqual([
      ["/api/offline?", "no-store"],
      ["/_next/static/app.js", "default"],
      ["/", "no-store"],
      ["/api/trips/1/cover?v=a", "default"],
    ]);
  });

  it("asks for a saved trip's forecast only once the trip is saved and settled (TRIP-20)", async () => {
    const saved = {
      ...manifest,
      trips: [{ id: "7", title: "Kauaʻi", startDate: "2026-12-22", points: [], covers: [] }],
    };
    serve(async (url) => {
      if (url.startsWith("/api/offline")) return Response.json(saved);
      if (url === "/api/trips/7/weather") return Response.json({ forecast: null });
      return new Response("", { headers: { "Content-Type": "text/html", "x-server-time": "5" } });
    });
    const { outbox } = await import("@/lib/outbox-client");
    vi.mocked(outbox.settle).mockImplementation(async () => void asked.push({ url: "settled", init: {} }));
    const { saveAll } = await import("@/lib/offline/save");
    await saveAll();
    expect(asked.map((a) => a.url).slice(-3)).toEqual(["/trips/7", "settled", "/api/trips/7/weather"]);
  });

  it.each(["/_next/static/app.js", "/api/trips/1/cover?v=a"])(
    "lets go of the lock when %s is never answered",
    async (hung) => {
      serve((url, init) =>
        url === hung
          ? new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(new Error("aborted"))))
          : reply(url),
      );
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const { saveAll } = await import("@/lib/offline/save");
      let done = false;
      void saveAll().then(() => (done = true));
      await vi.advanceTimersByTimeAsync(TIMEOUT.file);
      expect(done).toBe(true);
    },
  );
});
