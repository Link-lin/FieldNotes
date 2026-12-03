import { describe, expect, it } from "vitest";
import type { PlanItemDTO, TripDetailDTO } from "@/shared/dto";
import { fallbackPinCenter, hasTime, titleRestatesRoute, tripDays, tripStops } from "@/features/trips/trip-days";

const endpoint = (localDateTime: string | null) => ({
  airportCode: "SFO",
  localDateTime,
  timeZone: null,
  timeDisambiguation: null,
});
const item = (over: Partial<PlanItemDTO>) => ({ localTime: null, flightDetails: null, ...over }) as PlanItemDTO;
const flight = (departureAt: string | null) =>
  item({
    flightDetails: {
      plannedDepartureDate: null,
      airline: null,
      flightNumber: null,
      departure: endpoint(departureAt),
      arrival: endpoint(null),
    },
  });

describe("less repetition in the timeline (I7)", () => {
  it("shows a time line only for events and flights that have a clock time", () => {
    expect(hasTime(item({ localTime: "18:30" }))).toBe(true);
    expect(hasTime(item({ localTime: null }))).toBe(false);
    expect(hasTime(flight("2026-10-19T08:05"))).toBe(true);
    expect(hasTime(flight(null))).toBe(false);
  });

  it("drops a flight title that only restates its airports", () => {
    expect(titleRestatesRoute("SFO → HNL", "SFO", "HNL")).toBe(true);
    expect(titleRestatesRoute("sfo to hnl", "SFO", "HNL")).toBe(true);
    expect(titleRestatesRoute("SFO-HNL", "SFO", "HNL")).toBe(true);
    expect(titleRestatesRoute("KOA → SFO (red-eye)", "KOA", "SFO")).toBe(false);
    expect(titleRestatesRoute("Outbound flight", "SFO", "KIX")).toBe(false);
    expect(titleRestatesRoute("SFO → HNL", "SFO", null)).toBe(false);
  });

  it("prefers item title over leading street-number address segment in tripStops and picks day-aware fallback centers", () => {
    const trip = {
      startDate: "2026-12-24",
      endDate: "2026-12-26",
      atlasLocation: { latitude: 20.8, longitude: -156.33 },
    } as TripDetailDTO["trip"];
    const day1Hotel = item({
      id: "hotel",
      type: "lodging",
      title: "Outrigger Reef Waikiki",
      location: "2169 Kalia Rd, Honolulu, HI 96815",
      timelineDate: "2026-12-24",
      coordinates: { latitude: 21.27825, longitude: -157.83295, source: "map_link" },
    });
    const day1Dinner = item({
      id: "dinner",
      type: "meal",
      title: "Dinner at Duke's",
      location: "Duke's Waikiki, 2335 Kalākaua Ave, Honolulu",
      timelineDate: "2026-12-24",
      coordinates: { latitude: 21.2767, longitude: -157.8278, source: "map_link" },
    });
    const day2Flight = item({
      id: "flight",
      type: "flight",
      title: "HNL → OGG",
      timelineDate: "2026-12-25",
      flightDetails: {
        plannedDepartureDate: null,
        airline: "HA",
        flightNumber: "HA 12",
        departure: {
          airportCode: "HNL",
          localDateTime: "2026-12-25T09:00",
          timeZone: null,
          timeDisambiguation: null,
          coordinates: { latitude: 21.31839, longitude: -157.92567 },
        },
        arrival: {
          airportCode: "OGG",
          localDateTime: "2026-12-25T09:40",
          timeZone: null,
          timeDisambiguation: null,
          coordinates: { latitude: 20.8986, longitude: -156.4305 },
        },
      },
      coordinates: { latitude: 20.8986, longitude: -156.4305, source: "airport" },
    });

    const { byDate, days } = tripDays(trip, [day1Hotel, day1Dinner, day2Flight]);
    const stops = tripStops(trip, byDate, days);
    expect(stops.map((s) => s.name)).toEqual(["Outrigger Reef Waikiki", "Duke's Waikiki", "Arrive OGG"]);

    expect(fallbackPinCenter([day1Hotel, day2Flight], "2026-12-24", trip.atlasLocation)).toEqual({
      latitude: 21.27825,
      longitude: -157.83295,
    });
    expect(fallbackPinCenter([day1Hotel, day2Flight], "2026-12-25", trip.atlasLocation)).toEqual({
      latitude: 20.8986,
      longitude: -156.4305,
    });
    expect(fallbackPinCenter([], "2026-12-26", trip.atlasLocation)).toEqual(trip.atlasLocation);
  });
});
