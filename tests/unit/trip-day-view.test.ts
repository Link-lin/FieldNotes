import { describe, expect, it } from "vitest";
import type { PlanItemDTO } from "@/shared/dto";
import { buildLiveDay } from "@/shared/live-day";
import { dayShape, SHAPE_WIDTH } from "@/features/trips/TripPage/DayStrip/day-shape";
import { rowState } from "@/features/trips/TripPage/Timeline/EventRow/row-state";
import { daySun } from "@/features/trips/TripPage/Timeline/day-sun";

const at = (time: string, over: Partial<PlanItemDTO> = {}) =>
  ({
    id: time,
    type: "activity",
    outcome: null,
    localTime: time,
    durationMinutes: 90,
    timelineDate: "2026-12-22",
    sortInstant: `2026-12-22T${time}:00.000Z`,
    flightDetails: null,
    ...over,
  }) as PlanItemDTO;
const ms = (time: string) => Date.parse(`2026-12-22T${time}:00.000Z`);
const hour = SHAPE_WIDTH / 18;

describe("dayShape", () => {
  it("places a bar on the clock from 06:00 to 24:00, as wide as the event is long", () => {
    const [bar] = dayShape([at("15:00", { durationMinutes: 180 })], null);
    expect(bar).toMatchObject({ x: 9 * hour, width: 3 * hour, state: "ahead" });
  });

  it("keeps short events visible and every bar inside the line", () => {
    const [early, late] = dayShape([at("04:00", { durationMinutes: 15 }), at("23:50")], null);
    expect(early).toMatchObject({ x: 0, width: 5 });
    expect(late!.x + late!.width).toBeCloseTo(SHAPE_WIDTH);
  });

  it("leaves out events without a time", () => {
    expect(dayShape([at("10:00", { localTime: null, sortInstant: null })], null)).toEqual([]);
  });

  it("marks what is past, under way, done and skipped", () => {
    const items = [
      at("07:00"),
      at("11:00"),
      at("18:00"),
      at("19:00", { outcome: "done" }),
      at("20:00", { outcome: "skipped" }),
    ];
    const on = buildLiveDay(items, "2026-12-22", ms("11:30")).current?.item.id;
    expect(dayShape(items, ms("11:30"), on).map((b) => b.state)).toEqual(["past", "now", "ahead", "past", "skipped"]);
  });
});

describe("rowState", () => {
  const state = (item: PlanItemDTO, nowMs: number | null, today = "2026-12-22") => {
    const on = nowMs === null ? undefined : buildLiveDay([item], today, nowMs).current?.item.id;
    return rowState(item, today, nowMs, on);
  };

  it("says what an event is doing at this minute", () => {
    expect(state(at("11:00"), ms("10:00"))).toBeNull();
    expect(state(at("11:00"), ms("11:30"))).toBe("now");
    expect(state(at("11:00"), ms("12:30"))).toBe("past");
  });

  it("keeps the outcome a person gave it", () => {
    expect(state(at("11:00", { outcome: "skipped" }), ms("10:00"))).toBe("skipped");
    expect(state(at("11:00", { outcome: "done" }), ms("10:00"))).toBe("done");
  });

  it("goes by the date for an event without a time, or before the browser knows the minute", () => {
    const untimed = at("11:00", { localTime: null, sortInstant: null });
    expect(state(untimed, ms("10:00"))).toBeNull();
    expect(state(untimed, ms("10:00"), "2026-12-23")).toBe("past");
    expect(state(at("11:00"), null)).toBeNull();
    expect(state(at("11:00", { timelineDate: null }), ms("10:00"))).toBeNull();
  });
});

describe("daySun", () => {
  it("gives sunrise and sunset on the trip's clock", () => {
    const [rise, set] = daySun("2026-12-22", "Pacific/Honolulu", { latitude: 22.2, longitude: -159.5 });
    expect(rise).toMatchObject({ label: "Sunrise", time: expect.stringMatching(/^07:1\d$/) });
    expect(set).toMatchObject({ label: "Sunset", time: expect.stringMatching(/^(17:5\d|18:0\d)$/) });
  });

  it("finds the right day east of the date line's far side too", () => {
    const [rise] = daySun("2026-06-21", "Pacific/Auckland", { latitude: -36.8, longitude: 174.8 });
    expect(rise!.time).toMatch(/^07:3\d$/);
  });
});
