import { describe, expect, it } from "vitest";
import { skyPhase, sunTimes } from "@/shared/sun";

const lihue = { latitude: 21.98, longitude: -159.37 };
const queenstown = { latitude: -45.03, longitude: 168.66 };
const longyearbyen = { latitude: 78.22, longitude: 15.65 };

const minutesFrom = (ms: number, iso: string) => Math.abs(ms - Date.parse(iso)) / 60_000;

describe("sunTimes", () => {
  it("finds sunrise and sunset in Lihue on 22 December 2026", () => {
    const times = sunTimes(Date.parse("2026-12-22T14:00:00-10:00"), lihue)!;
    expect(minutesFrom(times.sunriseMs, "2026-12-22T07:11:00-10:00")).toBeLessThan(5);
    expect(minutesFrom(times.sunsetMs, "2026-12-22T18:02:00-10:00")).toBeLessThan(5);
  });

  it("gives a long December day south of the equator", () => {
    const times = sunTimes(Date.parse("2026-12-22T12:00:00+13:00"), queenstown)!;
    expect(minutesFrom(times.sunriseMs, "2026-12-22T05:53:00+13:00")).toBeLessThan(5);
    expect(minutesFrom(times.sunsetMs, "2026-12-22T21:32:00+13:00")).toBeLessThan(5);
  });

  it("is null where the sun stays down or up all day", () => {
    expect(sunTimes(Date.parse("2026-12-22T12:00:00Z"), longyearbyen)).toBeNull();
    expect(sunTimes(Date.parse("2026-06-21T12:00:00Z"), longyearbyen)).toBeNull();
  });
});

describe("skyPhase", () => {
  const phase = (time: string) => skyPhase(Date.parse(`2026-12-22T${time}:00-10:00`), lihue);

  it("follows a day through night, dawn, day, golden light and dusk", () => {
    expect(["05:00", "07:00", "13:00", "17:40", "18:15", "23:00"].map(phase)).toEqual([
      "night",
      "dawn",
      "day",
      "golden",
      "dusk",
      "night",
    ]);
  });
});
