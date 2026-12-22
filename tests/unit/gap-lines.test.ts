import { describe, expect, it } from "vitest";
import type { SunMark } from "@/features/trips/TripPage/Timeline/day-sun";
import { freeFrom, gapLines } from "@/features/trips/TripPage/Timeline/gap-lines";
import type { DayFreeWindow } from "@/shared/trip-insights";

const window: DayFreeWindow = {
  afterItemId: "a",
  beforeItemId: "b",
  startLocalTime: "08:00",
  endLocalTime: "18:00",
  gapMinutes: 600,
};
const sun: SunMark[] = [
  { label: "Sunrise", time: "07:14" },
  { label: "Sunset", time: "18:00" },
];
const rows = [
  { id: "a", clock: "06:30" },
  { id: "b", clock: "18:00" },
];
const read = (lines: ReturnType<typeof gapLines>) =>
  [...lines].map(([at, list]) => [at, list.map((line) => `${line.kind} ${line.time}`)]);

describe("freeFrom", () => {
  it("starts from now today, and drops a window that has passed", () => {
    expect(freeFrom(window, null)).toBe(window);
    expect(freeFrom(window, "07:00")).toBe(window);
    expect(freeFrom(window, "14:05")?.startLocalTime).toBe("14:05");
    expect(freeFrom(window, "18:00")).toBeNull();
  });
});

describe("gapLines", () => {
  it("puts sunrise, free time and sunset between the rows in time order", () => {
    expect(read(gapLines(rows, sun, [window], null))).toEqual([
      [1, ["sun 07:14", "free 08:00"]],
      [2, ["sun 18:00"]],
    ]);
  });

  it("leaves out a sunrise that comes before everything planned", () => {
    expect(read(gapLines([{ id: "a", clock: "09:00" }], sun, [], null))).toEqual([[1, ["sun 18:00"]]]);
  });
});
