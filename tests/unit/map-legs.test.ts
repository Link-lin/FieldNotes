import { describe, expect, it } from "vitest";
import type { Stop } from "@/features/trips/trip-days";
import {
  buildMapLegPlan,
  formatMapDistanceNote,
  isSafeInterDayOverlandRoute,
  routeLegCacheKey,
} from "@/features/trips/TripPage/MapPanel/map-legs";
import type { RouteLegResult } from "@/shared/route-geometry";

function stop(n: number, name: string, day: string, lat: number, lon: number, flight = false): Stop {
  return {
    id: `stop-${n}`,
    n,
    name,
    day,
    dayLabel: day,
    lat,
    lon,
    need: false,
    flight,
    airport: flight ? "KOA" : null,
  };
}

describe("Whole trip same-island overland routing", () => {
  const mauiLast = stop(10, "Road to Hana", "2026-11-18", 20.7574, -155.9885, false);
  const koaArrival = stop(11, "Arrive KOA", "2026-11-19", 19.7388, -156.0456, true);
  const greenwell = stop(12, "Greenwell Farms", "2026-11-20", 19.5008, -155.9182, false);
  const volcano = stop(13, "Volcanoes National Park", "2026-11-21", 19.4194, -155.2885, false);
  const hilo = stop(14, "Rainbow Falls", "2026-11-21", 19.7192, -155.1095, false);
  const waimea = stop(15, "Village Burger Waimea", "2026-11-22", 20.0235, -155.6725, false);

  const stops = [mauiLast, koaArrival, greenwell, volcano, hilo, waimea];

  it("queues uncached inter-day Big Island legs while skipping Maui -> KOA flight transitions", () => {
    const plan = buildMapLegPlan(stops, true, "drive", () => null);
    // Uncached legs: KOA->Greenwell, Greenwell->Volcano, Volcano->Hilo (same-day), Hilo->Waimea
    expect(plan.uncached).toHaveLength(4);
    expect(plan.uncached.map((u) => u.key)).toEqual([
      routeLegCacheKey("drive", koaArrival, greenwell),
      routeLegCacheKey("drive", greenwell, volcano),
      routeLegCacheKey("drive", volcano, hilo),
      routeLegCacheKey("drive", hilo, waimea),
    ]);
    // Only same-day Volcano -> Hilo is included before inter-day routes resolve.
    expect(plan.vectorRouteLegs).toHaveLength(1);
    expect(plan.vectorRouteLegs[0]?.interDay).toBeUndefined();
    expect(plan.groundCount).toBe(1);
    expect(plan.driveDurations.size).toBe(0);
  });

  it("includes drawn interDay Big Island road legs in Whole trip totals while keeping StopList and PLAN-8 driveDurations same-day", () => {
    const cache = new Map<string, RouteLegResult>();
    const setRouted = (from: Stop, to: Stop, distanceKm: number, durationMinutes: number) => {
      // Multi-point overland polyline with < 15 km steps
      const points: Array<[number, number]> = [[from.lon, from.lat]];
      for (let step = 1; step <= 10; step++) {
        const t = step / 10;
        points.push([from.lon + (to.lon - from.lon) * t, from.lat + (to.lat - from.lat) * t + (step === 5 ? 0.01 : 0)]);
      }
      cache.set(routeLegCacheKey("drive", from, to), {
        coordinates: points,
        distanceKm,
        durationMinutes,
        routed: true,
        provider: "osrm",
      });
    };

    setRouted(koaArrival, greenwell, 34, 42);
    setRouted(greenwell, volcano, 118, 105);
    setRouted(volcano, hilo, 46, 48);
    setRouted(hilo, waimea, 89, 75);

    const plan = buildMapLegPlan(stops, true, "drive", (k) => cache.get(k) ?? null);
    expect(plan.vectorRouteLegs).toHaveLength(4);
    expect(plan.vectorRouteLegs.map((l) => Boolean(l.interDay))).toEqual([true, true, false, true]);
    expect(plan.groundCount).toBe(4);
    expect(plan.routedCount).toBe(4);
    expect(plan.totalKm).toBe(287);
    expect(plan.totalDurationMin).toBe(270);
    expect(plan.allHaveDuration).toBe(true);
    expect(plan.driveDurations.size).toBe(1);
    expect(plan.driveDurations.get(`${volcano.id}->${hilo.id}`)).toBe(48);
    expect(plan.stopListLegs.filter((l) => l.same)).toHaveLength(1);
    expect(
      formatMapDistanceNote(plan, {
        all: true,
        mapMode: "vector",
        travelMode: "drive",
        formatKm: (v) => `${Math.round(v)} km`,
      }),
    ).toBe(
      "Driving: about 287 km · ~270 min total by road across overland legs (OpenStreetMap routing). Flights are not counted.",
    );
  });

  it("always routes Whole trip in drive mode even if walk is passed", () => {
    const plan = buildMapLegPlan(stops, true, "walk", () => null);
    expect(plan.uncached.length).toBeGreaterThan(0);
    expect(plan.uncached.every((u) => u.key.startsWith("drive:"))).toBe(true);
  });

  it("never renders unrouted, excessive-detour, or > 15 km water-jump inter-day legs", () => {
    const unrouted: RouteLegResult = {
      coordinates: [
        [-156.0, 20.7],
        [-156.0, 19.7],
      ],
      distanceKm: 111,
      durationMinutes: null,
      routed: false,
      provider: "straight",
    };
    expect(isSafeInterDayOverlandRoute(unrouted, 111)).toBe(false);

    const ferryJump: RouteLegResult = {
      coordinates: [
        [-156.68, 20.88],
        [-156.92, 20.83], // ~25 km jump across channel
      ],
      distanceKm: 26,
      durationMinutes: 60,
      routed: true,
      provider: "osrm",
    };
    expect(isSafeInterDayOverlandRoute(ferryJump, 26)).toBe(false);

    const hugeDetour: RouteLegResult = {
      coordinates: [
        [-155.9, 19.5],
        [-155.89, 19.51],
        [-155.88, 19.52],
      ],
      distanceKm: 200,
      durationMinutes: 180,
      routed: true,
      provider: "osrm",
    };
    expect(isSafeInterDayOverlandRoute(hugeDetour, 10)).toBe(false);
  });

  it("keeps single-day mode 100% same-day only", () => {
    const dayStops = [volcano, hilo];
    const plan = buildMapLegPlan(dayStops, false, "drive", () => null);
    expect(plan.uncached).toHaveLength(1);
    expect(plan.vectorRouteLegs).toHaveLength(1);
    expect(plan.vectorRouteLegs[0]?.interDay).toBeUndefined();
  });
});
