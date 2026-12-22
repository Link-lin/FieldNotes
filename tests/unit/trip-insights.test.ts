import { describe, expect, it } from "vitest";
import type { PlanItemDTO } from "@/shared/dto";
import {
  computeDayFreeWindows,
  computeLodgingByNight,
  computeTripSanityChecks,
  continuingLodgingForDate,
  durationText,
  lodgingNightsCount,
  MAX_LODGING_NIGHTS,
} from "@/shared/trip-insights";

function makeItem(over: Partial<PlanItemDTO> = {}): PlanItemDTO {
  return {
    id: "item-1",
    version: 1,
    type: "activity",
    title: "Fushimi Inari",
    source: "manual",
    reviewedAt: null,
    outcome: null,
    location: null,
    notes: null,
    links: [],
    mapUrl: null,
    mapProvider: null,
    coordinates: null,
    bookingStatus: "not_required",
    bookingDueDate: null,
    bookingDueState: null,
    plannedPrice: null,
    paidPrice: null,
    confirmationRef: null,
    localDate: "2026-12-15",
    localTime: "09:00",
    timeZone: null,
    timeDisambiguation: null,
    durationMinutes: null,
    timelineDate: "2026-12-15",
    sortInstant: "2026-12-15T00:00:00.000Z", // 09:00 Asia/Tokyo
    flightDetails: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    ...over,
  };
}

describe("computeLodgingByNight & continuingLodgingForDate (PLAN-6)", () => {
  it("computes multi-night spans and excludes Day 1 from continuing stays", () => {
    const hotel = makeItem({
      id: "hotel-1",
      type: "lodging",
      title: "Park Hyatt Kyoto",
      location: "Higashiyama, Kyoto",
      bookingStatus: "booked",
      localDate: "2026-12-15",
      localTime: "15:00",
      timelineDate: "2026-12-15",
      sortInstant: "2026-12-15T06:00:00.000Z",
      durationMinutes: 4320, // 3 nights
    });

    const byNight = computeLodgingByNight([hotel]);
    expect(Array.from(byNight.keys())).toEqual(["2026-12-15", "2026-12-16", "2026-12-17"]);
    expect(byNight.get("2026-12-15")).toEqual([
      {
        itemId: "hotel-1",
        title: "Park Hyatt Kyoto",
        location: "Higashiyama, Kyoto",
        bookingStatus: "booked",
        nightIndex: 1,
        totalNights: 3,
        isCheckInDay: true,
      },
    ]);
    expect(byNight.get("2026-12-16")?.[0]).toMatchObject({ nightIndex: 2, totalNights: 3, isCheckInDay: false });
    expect(byNight.get("2026-12-17")?.[0]).toMatchObject({ nightIndex: 3, totalNights: 3, isCheckInDay: false });

    expect(continuingLodgingForDate(byNight, "2026-12-15")).toEqual([]);
    expect(continuingLodgingForDate(byNight, "2026-12-16")).toHaveLength(1);
    expect(continuingLodgingForDate(byNight, "2026-12-17")).toHaveLength(1);
    expect(continuingLodgingForDate(byNight, "2026-12-18")).toEqual([]);
  });

  it("defaults to 1 night when durationMinutes is null or short, and caps at MAX_LODGING_NIGHTS", () => {
    expect(lodgingNightsCount(null)).toBe(1);
    expect(lodgingNightsCount(60)).toBe(1);
    expect(lodgingNightsCount(2160)).toBe(2); // 1.5 days rounds to 2 nights
    expect(lodgingNightsCount(1440 * 100)).toBe(MAX_LODGING_NIGHTS);

    const shortStay = makeItem({
      id: "stay-1",
      type: "lodging",
      title: "Capsule Hotel",
      timelineDate: "2026-12-15",
      durationMinutes: null,
    });
    const nonLodging = makeItem({ id: "meal-1", type: "meal", timelineDate: "2026-12-15", durationMinutes: 2880 });
    const undatedLodging = makeItem({ id: "stay-2", type: "lodging", timelineDate: null, durationMinutes: 2880 });

    const byNight = computeLodgingByNight([shortStay, nonLodging, undatedLodging]);
    expect(Array.from(byNight.keys())).toEqual(["2026-12-15"]);
    expect(byNight.get("2026-12-15")?.map((n) => n.itemId)).toEqual(["stay-1"]);
  });
});

