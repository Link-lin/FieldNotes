import { describe, expect, it } from "vitest";
import type { Stop } from "@/features/trips/trip-days";
import {
  buildMapLegPlan,
  buildWholeTripFlightArcs,
  formatMapDistanceNote,
  isSafeInterDayOverlandRoute,
  mapSummary,
  routeLegCacheKey,
} from "@/features/trips/TripPage/MapPanel/map-legs";
import type { PlanItemDTO } from "@/shared/dto";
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

  it("routes morning stayAnchor ground legs for PathStrip & map while omitting them from PLAN-8 driveDurations", () => {
    const hotelAnchor: Stop = {
      ...stop(1, "Kona Seaside Hotel", "2026-11-20", 19.6401, -155.9969),
      stayAnchor: true,
    };
    const dayVolcano: Stop = { ...volcano, day: "2026-11-20" };
    const dayStops = [hotelAnchor, greenwell, dayVolcano];
    const cache = new Map<string, RouteLegResult>();
    cache.set(routeLegCacheKey("drive", hotelAnchor, greenwell), {
      coordinates: [
        [hotelAnchor.lon, hotelAnchor.lat],
        [greenwell.lon, greenwell.lat],
      ],
      distanceKm: 18,
      durationMinutes: 22,
      routed: true,
      provider: "osrm",
    });
    cache.set(routeLegCacheKey("drive", greenwell, dayVolcano), {
      coordinates: [
        [greenwell.lon, greenwell.lat],
        [dayVolcano.lon, dayVolcano.lat],
      ],
      distanceKm: 118,
      durationMinutes: 105,
      routed: true,
      provider: "osrm",
    });

    const plan = buildMapLegPlan(dayStops, false, "drive", (k) => cache.get(k) ?? null);
    expect(plan.vectorRouteLegs).toHaveLength(2);
    expect(plan.pathLegs[1]).toMatchObject({
      s: greenwell,
      same: true,
      d: 18,
      durationMinutes: 22,
      routed: true,
    });
    expect(plan.driveDurations.has(`${hotelAnchor.id}->${greenwell.id}`)).toBe(false);
    expect(plan.driveDurations.get(`${greenwell.id}->${dayVolcano.id}`)).toBe(105);
  });
});

function flightItem(
  id: string,
  depCode: string,
  dep: [number, number] | null,
  arrCode: string,
  arr: [number, number] | null,
  opts?: { timelineDate?: string | null; unpinnedDraft?: boolean },
): PlanItemDTO {
  return {
    id,
    type: "flight",
    title: `${depCode} → ${arrCode}`,
    timelineDate: opts?.timelineDate === undefined ? "2026-11-19" : opts.timelineDate,
    coordinates: opts?.unpinnedDraft || !arr ? null : { latitude: arr[0], longitude: arr[1], source: "airport" },
    flightDetails: {
      plannedDepartureDate: null,
      airline: null,
      flightNumber: null,
      departure: {
        airportCode: depCode,
        localDateTime: "2026-11-19T10:00",
        timeZone: null,
        timeDisambiguation: null,
        coordinates: dep ? { latitude: dep[0], longitude: dep[1] } : null,
      },
      arrival: {
        airportCode: arrCode,
        localDateTime: "2026-11-19T10:45",
        timeZone: null,
        timeDisambiguation: null,
        coordinates: arr ? { latitude: arr[0], longitude: arr[1] } : null,
      },
    },
  } as PlanItemDTO;
}

describe("Whole trip regional flight arcs", () => {
  it("draws regional inter-island flights like OGG -> KOA while excluding transoceanic KOA -> LAX, off-trip, undated, and unreviewed flights", () => {
    const core = [stop(1, "Kona", "2026-11-19", 19.64, -155.99)];
    const oggToKoa = flightItem("f1", "OGG", [20.8986, -156.4305], "KOA", [19.7388, -156.0456]);
    const koaToLax = flightItem("f2", "KOA", [19.7388, -156.0456], "LAX", [33.9425, -118.4081]);
    const laxToSan = flightItem("f3", "LAX", [33.9425, -118.4081], "SAN", [32.7336, -117.1897]);
    const missingCoords = flightItem("f4", "HNL", null, "OGG", [20.8986, -156.4305]);
    const undatedFlight = flightItem("f5", "HNL", [21.31868, -157.92242], "OGG", [20.8986, -156.4305], {
      timelineDate: null,
    });
    const unreviewedDraft = flightItem("f6", "HNL", [21.31868, -157.92242], "KOA", [19.7388, -156.0456], {
      unpinnedDraft: true,
    });

    const arcs = buildWholeTripFlightArcs(
      [oggToKoa, koaToLax, laxToSan, missingCoords, undatedFlight, unreviewedDraft],
      core,
    );
    expect(arcs).toHaveLength(1);
    expect(arcs[0]).toMatchObject({
      id: "f1",
      depCode: "OGG",
      arrCode: "KOA",
    });
    expect(arcs[0]!.segments).toHaveLength(1);
    expect(arcs[0]!.segments[0]!.length).toBeGreaterThan(2);
    expect(arcs[0]!.arrowSegment).toHaveLength(2);
  });

  it("splits antimeridian-crossing regional flight arcs cleanly and keeps arrowSegment continuous", () => {
    const core = [stop(1, "Nadi", "2026-11-19", -17.7765, 177.4356), stop(2, "Apia", "2026-11-20", -13.8333, -171.75)];
    const nanToApw = flightItem("f-anti", "NAN", [-17.7554, 177.4434], "APW", [-13.83, -171.999]);
    const arcs = buildWholeTripFlightArcs([nanToApw], core);
    expect(arcs).toHaveLength(1);
    expect(arcs[0]!.segments).toHaveLength(2);
    expect(arcs[0]!.segments[0]!.at(-1)![0]).toBe(180);
    expect(arcs[0]!.segments[1]![0]![0]).toBe(-180);
    const [a, b] = arcs[0]!.arrowSegment;
    expect(Math.abs(b[0] - a[0])).toBeLessThan(180);
  });
});

describe("the map's summary line", () => {
  const stops = [
    stop(1, "Kalalau Lookout", "2026-12-22", 22.15, -159.65),
    stop(2, "Hanalei", "2026-12-22", 22.2, -159.5),
  ];
  const plan = {
    groundCount: 1,
    routedCount: 1,
    totalKm: 34,
    totalDurationMin: 55,
    allHaveDuration: true,
    dayCount: 3,
  };
  const say = (change: Partial<typeof plan>, all = false) =>
    mapSummary({ ...plan, ...change }, stops, { all, travelMode: "drive", formatKm: (km) => `${km} km` });

  it("gives the day's stops, distance and driving time", () => {
    expect(say({})).toBe("2 stops, 34 km, about 55 min driving");
  });

  it("gives no time until every leg has been routed", () => {
    expect(say({ routedCount: 0 })).toBe("2 stops, 34 km");
  });

  it("counts days for the whole trip", () => {
    expect(say({}, true)).toBe("2 stops across 3 days");
  });
});
