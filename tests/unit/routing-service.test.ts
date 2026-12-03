import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearRouteCacheForTests, resolveRouteLeg, resolveRouteLegs } from "@/server/modules/places/routing.service";

const WAIKIKI: [number, number] = [21.2766, -157.8271];
const DIAMOND_HEAD: [number, number] = [21.2619, -157.806];
const HNL: [number, number] = [21.31839, -157.92567];
const KOA: [number, number] = [19.7388, -156.0456];

describe("routing.service", () => {
  beforeEach(() => {
    clearRouteCacheForTests();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  afterEach(() => {
    clearRouteCacheForTests();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("uses Geoapify Routing API when GEOAPIFY_API_KEY is set and parses LineString/MultiLineString", async () => {
    vi.stubEnv("GEOAPIFY_API_KEY", "test-geo-key");
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              properties: { distance: 3450, time: 520 },
              geometry: {
                type: "MultiLineString",
                coordinates: [
                  [
                    [-157.8271, 21.2766],
                    [-157.815, 21.269],
                  ],
                  [
                    [-157.815, 21.269],
                    [-157.806, 21.2619],
                  ],
                ],
              },
            },
          ],
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const res = await resolveRouteLeg("drive", { from: WAIKIKI, to: DIAMOND_HEAD });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, init] = fetchMock.mock.calls[0]!;
    expect(String(calledUrl)).toContain("https://api.geoapify.com/v1/routing?");
    expect(String(calledUrl)).toContain(`waypoints=${WAIKIKI[0]},${WAIKIKI[1]}|${DIAMOND_HEAD[0]},${DIAMOND_HEAD[1]}`);
    expect(String(calledUrl)).toContain("mode=drive");
    expect(String(calledUrl)).toContain("apiKey=test-geo-key");
    expect((init as RequestInit).cache).toBe("no-store");

    expect(res).toEqual({
      coordinates: [
        [-157.8271, 21.2766],
        [-157.815, 21.269],
        [-157.815, 21.269],
        [-157.806, 21.2619],
      ],
      distanceKm: 3.45,
      durationMinutes: 9,
      routed: true,
      provider: "geoapify",
    });
  });

  it("falls back to OSRM when GEOAPIFY_API_KEY is unset and respects walk/drive profiles", async () => {
    vi.stubEnv("GEOAPIFY_API_KEY", "");
    vi.stubEnv("ROUTING_BASE_URL", "https://osrm.example.test/");

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          code: "Ok",
          routes: [
            {
              distance: 2800,
              duration: 1890,
              geometry: {
                type: "LineString",
                coordinates: [
                  [-157.8271, 21.2766],
                  [-157.818, 21.271],
                  [-157.806, 21.2619],
                ],
              },
            },
          ],
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const res = await resolveRouteLeg("walk", { from: WAIKIKI, to: DIAMOND_HEAD });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl] = fetchMock.mock.calls[0]!;
    expect(String(calledUrl)).toBe(
      `https://osrm.example.test/route/v1/foot/${WAIKIKI[1]},${WAIKIKI[0]};${DIAMOND_HEAD[1]},${DIAMOND_HEAD[0]}?overview=full&geometries=geojson`,
    );
    expect(res).toEqual({
      coordinates: [
        [-157.8271, 21.2766],
        [-157.818, 21.271],
        [-157.806, 21.2619],
      ],
      distanceKm: 2.8,
      durationMinutes: 32,
      routed: true,
      provider: "osrm",
    });
  });

  it("serves subsequent identical mode+coord legs from LRU cache with zero upstream fetches", async () => {
    vi.stubEnv("GEOAPIFY_API_KEY", "");
    vi.stubEnv("ROUTING_BASE_URL", "https://osrm.example.test");
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            code: "Ok",
            routes: [
              {
                distance: 1500,
                duration: 300,
                geometry: {
                  type: "LineString",
                  coordinates: [
                    [-157.8271, 21.2766],
                    [-157.806, 21.2619],
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        ),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const first = await resolveRouteLeg("drive", { from: WAIKIKI, to: DIAMOND_HEAD });
    first.coordinates.push([0, 0]); // Mutating returned array must not corrupt cache.
    const second = await resolveRouteLeg("drive", { from: WAIKIKI, to: DIAMOND_HEAD });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(second.coordinates).toHaveLength(2);

    // Different mode misses cache and fetches separately.
    await resolveRouteLeg("walk", { from: WAIKIKI, to: DIAMOND_HEAD });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("rounds 6-decimal doorstep coordinates to 4 decimals before caching and upstream calls", async () => {
    vi.stubEnv("GEOAPIFY_API_KEY", "");
    vi.stubEnv("ROUTING_BASE_URL", "https://osrm.example.test");
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          code: "Ok",
          routes: [
            {
              distance: 1100,
              duration: 180,
              geometry: {
                type: "LineString",
                coordinates: [
                  [-157.833, 21.2783],
                  [-157.806, 21.2619],
                ],
              },
            },
          ],
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    await resolveRouteLeg("drive", { from: [21.278251, -157.832959], to: [21.261912, -157.806031] });
    // Second call within same 4-decimal bucket hits the cache cleanly with zero extra fetches.
    await resolveRouteLeg("drive", { from: [21.27826, -157.83297], to: [21.26192, -157.80604] });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]![0])).toBe(
      "https://osrm.example.test/route/v1/driving/-157.833,21.2783;-157.806,21.2619?overview=full&geometries=geojson",
    );
  });

  it("uses routing.openstreetmap.de pedestrian/car servers with drive fallback and 1s public pacing when unset", async () => {
    vi.stubEnv("GEOAPIFY_API_KEY", "");
    vi.stubEnv("ROUTING_BASE_URL", "");
    vi.useFakeTimers({ now: 1_700_000_000_000 });

    const fetchMock = vi
      .fn()
      // walk -> routed-foot succeeds
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: "Ok",
            routes: [
              {
                distance: 2500,
                duration: 1800,
                geometry: {
                  type: "LineString",
                  coordinates: [
                    [-157.8271, 21.2766],
                    [-157.806, 21.2619],
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        ),
      )
      // drive -> routed-car fails -> falls back to project-osrm.org
      .mockResolvedValueOnce(new Response("down", { status: 503 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: "Ok",
            routes: [
              {
                distance: 2800,
                duration: 420,
                geometry: {
                  type: "LineString",
                  coordinates: [
                    [-157.8271, 21.2766],
                    [-157.806, 21.2619],
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    const walkPromise = resolveRouteLeg("walk", { from: WAIKIKI, to: DIAMOND_HEAD });
    await vi.runAllTimersAsync();
    const walkRes = await walkPromise;
    expect(walkRes).toMatchObject({ routed: true, durationMinutes: 30, provider: "osrm" });
    expect(String(fetchMock.mock.calls[0]![0])).toContain(
      "https://routing.openstreetmap.de/routed-foot/route/v1/foot/",
    );

    const drivePromise = resolveRouteLeg("drive", { from: WAIKIKI, to: DIAMOND_HEAD });
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(1000);
    const driveRes = await drivePromise;
    expect(driveRes).toMatchObject({ routed: true, durationMinutes: 7, provider: "osrm" });
    expect(String(fetchMock.mock.calls[1]![0])).toContain(
      "https://routing.openstreetmap.de/routed-car/route/v1/driving/",
    );
    expect(String(fetchMock.mock.calls[2]![0])).toContain("https://router.project-osrm.org/route/v1/driving/");
  });

  it("short-circuits < 0.03 km (same spot) and > 250 km (inter-island) without calling fetch", async () => {
    vi.stubEnv("GEOAPIFY_API_KEY", "test-geo-key");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const sameSpot = await resolveRouteLeg("drive", { from: WAIKIKI, to: [21.27661, -157.82711] });
    expect(sameSpot.routed).toBe(false);
    expect(sameSpot.provider).toBe("straight");
    expect(sameSpot.durationMinutes).toBeNull();
    expect(sameSpot.coordinates).toHaveLength(2);

    const interIsland = await resolveRouteLeg("drive", { from: HNL, to: KOA });
    expect(interIsland.routed).toBe(false);
    expect(interIsland.provider).toBe("straight");
    expect(interIsland.durationMinutes).toBeNull();
    expect(interIsland.distanceKm).toBeGreaterThan(250);
    expect(interIsland.coordinates.length).toBeGreaterThan(2);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("skips OSRM when ROUTING_BASE_URL is off or uses a non-http(s) scheme", async () => {
    vi.stubEnv("GEOAPIFY_API_KEY", "");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    vi.stubEnv("ROUTING_BASE_URL", "off");
    const offRes = await resolveRouteLeg("drive", { from: WAIKIKI, to: DIAMOND_HEAD });
    expect(offRes.routed).toBe(false);
    expect(offRes.provider).toBe("straight");

    vi.stubEnv("ROUTING_BASE_URL", "file:///etc/passwd");
    const badProtoRes = await resolveRouteLeg("drive", { from: WAIKIKI, to: DIAMOND_HEAD });
    expect(badProtoRes.routed).toBe(false);
    expect(badProtoRes.provider).toBe("straight");

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("caches transient upstream failures for 30s without stampeding and recovers once expired", async () => {
    vi.stubEnv("GEOAPIFY_API_KEY", "");
    vi.stubEnv("ROUTING_BASE_URL", "https://osrm.example.test");
    vi.useFakeTimers({ now: 1_700_000_000_000 });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("upstream error", { status: 500 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: "Ok",
            routes: [
              {
                distance: 2000,
                duration: 420,
                geometry: {
                  type: "LineString",
                  coordinates: [
                    [-157.8271, 21.2766],
                    [-157.806, 21.2619],
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    const errRes = await resolveRouteLeg("drive", { from: WAIKIKI, to: DIAMOND_HEAD });
    expect(errRes).toMatchObject({ routed: false, provider: "straight", durationMinutes: null });

    // Immediate retry within 30s uses short negative cache (no upstream stampede).
    const negCachedRes = await resolveRouteLeg("drive", { from: WAIKIKI, to: DIAMOND_HEAD });
    expect(negCachedRes).toMatchObject({ routed: false, provider: "straight", durationMinutes: null });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // After 30s negative TTL expires, the leg recovers cleanly from upstream.
    vi.advanceTimersByTime(30_001);
    const recovered = await resolveRouteLeg("drive", { from: WAIKIKI, to: DIAMOND_HEAD });
    expect(recovered).toMatchObject({ routed: true, provider: "osrm", durationMinutes: 7 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("resolves legs with bounded concurrency (<= 5 in flight) and preserves order", async () => {
    vi.stubEnv("GEOAPIFY_API_KEY", "");
    vi.stubEnv("ROUTING_BASE_URL", "https://osrm.example.test");
    let inFlight = 0;
    let maxInFlight = 0;

    const fetchMock = vi.fn().mockImplementation((url: string) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const match = /;(-?\d+\.\d+),(-?\d+\.\d+)\?/.exec(String(url));
      const lon = match ? Number(match[1]) : -157.8;
      const lat = match ? Number(match[2]) : 21.26;
      return new Promise<Response>((resolve) => {
        setTimeout(() => {
          inFlight -= 1;
          resolve(
            new Response(
              JSON.stringify({
                code: "Ok",
                routes: [
                  {
                    distance: 1000,
                    duration: 120,
                    geometry: {
                      type: "LineString",
                      coordinates: [
                        [-157.8271, 21.2766],
                        [lon, lat],
                      ],
                    },
                  },
                ],
              }),
              { status: 200 },
            ),
          );
        }, 10);
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const legs = Array.from({ length: 12 }, (_, idx) => ({
      from: WAIKIKI,
      to: [21.26 + idx * 0.001, -157.81 - idx * 0.001] as [number, number],
    }));

    const results = await resolveRouteLegs("drive", legs);
    expect(results).toHaveLength(12);
    expect(maxInFlight).toBeLessThanOrEqual(5);
    expect(maxInFlight).toBeGreaterThan(1);
    for (let i = 0; i < legs.length; i++) {
      expect(results[i]!.routed).toBe(true);
      expect(results[i]!.coordinates[1]![0]).toBeCloseTo(legs[i]!.to[1], 3);
      expect(results[i]!.coordinates[1]![1]).toBeCloseTo(legs[i]!.to[0], 3);
    }
  });
});
