import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearForecastCacheForTests, seriesFor } from "@/server/modules/weather/forecast.service";

const NORTH = { latitude: 22.22, longitude: -159.58 };
const SOUTH = { latitude: 21.88, longitude: -159.47 };
const BASE = "http://weather.test";
const FIRST_HOUR = Date.UTC(2026, 11, 21) / 1000;

const answer = (over: Record<string, unknown> = {}) => ({
  hourly: {
    time: [0, 1, 2].map((h) => FIRST_HOUR + h * 3600),
    temperature_2m: [20.4, 21.6, null],
    weather_code: [0, 61, 3],
    precipitation_probability: [5, 90, 40],
    precipitation: [0, 2.5, null],
    ...over,
  },
});
const reply = (body: unknown, status = 200) => vi.fn().mockImplementation(async () => Response.json(body, { status }));

beforeEach(() => clearForecastCacheForTests());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("forecast service (TRIP-20)", () => {
  it("reads rain for the hour that starts, and keeps unknown hours unknown", async () => {
    vi.stubGlobal("fetch", reply(answer()));
    const [series] = await seriesFor(BASE, [NORTH]);
    expect(series).toMatchObject({
      from: FIRST_HOUR * 1000,
      temperature: [20, 22],
      code: [0, 61],
      // What the service gives at 01:00 fell between 00:00 and 01:00.
      chance: [90, 40],
      mm: [2.5, null],
    });
  });

  it("asks for all places at once, telling nothing but rounded coordinates", async () => {
    const fetch = reply([answer(), answer()]);
    vi.stubGlobal("fetch", fetch);
    expect(await seriesFor(BASE, [NORTH, SOUTH])).toHaveLength(2);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe(
      `${BASE}/v1/forecast?latitude=22.22,21.88&longitude=-159.58,-159.47` +
        "&hourly=temperature_2m,precipitation_probability,precipitation,weather_code" +
        "&timeformat=unixtime&timezone=GMT&past_days=1&forecast_days=12",
    );
    expect(init).toMatchObject({
      cache: "no-store",
      headers: { Accept: "application/json", "User-Agent": "FieldNotes/1.0" },
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.body).toBeUndefined();
  });

  it("asks only for what it lacks, once for two asking together, and again after an hour", async () => {
    vi.useFakeTimers();
    const fetch = reply(answer());
    vi.stubGlobal("fetch", fetch);
    await Promise.all([seriesFor(BASE, [NORTH]), seriesFor(BASE, [NORTH])]);
    await seriesFor(BASE, [NORTH]);
    expect(fetch).toHaveBeenCalledTimes(1);
    await seriesFor(BASE, [NORTH, SOUTH]);
    expect(fetch.mock.calls[1]![0]).toContain("latitude=21.88&");
    vi.advanceTimersByTime(3_600_000);
    await seriesFor(BASE, [NORTH]);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["refused", reply({ error: true, reason: "no" }, 400)],
    ["unreachable", vi.fn().mockRejectedValue(new TypeError("fetch failed"))],
    ["slow", vi.fn().mockRejectedValue(new DOMException("timed out", "TimeoutError"))],
    ["not JSON", vi.fn().mockImplementation(async () => new Response("<html>"))],
    ["empty", reply(null)],
    ["short of a column", reply(answer({ precipitation: undefined }))],
    ["of uneven columns", reply(answer({ weather_code: [1] }))],
    ["of words", reply(answer({ temperature_2m: ["a", "b", "c"] }))],
    ["not hourly", reply(answer({ time: [0, 60, 120] }))],
    ["for more places than asked", reply([answer(), answer()])],
  ])("treats an answer that is %s as no forecast, for five minutes", async (_, fetch) => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", fetch);
    expect(await seriesFor(BASE, [NORTH])).toEqual(["failed"]);
    await seriesFor(BASE, [NORTH]);
    expect(fetch).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5 * 60_000);
    await seriesFor(BASE, [NORTH]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
