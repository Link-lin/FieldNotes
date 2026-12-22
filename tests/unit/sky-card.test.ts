import { describe, expect, it } from "vitest";
import type { PlanItemDTO, TripDetailDTO } from "@/shared/dto";
import { buildLiveDay } from "@/shared/live-day";
import { daySun } from "@/shared/day-sun";
import { computeLodgingByNight } from "@/shared/trip-insights";
import { lasting, skyLook, skyState, type LiveContext } from "@/features/trips/live-day/sky";

const trip = {
  startDate: "2026-12-21",
  endDate: "2026-12-23",
  timeZone: "UTC",
  atlasLocation: null,
  destination: "Kauaʻi",
} as TripDetailDTO["trip"];

const event = (id: string, date: string, time: string | null, over: Partial<PlanItemDTO> = {}) =>
  ({
    id,
    title: id,
    type: "activity",
    outcome: null,
    bookingStatus: "not_required",
    coordinates: null,
    durationMinutes: 60,
    localTime: time,
    timelineDate: date,
    sortInstant: time ? `${date}T${time}:00.000Z` : null,
    flightDetails: null,
    createdAt: "",
    ...over,
  }) as PlanItemDTO;

function context(items: PlanItemDTO[], date: string, time: string): LiveContext {
  const nowMs = Date.parse(`${date}T${time}:00.000Z`);
  return {
    trip,
    items,
    live: buildLiveDay(items, date, nowMs),
    today: date,
    nowMs,
    lodgingByNight: computeLodgingByNight(items),
  };
}
const state = (items: PlanItemDTO[], date: string, time: string) => skyState(context(items, date, time));

const day = [event("beach", "2026-12-22", "10:00"), event("dinner", "2026-12-22", "19:00")];

describe("what the sky card says (TRIP-16)", () => {
  it("counts down before the trip and says nothing after it", () => {
    expect(state(day, "2026-12-09", "12:00")).toMatchObject({
      kind: "before",
      daysToStart: 12,
      first: { id: "beach" },
    });
    expect(state([], "2026-12-20", "12:00")).toMatchObject({ kind: "before", daysToStart: 1, first: null });
    expect(state(day, "2026-12-24", "12:00")).toBeNull();
  });

  it("follows the day: next, on, next again, open", () => {
    expect(state(day, "2026-12-22", "09:55")).toMatchObject({ kind: "next", minutesUntil: 5 });
    expect(state(day, "2026-12-22", "10:00")).toMatchObject({ kind: "on", minutesLeft: 60, next: {} });
    expect(state(day, "2026-12-22", "11:00")).toMatchObject({ kind: "next", slot: { item: { id: "dinner" } } });
    expect(state(day, "2026-12-22", "23:50")).toEqual({ kind: "open", untimed: [] });
  });

  it("is open with no timed events, naming the untimed ones", () => {
    const untimed = event("shop", "2026-12-22", null);
    expect(state([untimed], "2026-12-22", "09:00")).toEqual({ kind: "open", untimed: [untimed] });
    const stay = event("hotel", "2026-12-22", null, { type: "lodging", durationMinutes: 2880 });
    expect(state([stay], "2026-12-22", "09:00")).toMatchObject({ kind: "open" });
  });

  it("never counts down to or from nothing", () => {
    for (const time of ["09:59", "10:00", "10:59", "18:59", "19:59"]) {
      const said = state(day, "2026-12-22", time)!;
      if (said.kind === "next") expect(said.minutesUntil).toBeGreaterThan(0);
      if (said.kind === "on") expect(said.minutesLeft).toBeGreaterThan(0);
    }
    expect(lasting(1)).toBe("1 min");
    expect(lasting(100)).toBe("1 h 40 min");
  });

  it("picks the sky by the local hour when nothing has a place, without sunrise", () => {
    const phase = (time: string) => skyLook(context(day, "2026-12-22", time)).phase;
    expect(["02:00", "06:30", "12:00", "17:30", "19:30", "23:00"].map(phase)).toEqual([
      "night",
      "dawn",
      "day",
      "golden",
      "dusk",
      "night",
    ]);
    expect(skyLook(context(day, "2026-12-22", "12:00")).sun).toBeNull();
  });

  it("reads the sun where the timeline does, and tomorrow's sunrise once it has set", () => {
    const at = { latitude: 22.2, longitude: -159.5, source: "lookup" as const };
    const items = [event("lookout", "2026-12-22", "16:00", { coordinates: at })];
    const zone = "Pacific/Honolulu";
    const sunAt = (hhmm: string) => {
      const nowMs = Date.parse(`2026-12-22T${hhmm}:00-10:00`);
      return skyLook({ ...context(items, "2026-12-22", "12:00"), trip: { ...trip, timeZone: zone }, nowMs }).sun;
    };
    const [rise, set] = daySun("2026-12-22", zone, at);
    expect(sunAt("05:00")).toEqual(rise);
    expect(sunAt("12:00")).toEqual(set);
    expect(sunAt("20:00")).toEqual(daySun("2026-12-23", zone, at)[0]);
  });
});
