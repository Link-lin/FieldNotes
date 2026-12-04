import { describe, expect, it } from "vitest";
import type { PlanItemDTO, TripDetailDTO } from "@/shared/dto";
import { computeLodgingByNight } from "@/shared/trip-insights";
import {
  fallbackPinCenter,
  hasTime,
  titleRestatesRoute,
  tripDays,
  tripStops,
  withDayStayAnchor,
} from "@/features/trips/trip-days";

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

  it("prepends continuing hotel stay anchor on Day 2+ and skips check-in day, arriving flights, and same-spot starts", () => {
    const trip = {
      startDate: "2026-12-24",
      endDate: "2026-12-27",
      atlasLocation: { latitude: 19.64, longitude: -155.99 },
    } as TripDetailDTO["trip"];
    const hotel = item({
      id: "hotel",
      type: "lodging",
      title: "Outrigger Kona",
      location: "78128 Ehukai St, Kailua-Kona",
      timelineDate: "2026-12-24",
      durationMinutes: 4320, // 3 nights: Dec 24, 25, 26
      bookingStatus: "booked",
      coordinates: { latitude: 19.563, longitude: -155.962, source: "map_link" },
    });
    const day2SingleStop = item({
      id: "farm",
      type: "activity",
      title: "Greenwell Farms",
      location: "Greenwell Farms, Kealakekua",
      timelineDate: "2026-12-25",
      coordinates: { latitude: 19.5008, longitude: -155.9182, source: "map_link" },
    });
    const day3Flight = item({
      id: "arr-flight",
      type: "flight",
      title: "KOA → OGG",
      timelineDate: "2026-12-26",
      flightDetails: {
        plannedDepartureDate: null,
        airline: "HA",
        flightNumber: "HA 40",
        departure: endpoint("2026-12-26T09:00"),
        arrival: {
          airportCode: "OGG",
          localDateTime: "2026-12-26T09:40",
          timeZone: null,
          timeDisambiguation: null,
          coordinates: { latitude: 20.8986, longitude: -156.4305 },
        },
      },
      coordinates: { latitude: 20.8986, longitude: -156.4305, source: "airport" },
    });
    const day4SameSpot = item({
      id: "breakfast",
      type: "meal",
      title: "Hotel Breakfast",
      timelineDate: "2026-12-27",
      coordinates: { latitude: 19.5631, longitude: -155.962, source: "map_link" },
    });
    const hotel4 = item({
      id: "hotel-2",
      type: "lodging",
      title: "Outrigger Kona",
      timelineDate: "2026-12-26",
      durationMinutes: 2880, // 2 nights: Dec 26, 27
      coordinates: { latitude: 19.563, longitude: -155.962, source: "map_link" },
    });

    const items = [hotel, day2SingleStop, day3Flight, hotel4, day4SameSpot];
    const { byDate, days } = tripDays(trip, items);
    const allStops = tripStops(trip, byDate, days);
    const lodgingByNight = computeLodgingByNight(items);

    // Check-in day (Dec 24): hotel is already the day's stop, not duplicated as stayAnchor
    const day1Stops = allStops.filter((s) => s.day === "2026-12-24");
    expect(withDayStayAnchor(day1Stops, "2026-12-24", items, lodgingByNight, allStops)).toEqual(day1Stops);

    // Day 2 single-stop day (Dec 25): prepends hotel stayAnchor
    const day2Stops = allStops.filter((s) => s.day === "2026-12-25");
    const anchoredDay2 = withDayStayAnchor(day2Stops, "2026-12-25", items, lodgingByNight, allStops);
    expect(anchoredDay2).toHaveLength(2);
    expect(anchoredDay2[0]).toMatchObject({
      id: "hotel",
      n: 1,
      name: "Outrigger Kona",
      stayAnchor: true,
      day: "2026-12-25",
    });
    expect(anchoredDay2[1]?.id).toBe("farm");

    // Day 3 starting with arriving flight (Dec 26): skipped
    const day3Stops = allStops.filter((s) => s.day === "2026-12-26");
    expect(withDayStayAnchor(day3Stops, "2026-12-26", items, lodgingByNight, allStops)).toEqual(day3Stops);

    // Day 4 starting within 0.03 km of continuing hotel (Dec 27): skipped
    const day4Stops = allStops.filter((s) => s.day === "2026-12-27");
    expect(withDayStayAnchor(day4Stops, "2026-12-27", items, lodgingByNight, allStops)).toEqual(day4Stops);
  });
});
