import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchForecast } from "@/lib/forecast-fetch";
import { awaitForecast, forgetForecast, forgetForecasts, keptForecast } from "@/lib/forecast-store";
import { forgetSavedTrips } from "@/lib/offline/device";

const HOUR = 3_600_000;
const forecast = (hoursOld = 0, from = 0) => ({ readAt: Date.now() - hoursOld * HOUR, from, places: [] });

describe("the forecast kept on the device (TRIP-20)", () => {
  const stored = new Map<string, string>();
  let refused: "nothing" | "writes" | "all";
  const guard = (write: boolean) => {
    if (refused === "all" || (write && refused === "writes")) throw new DOMException("no", "SecurityError");
  };

  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse("2026-12-22T12:00:00Z"), toFake: ["Date"] });
    refused = "nothing";
    vi.stubGlobal("window", {});
    vi.stubGlobal("localStorage", {
      get length() {
        guard(false);
        return stored.size;
      },
      key: (i: number) => [...stored.keys()][i] ?? null,
      getItem: (key: string) => (guard(false), stored.get(key) ?? null),
      setItem: (key: string, value: string) => (guard(true), void stored.set(key, value)),
      removeItem: (key: string) => (guard(true), void stored.delete(key)),
    });
    forgetForecasts();
    stored.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const answer = (body: unknown, status = 200) => vi.stubGlobal("fetch", async () => Response.json(body, { status }));
  const kept = () => stored.get("fn-weather:t");

  it("keeps an answer, and drops it when the server has none to give", async () => {
    const one = forecast();
    answer({ forecast: one });
    expect(await fetchForecast("t")).toBeNull();
    expect(keptForecast("t")).toEqual(one);
    expect(JSON.parse(kept()!)).toEqual(one);
    answer({ forecast: null });
    await fetchForecast("t");
    expect(keptForecast("t")).toBeNull();
    expect(kept()).toBeUndefined();
  });

  it("reads what an earlier visit left, and nothing from what does not parse", () => {
    const one = forecast(1);
    stored.set("fn-weather:t", JSON.stringify(one));
    stored.set("fn-weather:u", "{half");
    expect(keptForecast("t")).toEqual(one);
    expect(keptForecast("u")).toBeNull();
  });

  it("lets no copy past 48 hours pile up", () => {
    stored.set("fn-weather:over", JSON.stringify(forecast(49)));
    stored.set("fn-weather:other", JSON.stringify(forecast(47)));
    keptForecast("t");
    expect([...stored.keys()]).toEqual(["fn-weather:other"]);
  });

  it.each(["writes", "all"] as const)("still shows it from memory when storage refuses %s", async (what) => {
    refused = what;
    const one = forecast();
    answer({ forecast: one });
    expect(await fetchForecast("t")).toBeNull();
    expect(keptForecast("t")).toEqual(one);
  });

  it("holds on to the last one while the service fails", async () => {
    const one = forecast();
    answer({ forecast: one });
    await fetchForecast("t");
    for (const [body, status] of [
      [{ forecast: null, unavailable: true }, 200],
      [{ forecast: forecast(0, 2), unavailable: true }, 200],
      [{ error: {} }, 500],
    ] as const) {
      answer(body, status);
      expect(await fetchForecast("t")).toBe("service");
    }
    expect(keptForecast("t")).toEqual(one);
  });

  it("takes part of a forecast when there was none", async () => {
    const part = forecast();
    answer({ forecast: part, unavailable: true });
    expect(await fetchForecast("t")).toBe("service");
    expect(keptForecast("t")).toEqual(part);
  });

  it("keeps only the answer to the latest request", () => {
    const [older, newer] = [awaitForecast("t"), awaitForecast("t")];
    const two = forecast(0, 2);
    newer(two);
    older(forecast(0, 1));
    expect(keptForecast("t")).toEqual(two);
  });

  it("is removed with its trip and at sign-out, where there are no caches too", async () => {
    awaitForecast("t")(forecast());
    awaitForecast("u")(forecast());
    forgetForecast("t");
    expect([keptForecast("t"), [...stored.keys()]]).toEqual([null, ["fn-weather:u"]]);
    await forgetSavedTrips();
    expect(keptForecast("u")).toBeNull();
    expect([...stored.keys()]).toEqual(["fn-forgotten"]);
  });

  it("writes nothing when the person signed out while it was on its way", async () => {
    vi.stubGlobal("fetch", async () => {
      await forgetSavedTrips();
      return Response.json({ forecast: forecast() });
    });
    await fetchForecast("t");
    expect(kept()).toBeUndefined();
    expect(keptForecast("t")).toBeNull();
  });

  it("writes nothing when another tab signed out meanwhile", async () => {
    vi.stubGlobal("fetch", async () => {
      stored.set("fn-forgotten", "now");
      return Response.json({ forecast: forecast() });
    });
    await fetchForecast("t");
    expect(kept()).toBeUndefined();
  });
});
