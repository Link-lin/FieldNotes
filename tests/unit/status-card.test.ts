import { describe, expect, it } from "vitest";
import type { PlanItemDTO, TripSummaryDTO } from "@/shared/dto";
import { dateInZone, daysBetween, tripStatus } from "@/shared/time";
import {
  buildStatusTrip,
  isAheadToday,
  pickNextTodayEvent,
  selectStatusTrip,
  selectUpNextItem,
} from "@/shared/trip-status";

const summary = (over: Partial<TripSummaryDTO>): TripSummaryDTO => ({
  id: "t1",
  title: "Trip",
  destination: "Honolulu",
  startDate: "2026-10-19",
  endDate: "2026-10-26",
  timeZone: "Pacific/Honolulu",
  status: "upcoming",
  daysToStart: 21,
  dayIndex: null,
  daysSinceEnd: null,
  dayCount: 8,
  role: "owner",
  primaryOwner: true,
  ownerName: null,
  creatorGone: false,
  atlasLocation: null,
  cover: null,
  ...over,
});

const endpoint = (airportCode: string | null, localDateTime: string | null = null, timeZone: string | null = null) => ({
  airportCode,
  localDateTime,
  timeZone,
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

describe("dashboard StatusCard selection and event logic (DASH-7, TRIP-5)", () => {
  it("prefers an ongoing trip over upcoming trips, else picks the earliest upcoming trip, else null", () => {
    const past = summary({
      id: "past",
      status: "past",
      startDate: "2026-08-01",
      endDate: "2026-08-05",
      daysToStart: null,
      daysSinceEnd: 54,
    });
    const laterUpcoming = summary({
      id: "u2",
      status: "upcoming",
      startDate: "2026-11-10",
      endDate: "2026-11-14",
      daysToStart: 43,
    });
    const soonerUpcoming = summary({
      id: "u1",
      status: "upcoming",
      startDate: "2026-10-12",
      endDate: "2026-10-16",
      daysToStart: 14,
    });
    const ongoing = summary({
      id: "now",
      status: "ongoing",
      startDate: "2026-09-27",
      endDate: "2026-09-29",
      daysToStart: null,
      dayIndex: 2,
      dayCount: 3,
    });

    expect(selectStatusTrip([past, laterUpcoming, soonerUpcoming, ongoing])?.id).toBe("now");
    expect(selectStatusTrip([past, laterUpcoming, soonerUpcoming])?.id).toBe("u1");
    expect(selectStatusTrip([past])).toBeNull();
    expect(selectStatusTrip([])).toBeNull();
  });

  it("builds an ongoing status card in the trip's own time zone and picks the next remaining event today", () => {
    // 2026-09-29T04:00:00Z is 2026-09-28 18:00 in Pacific/Honolulu (UTC-10), while already 29 Sep in UTC/Tokyo.
    const nowMs = Date.parse("2026-09-29T04:00:00Z");
    const todayHonolulu = dateInZone("Pacific/Honolulu", nowMs);
    expect(todayHonolulu).toBe("2026-09-28");

    const trip = summary({
      id: "kauai",
      title: "Kauaʻi long weekend",
      timeZone: "Pacific/Honolulu",
      startDate: "2026-09-27",
      endDate: "2026-09-29",
      status: tripStatus("2026-09-27", "2026-09-29", todayHonolulu),
      daysToStart: null,
      dayIndex: daysBetween("2026-09-27", todayHonolulu) + 1,
      dayCount: 3,
    });
    const items = [
      item("yesterday", "2026-09-27", "2026-09-28T00:00:00Z", { localTime: "14:00" }),
      item("sunrise", "2026-09-28", "2026-09-28T16:30:00Z", { title: "Kalalau Lookout", localTime: "06:30" }),
      item("dinner", "2026-09-28", "2026-09-29T04:30:00Z", { title: "Dinner at Hanalei", localTime: "18:30" }),
      item("tomorrow", "2026-09-29", "2026-09-29T19:00:00Z", { title: "Beach", localTime: "09:00" }),
    ];

    const dto = buildStatusTrip(trip, items, todayHonolulu);
    expect(dto).toMatchObject({
      kind: "ongoing",
      tripId: "kauai",
      dayIndex: 2,
      dayCount: 3,
      today: "2026-09-28",
    });
    if (!dto || dto.kind !== "ongoing") throw new Error("expected ongoing");
    expect(dto.todayEvents.map((e) => e.id)).toEqual(["sunrise", "dinner"]);
    // Before hydration (now = null): day-level first event today.
    expect(pickNextTodayEvent(dto.todayEvents, null)).toMatchObject({ id: "sunrise", time: "06:30" });
    // After hydration at 18:00 Honolulu: skips sunrise (06:30), shows dinner (18:30).
    expect(pickNextTodayEvent(dto.todayEvents, nowMs)).toMatchObject({ id: "dinner", time: "18:30" });
    // After 18:30 Honolulu: nothing else today -> null ("Nothing else today").
    expect(pickNextTodayEvent(dto.todayEvents, Date.parse("2026-09-29T05:00:00Z"))).toBeNull();
  });

  it("keeps date-only events for today and notes a foreign time zone on timed events", () => {
    const trip = summary({
      id: "now",
      status: "ongoing",
      timeZone: "Pacific/Honolulu",
      dayIndex: 1,
      dayCount: 3,
      daysToStart: null,
    });
    const items = [
      item("call", "2026-10-19", "2026-10-19T18:00:00Z", {
        title: "Check-in call",
        localTime: "11:00",
        timeZone: "America/Los_Angeles",
      }),
      item("unscheduled", "2026-10-19", null, { title: "Walk the beach" }),
    ];
    const dto = buildStatusTrip(trip, items, "2026-10-19");
    if (!dto || dto.kind !== "ongoing") throw new Error("expected ongoing");
    expect(dto.todayEvents[0]!.time).toBe("11:00 Los Angeles time");
    expect(pickNextTodayEvent(dto.todayEvents, Date.parse("2026-10-19T22:00:00Z"))).toMatchObject({
      id: "unscheduled",
      time: null,
    });
  });

  it("builds a Next departure card with daysToStart in the trip's zone and its dated flight route", () => {
    const today = dateInZone("Pacific/Honolulu", Date.parse("2026-09-28T20:00:00Z"));
    const trip = summary({
      id: "hawaii",
      title: "Hawaii",
      status: tripStatus("2026-10-19", "2026-10-26", today),
      startDate: "2026-10-19",
      daysToStart: daysBetween(today, "2026-10-19"),
    });
    const items = [
      item("f1", "2026-10-19", null, {
        type: "flight",
        flightDetails: {
          plannedDepartureDate: "2026-10-19",
          airline: null,
          flightNumber: null,
          departure: endpoint("SFO"),
          arrival: endpoint("HNL"),
        },
      }),
      item("f2", "2026-10-22", null, {
        type: "flight",
        flightDetails: {
          plannedDepartureDate: "2026-10-22",
          airline: null,
          flightNumber: null,
          departure: endpoint("HNL"),
          arrival: endpoint("OGG"),
        },
      }),
      item("undated-flight", null, null, {
        type: "flight",
        flightDetails: {
          plannedDepartureDate: null,
          airline: null,
          flightNumber: null,
          departure: endpoint("OGG"),
          arrival: endpoint("SFO"),
        },
      }),
    ];
    expect(buildStatusTrip(trip, items, today)).toEqual({
      kind: "upcoming",
      tripId: "hawaii",
      title: "Hawaii",
      daysToStart: 21,
      flightRoute: "SFO → HNL → OGG",
    });
  });

  it("returns null for past trips", () => {
    expect(
      buildStatusTrip(summary({ status: "past", daysToStart: null, daysSinceEnd: 10 }), [], "2026-11-10"),
    ).toBeNull();
  });

  it("shares isAheadToday between StatusCard and Up next selection", () => {
    const noon = Date.parse("2026-10-20T22:00:00Z");
    expect(isAheadToday("2026-10-20T21:00:00Z", noon)).toBe(false);
    expect(isAheadToday("2026-10-20T22:00:00Z", noon)).toBe(true);
    expect(isAheadToday(null, noon)).toBe(true);
    expect(isAheadToday("2026-10-20T21:00:00Z", null)).toBe(true);

    const items = [
      item("past-today", "2026-10-20", "2026-10-20T18:00:00Z"),
      item("tomorrow", "2026-10-21", "2026-10-21T18:00:00Z"),
    ];
    expect(selectUpNextItem({ status: "ongoing", today: "2026-10-20" }, items, noon)?.id).toBe("tomorrow");
    expect(
      selectUpNextItem(
        { status: "ongoing", today: "2026-10-20" },
        [items[0]!, item("day-after", "2026-10-22", "2026-10-22T18:00:00Z")],
        noon,
      ),
    ).toBeNull();
  });
});
