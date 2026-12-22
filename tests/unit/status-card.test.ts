import { describe, expect, it } from "vitest";
import type { TripSummaryDTO } from "@/shared/dto";
import { selectStatusTrip } from "@/shared/trip-status";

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

describe("the trip the dashboard card is about (DASH-7)", () => {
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
});