describe("durationText", () => {
  it("states a stay in nights and anything else in minutes", () => {
    expect(durationText("lodging", 2880)).toBe("2 nights");
    expect(durationText("lodging", 1440)).toBe("1 night");
    expect(durationText("activity", 45)).toBe("45 min");
    expect(durationText("activity", 180)).toBe("3 h");
    expect(durationText("activity", 90)).toBe("1 h 30 min");
    expect(durationText("lodging", null)).toBeNull();
    expect(durationText("meal", 0)).toBeNull();
  });
});

describe("computeTripSanityChecks (PLAN-8)", () => {
  it("flags overlapping intervals and exact-start collisions, while ignoring back-to-back items and lodging", () => {
    const items: PlanItemDTO[] = [
      // Lodging with multi-day duration should NOT cause overlap warnings with activities
      makeItem({
        id: "hotel",
        type: "lodging",
        title: "Hotel Check-in",
        timelineDate: "2026-12-15",
        sortInstant: "2026-12-15T00:00:00.000Z",
        durationMinutes: 2880,
      }),
      // A: 09:00 - 11:00
      makeItem({
        id: "a",
        title: "Morning Tour",
        sortInstant: "2026-12-15T00:00:00.000Z",
        durationMinutes: 120,
      }),
      // B: 10:30 - 11:30 (overlaps A by 30 min)
      makeItem({
        id: "b",
        title: "Tea Ceremony",
        sortInstant: "2026-12-15T01:30:00.000Z",
        durationMinutes: 60,
      }),
      // C: 11:30 - 12:30 (back-to-back with B: no overlap!)
      makeItem({
        id: "c",
        title: "Ramen Lunch",
        type: "meal",
        sortInstant: "2026-12-15T02:30:00.000Z",
        durationMinutes: 60,
      }),
      // D & E: exact identical start at 14:00, neither has durationMinutes
      makeItem({
        id: "d",
        title: "Museum Entry",
        sortInstant: "2026-12-15T05:00:00.000Z",
        durationMinutes: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      }),
      makeItem({
        id: "e",
        title: "Coffee Meetup",
        type: "meal",
        sortInstant: "2026-12-15T05:00:00.000Z",
        durationMinutes: null,
        createdAt: "2026-10-01T00:01:00.000Z",
      }),
    ];

    const warnings = computeTripSanityChecks({ startDate: "2026-12-15", endDate: "2026-12-15" }, items);
    const overlaps = warnings.filter((w) => w.kind === "overlap");
    expect(overlaps).toHaveLength(2);
    expect(overlaps[0]).toMatchObject({
      kind: "overlap",
      date: "2026-12-15",
      itemIds: ["a", "b"],
    });
    expect(overlaps[0]!.detail).toContain("30 min");
    expect(overlaps[1]).toMatchObject({
      kind: "overlap",
      date: "2026-12-15",
      itemIds: ["d", "e"],
    });
    expect(overlaps[1]!.detail).toContain("same time");
  });

  it("uses [depMs, arrMs] for complete flights and flags exact-start collisions even when arrival is missing", () => {
    const completeFlight = makeItem({
      id: "flt-1",
      type: "flight",
      title: "NRT to CTS",
      timelineDate: "2026-12-15",
      sortInstant: "2026-12-15T01:00:00.000Z", // 10:00 Tokyo
      flightDetails: {
        plannedDepartureDate: null,
        airline: "ANA",
        flightNumber: "NH2153",
        departure: {
          airportCode: "NRT",
          localDateTime: "2026-12-15T10:00",
          timeZone: "Asia/Tokyo",
          timeDisambiguation: null,
        },
        arrival: {
          airportCode: "CTS",
          localDateTime: "2026-12-15T12:00",
          timeZone: "Asia/Tokyo",
          timeDisambiguation: null,
        },
      },
    });
    const incompleteFlight = makeItem({
      id: "flt-2",
      type: "flight",
      title: "Departure-Only Flight",
      timelineDate: "2026-12-15",
      sortInstant: "2026-12-15T05:00:00.000Z", // 14:00 Tokyo
      flightDetails: {
        plannedDepartureDate: null,
        airline: null,
        flightNumber: null,
        departure: {
          airportCode: "NRT",
          localDateTime: "2026-12-15T14:00",
          timeZone: "Asia/Tokyo",
          timeDisambiguation: null,
        },
        arrival: {
          airportCode: "CTS",
          localDateTime: null,
          timeZone: null,
          timeDisambiguation: null,
        },
      },
    });
    const conflictingLunch = makeItem({
      id: "lunch",
      type: "meal",
      title: "Mid-flight Lunch",
      timelineDate: "2026-12-15",
      sortInstant: "2026-12-15T02:00:00.000Z", // 11:00 Tokyo (inside flt-1)
      durationMinutes: 60,
    });
    const sameStartAsIncompleteFlight = makeItem({
      id: "clash-14",
      type: "activity",
      title: "14:00 Check-in Clash",
      timelineDate: "2026-12-15",
      sortInstant: "2026-12-15T05:00:00.000Z", // 14:00 Tokyo (exact start clash with flt-2)
      durationMinutes: 30,
    });
    const afterIncompleteFlight = makeItem({
      id: "after-14",
      type: "activity",
      title: "14:30 Activity",
      timelineDate: "2026-12-15",
      sortInstant: "2026-12-15T05:30:00.000Z", // 14:30 Tokyo (should NOT falsely interval-overlap flt-2)
      durationMinutes: 30,
    });

    const warnings = computeTripSanityChecks({ startDate: "2026-12-15", endDate: "2026-12-15" }, [
      completeFlight,
      incompleteFlight,
      conflictingLunch,
      sameStartAsIncompleteFlight,
      afterIncompleteFlight,
    ]);
    expect(warnings).toHaveLength(2);
    expect(warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "overlap", itemIds: ["flt-1", "lunch"] }),
        expect.objectContaining({ kind: "overlap", itemIds: ["clash-14", "flt-2"] }),
      ]),
    );
  });

  it("skips tight-transfer warnings when a timed flight sits between two ground items", () => {
    const hnlCoords = { latitude: 21.3187, longitude: -157.9225, source: "map_link" as const };
    const lihCoords = { latitude: 21.976, longitude: -159.339, source: "map_link" as const };

    const returnCar = makeItem({
      id: "hnl-car",
      type: "transport",
      title: "Return HNL rental car",
      timelineDate: "2026-12-15",
      sortInstant: "2026-12-15T19:00:00.000Z",
      durationMinutes: 30,
      coordinates: hnlCoords,
    });
    const interIslandFlight = makeItem({
      id: "hnl-lih",
      type: "flight",
      title: "HNL → LIH",
      timelineDate: "2026-12-15",
      sortInstant: "2026-12-15T19:35:00.000Z",
      flightDetails: {
        plannedDepartureDate: null,
        airline: "Hawaiian",
        flightNumber: "HA 101",
        departure: {
          airportCode: "HNL",
          localDateTime: "2026-12-15T09:35",
          timeZone: "Pacific/Honolulu",
          timeDisambiguation: null,
        },
        arrival: {
          airportCode: "LIH",
          localDateTime: "2026-12-15T10:05",
          timeZone: "Pacific/Honolulu",
          timeDisambiguation: null,
        },
      },
    });
    const pickupCar = makeItem({
      id: "lih-car",
      type: "transport",
      title: "Pick up LIH rental car",
      timelineDate: "2026-12-15",
      sortInstant: "2026-12-15T20:10:00.000Z",
      durationMinutes: 30,
      coordinates: lihCoords,
    });

    const warnings = computeTripSanityChecks({ startDate: "2026-12-15", endDate: "2026-12-15" }, [
      returnCar,
      interIslandFlight,
      pickupCar,
    ]);
    expect(warnings.filter((w) => w.kind === "tight_transfer")).toEqual([]);
  });

  it("checks missing lodging nights on multi-day trips and skips single-day trips", () => {
    const hotel = makeItem({
      id: "hotel-1",
      type: "lodging",
      title: "Kyoto Ryokan",
      timelineDate: "2026-12-15",
      durationMinutes: 2880, // covers Dec 15 and Dec 16
    });

    // 4-day trip (Dec 15–18) has 3 nights: Dec 15, 16, 17. Only Dec 17 is missing.
    const multiDay = computeTripSanityChecks({ startDate: "2026-12-15", endDate: "2026-12-18" }, [hotel]);
    expect(multiDay).toEqual([
      {
        id: "missing_lodging:2026-12-17",
        kind: "missing_lodging",
        date: "2026-12-17",
        title: "No lodging planned for Night 3 (Thu 17 Dec)",
        detail: "No stay covers the night of Thu 17 Dec.",
        itemIds: [],
      },
    ]);

    // Single-day trip: no missing lodging warnings even with zero items.
    const singleDay = computeTripSanityChecks({ startDate: "2026-12-15", endDate: "2026-12-15" }, []);
    expect(singleDay).toEqual([]);
  });

  it("flags tight transfers (< 45 min gap and >= 25 km apart) and ignores safe gaps or short distances", () => {
    // Kyoto Station (~34.9858, 135.7588) to Osaka Castle (~34.6873, 135.5262) is ~39 km.
    const kyotoCoords = { latitude: 34.9858, longitude: 135.7588, source: "map_link" as const };
    const osakaCoords = { latitude: 34.6873, longitude: 135.5262, source: "map_link" as const };
    // Fushimi Inari (~34.9671, 135.7727) is ~2.4 km from Kyoto Station.
    const nearKyotoCoords = { latitude: 34.9671, longitude: 135.7727, source: "map_link" as const };

    const a = makeItem({
      id: "a",
      title: "Kyoto Station",
      sortInstant: "2026-12-15T00:00:00.000Z", // 09:00 - 10:00
      durationMinutes: 60,
      coordinates: kyotoCoords,
    });
    const bTight = makeItem({
      id: "b-tight",
      title: "Osaka Castle",
      sortInstant: "2026-12-15T01:20:00.000Z", // 10:20 (20 min gap, ~39 km)
      durationMinutes: 90,
      coordinates: osakaCoords,
    });
    const cSafeGap = makeItem({
      id: "c-safe",
      title: "Kyoto Dinner",
      type: "meal",
      sortInstant: "2026-12-15T03:35:00.000Z", // 12:35 (45 min gap from 11:50 -> safe!)
      durationMinutes: 60,
      coordinates: kyotoCoords,
    });
    const dNearby = makeItem({
      id: "d-near",
      title: "Fushimi Inari",
      sortInstant: "2026-12-15T04:45:00.000Z", // 13:45 (10 min gap, ~2.4 km -> safe!)
      durationMinutes: 60,
      coordinates: nearKyotoCoords,
    });

    const warnings = computeTripSanityChecks(
      { startDate: "2026-12-15", endDate: "2026-12-15" },
      [dNearby, bTight, a, cSafeGap], // intentionally unsorted
    );
    const transfers = warnings.filter((w) => w.kind === "tight_transfer");
    expect(transfers).toHaveLength(1);
    expect(transfers[0]).toMatchObject({
      kind: "tight_transfer",
      date: "2026-12-15",
      itemIds: ["a", "b-tight"],
    });
    expect(transfers[0]!.title).toMatch(/Tight transfer: ~39 km in 20 min between Kyoto Station and Osaka Castle/);
  });

  it("uses routedDriveMinutes when available (including > 45 min gaps) and falls back cleanly for unrouted pairs", () => {
    const coordsA = { latitude: 21.2766, longitude: -157.8271, source: "map_link" as const };
    const coordsB = { latitude: 21.6401, longitude: -158.0631, source: "map_link" as const }; // ~47 km North Shore
    const coordsC = { latitude: 21.269, longitude: -157.694, source: "map_link" as const }; // ~56 km Hanauma Bay
    const coordsD = { latitude: 21.3069, longitude: -157.8583, source: "map_link" as const }; // ~17 km downtown

    const stop1 = makeItem({
      id: "s1",
      title: "Waikiki Breakfast",
      sortInstant: "2026-12-15T18:00:00.000Z", // 08:00 HST
      durationMinutes: 60, // ends 09:00
      coordinates: coordsA,
    });
    const stop2 = makeItem({
      id: "s2",
      title: "North Shore Surf",
      sortInstant: "2026-12-15T19:50:00.000Z", // 09:50 HST (50 min gap! Straight-line fallback wouldn't fire)
      durationMinutes: 60, // ends 10:50
      coordinates: coordsB,
    });
    const stop3 = makeItem({
      id: "s3",
      title: "Dole Plantation",
      sortInstant: "2026-12-15T21:15:00.000Z", // 11:15 HST (25 min gap)
      durationMinutes: 60, // ends 12:15
      coordinates: coordsC,
    });
    const stop4 = makeItem({
      id: "s4",
      title: "Honolulu Museum",
      sortInstant: "2026-12-15T22:55:00.000Z", // 12:55 HST (40 min gap; ~21 km straight-line, but 15 min drive)
      durationMinutes: 60,
      coordinates: coordsD,
    });

    const routedDriveMinutes = new Map<string, number>([
      ["s1->s2", 55], // 55 min drive in a 50 min gap (> gapMinutes even though gap >= 45)
      ["s2->s3", 38], // 38 min drive in a 25 min gap
      ["s3->s4", 15], // 15 min drive in a 40 min gap -> safe
    ]);

    const warnings = computeTripSanityChecks(
      { startDate: "2026-12-15", endDate: "2026-12-15" },
      [stop1, stop2, stop3, stop4],
      { routedDriveMinutes },
    );
    const transfers = warnings.filter((w) => w.kind === "tight_transfer");
    expect(transfers).toHaveLength(2);
    expect(transfers[0]).toMatchObject({ itemIds: ["s1", "s2"] });
    expect(transfers[0]!.detail).toContain("~55 min drive in a 50 min gap");
    expect(transfers[1]).toMatchObject({ itemIds: ["s2", "s3"] });
    expect(transfers[1]!.detail).toContain("~38 min drive in a 25 min gap");

    // Near-gap (< 45 min gap and driveMin >= gapMin - 5) also warns.
    const nearGap = computeTripSanityChecks({ startDate: "2026-12-15", endDate: "2026-12-15" }, [stop2, stop3], {
      routedDriveMinutes: new Map([["s2->s3", 22]]),
    });
    expect(nearGap.filter((w) => w.kind === "tight_transfer")).toHaveLength(1);
    expect(nearGap[0]!.detail).toContain("~22 min drive in a 25 min gap");

    // Without routed entry for s1->s2, 50 min gap falls back to >= 45 min -> no warning, while < 45 & >= 25 km still triggers.
    const partialFallback = computeTripSanityChecks(
      { startDate: "2026-12-15", endDate: "2026-12-15" },
      [stop1, stop2, stop3],
      { routedDriveMinutes: new Map() },
    );
    const fallbackTransfers = partialFallback.filter((w) => w.kind === "tight_transfer");
    expect(fallbackTransfers).toHaveLength(1);
    expect(fallbackTransfers[0]).toMatchObject({ itemIds: ["s2", "s3"] });
    expect(fallbackTransfers[0]!.detail).toContain("Straight-line distance");

    // 2-minute / ~0.8 km neighborhood hop in a 0-min gap must not warn, while 22-minute drive in a 10-min gap must warn.
    const hopA = makeItem({
      id: "hop-a",
      title: "Beachfront Hotel",
      sortInstant: "2026-12-15T18:00:00.000Z", // 08:00 - 09:00
      durationMinutes: 60,
      coordinates: { latitude: 21.27825, longitude: -157.83295, source: "map_link" },
    });
    const hopB = makeItem({
      id: "hop-b",
      title: "Beachfront Cafe",
      sortInstant: "2026-12-15T19:00:00.000Z", // 09:00 - 09:50 (0 min gap, ~0.8 km)
      durationMinutes: 50,
      coordinates: { latitude: 21.2767, longitude: -157.8252, source: "map_link" },
    });
    const crossTownC = makeItem({
      id: "hop-c",
      title: "Koko Marina",
      sortInstant: "2026-12-15T20:00:00.000Z", // 10:00 (10 min gap after 09:50; 22 min drive!)
      durationMinutes: 60,
      coordinates: { latitude: 21.2814, longitude: -157.7109, source: "map_link" },
    });

    const floorWarnings = computeTripSanityChecks(
      { startDate: "2026-12-15", endDate: "2026-12-15" },
      [hopA, hopB, crossTownC],
      {
        routedDriveMinutes: new Map([
          ["hop-a->hop-b", 2],
          ["hop-b->hop-c", 22],
        ]),
      },
    );
    const floorTransfers = floorWarnings.filter((w) => w.kind === "tight_transfer");
    expect(floorTransfers).toHaveLength(1);
    expect(floorTransfers[0]).toMatchObject({ itemIds: ["hop-b", "hop-c"] });
  });
});

