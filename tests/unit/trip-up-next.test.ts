import { describe, expect, it } from "vitest";
import type { PlanItemDTO } from "@/shared/dto";
import { flightRoute } from "@/features/trips/trip-days";

const endpoint = (airportCode: string | null) => ({
  airportCode,
  localDateTime: null,
  timeZone: null,
  timeDisambiguation: null,
});
const item = (
  id: string,
  timelineDate: string | null,
  sortInstant: string | null = null,
  over: Partial<PlanItemDTO> = {},
): PlanItemDTO => ({
  id,
  version: 1,
  type: "activity",
  title: id,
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
  localDate: timelineDate,
  localTime: null,
  timeZone: null,
  timeDisambiguation: null,
  durationMinutes: null,
  timelineDate,
  sortInstant,
  flightDetails: null,
  createdAt: "2026-09-01T00:00:00Z",
  updatedAt: "2026-09-01T00:00:00Z",
  ...over,
});
const flight = (id: string, date: string | null, from: string | null, to: string | null) =>
  item(id, date, null, {
    type: "flight",
    flightDetails: {
      plannedDepartureDate: date,
      airline: null,
      flightNumber: null,
      departure: endpoint(from),
      arrival: endpoint(to),
    },
  });

describe("flightRoute", () => {
  it("joins connecting flights into one route and starts a new run after a gap", () => {
    const items = [
      flight("a", "2026-10-19", "SFO", "HNL"),
      flight("b", "2026-10-22", "HNL", "OGG"),
      flight("c", "2026-10-25", "OGG", "KOA"),
      flight("d", "2026-10-26", "KOA", "SFO"),
      flight("backup", null, "KOA", "HNL"),
    ];
    expect(flightRoute(items)).toBe("SFO → HNL → OGG → KOA → SFO");
    expect(flightRoute([flight("a", "2026-10-19", "SFO", "HNL"), flight("b", "2026-10-22", "OGG", "KOA")])).toBe(
      "SFO → HNL · OGG → KOA",
    );
    expect(flightRoute([flight("a", "2026-10-19", "SFO", null), item("x", "2026-10-19")])).toBeNull();
  });
});
