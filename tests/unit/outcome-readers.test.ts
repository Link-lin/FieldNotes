import { describe, expect, it } from "vitest";
import { tripStops } from "@/features/trips/trip-days";
import type { PlanItemDTO, TripDetailDTO } from "@/shared/dto";
import { buildTripIcs } from "@/shared/ics";
import { plannedTotalsOf } from "@/shared/money";
import { needsBooking } from "@/shared/outcome";
import { formatCleanRecommendations } from "@/shared/recommendations";
import { computeDayFreeWindows, computeLodgingByNight, computeTripSanityChecks } from "@/shared/trip-insights";
import { buildStatusTrip, flightRoute, selectUpNextItem } from "@/shared/trip-status";

const trip = {
  id: "t",
  title: "Kauaʻi",
  destination: "Kauaʻi",
  startDate: "2026-12-15",
  endDate: "2026-12-17",
  timeZone: "UTC",
  status: "ongoing",
  dayIndex: 1,
  dayCount: 3,
  today: "2026-12-15",
} as TripDetailDTO["trip"];

const at = (id: string, time: string, over: Partial<PlanItemDTO> = {}): PlanItemDTO => ({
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
  coordinates: { latitude: 21.98, longitude: -159.37, source: "map_link" },
  bookingStatus: "needs_booking",
  bookingDueDate: null,
  bookingDueState: null,
  plannedPrice: { amount: "10", currency: "USD", label: "quote", source: "owner" },
  paidPrice: null,
  confirmationRef: null,
  localDate: "2026-12-15",
  localTime: time,
  timeZone: null,
  timeDisambiguation: null,
  durationMinutes: 60,
  timelineDate: "2026-12-15",
  sortInstant: `2026-12-15T${time}:00.000Z`,
  flightDetails: null,
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
  ...over,
});

const skipped = at("skipped", "09:00", { outcome: "skipped" });
const done = at("done", "09:00", { outcome: "done" });
const open = at("open", "18:00");
const items = [skipped, done, open];

describe("readers of done and skipped events (PLAN-11)", () => {
  it("offers only open events as next", () => {
    expect(selectUpNextItem(trip, items, null)).toBe(open);
    const status = buildStatusTrip(trip, items, trip.today);
    expect(status?.kind === "ongoing" && status.todayEvents.map((e) => e.id)).toEqual(["open"]);
  });

  it("leaves skipped events out of costs, bookings and the route, and keeps done ones", () => {
    expect(plannedTotalsOf(items)[0]).toMatchObject({ total: "20", priceCount: 2 });
    expect(items.filter(needsBooking)).toEqual([done, open]);
    expect(tripStops(trip, new Map([[trip.today, items]]), [trip.today]).map((s) => s.id)).toEqual(["done", "open"]);
  });

  it("still counts the price of a skipped event that was paid", () => {
    const paid = { ...skipped, paidPrice: { amount: "10", currency: "USD", paidDate: "2026-12-01" } };
    expect(plannedTotalsOf([paid])[0]).toMatchObject({ total: "10" });
  });

  it("leaves skipped events out of the calendar and the recommendations", () => {
    expect(buildTripIcs(trip, items).match(/SUMMARY:.*/g)).toEqual(["SUMMARY:done", "SUMMARY:open"]);
    const text = formatCleanRecommendations(trip, items, []);
    expect(text).toContain("**done**");
    expect(text).not.toContain("**skipped**");
  });

  it("does not check, stay at, or work around a skipped event", () => {
    expect(computeTripSanityChecks(trip, [skipped, done]).filter((w) => w.kind === "overlap")).toEqual([]);
    expect(computeLodgingByNight([{ ...skipped, type: "lodging" }]).size).toBe(0);
    expect(computeDayFreeWindows([done, at("lunch", "14:00", { outcome: "skipped" }), open])).toHaveLength(1);
    const flight = at("flight", "09:00", {
      type: "flight",
      outcome: "skipped",
      flightDetails: {
        plannedDepartureDate: null,
        airline: null,
        flightNumber: null,
        departure: { airportCode: "HNL", localDateTime: null, timeZone: null, timeDisambiguation: null },
        arrival: { airportCode: "LIH", localDateTime: null, timeZone: null, timeDisambiguation: null },
      },
    });
    expect(flightRoute([flight])).toBeNull();
  });
});