describe("computeDayFreeWindows (IDEA-3)", () => {
  it("detects 3h+ daytime windows and treats multi-night lodging as a 60m check-in", () => {
    const morning = makeItem({
      id: "m",
      localTime: "08:30",
      sortInstant: "2026-12-14T23:30:00.000Z", // 08:30 Tokyo
      durationMinutes: 60, // ends 09:30
    });
    const hotel = makeItem({
      id: "hotel",
      type: "lodging",
      title: "Park Hyatt",
      localTime: "13:00",
      sortInstant: "2026-12-15T04:00:00.000Z", // 13:00 Tokyo (3h 30m gap after 09:30!)
      durationMinutes: 4320, // 3 nights -> treated as 60m check-in ending 14:00
    });
    const dinner = makeItem({
      id: "din",
      type: "meal",
      localTime: "18:00",
      sortInstant: "2026-12-15T09:00:00.000Z", // 18:00 Tokyo (4h gap after 14:00!)
      durationMinutes: 90,
    });
    const lateNight = makeItem({
      id: "late",
      localTime: "23:00",
      sortInstant: "2026-12-15T14:00:00.000Z", // 23:00 Tokyo (19:30 -> 23:00 has only 90m in 08:00-21:00 -> excluded!)
      durationMinutes: 30,
    });

    expect(computeDayFreeWindows([dinner, hotel, morning, lateNight])).toEqual([
      {
        afterItemId: "m",
        beforeItemId: "hotel",
        startLocalTime: "09:30",
        endLocalTime: "13:00",
        gapMinutes: 210,
      },
      {
        afterItemId: "hotel",
        beforeItemId: "din",
        startLocalTime: "14:00",
        endLocalTime: "18:00",
        gapMinutes: 240,
      },
    ]);
  });

  it("ignores short gaps (<180m), purely overnight gaps, <3h daytime overlap, and caps non-lodging spans at 360m", () => {
    const preDawn = makeItem({
      id: "early",
      localTime: "01:00",
      sortInstant: "2026-12-14T16:00:00.000Z",
      durationMinutes: 60, // ends 02:00
    });
    const sunrise = makeItem({
      id: "sun",
      localTime: "06:00",
      sortInstant: "2026-12-14T21:00:00.000Z", // 02:00->06:00 is outside 08:00-21:00!
      durationMinutes: 60,
    });
    const allDay = makeItem({
      id: "day",
      localTime: "09:00",
      sortInstant: "2026-12-15T00:00:00.000Z",
      durationMinutes: 600, // capped at 360m -> ends 15:00
    });
    const afternoonTea = makeItem({
      id: "tea",
      localTime: "16:30",
      sortInstant: "2026-12-15T07:30:00.000Z", // 90m gap after 15:00 -> ignored; ends 17:30
      durationMinutes: 60,
    });
    const lateShow = makeItem({
      id: "late-show",
      localTime: "21:30",
      sortInstant: "2026-12-15T12:30:00.000Z", // 17:30 -> 21:30 = 240m total, 210m in 08:00-21:00 (>= 180m!)
      durationMinutes: 60,
    });

    expect(computeDayFreeWindows([preDawn, sunrise, allDay, afternoonTea, lateShow])).toEqual([
      {
        afterItemId: "tea",
        beforeItemId: "late-show",
        startLocalTime: "17:30",
        endLocalTime: "21:30",
        gapMinutes: 240,
      },
    ]);

    // 18:30 -> 21:30 is 180m total, but only 150m inside 08:00-21:00 -> must NOT appear
    const dinner = makeItem({
      id: "din-1730",
      localTime: "17:30",
      sortInstant: "2026-12-15T08:30:00.000Z",
      durationMinutes: 60, // ends 18:30
    });
    expect(computeDayFreeWindows([dinner, lateShow])).toEqual([]);
  });
});
