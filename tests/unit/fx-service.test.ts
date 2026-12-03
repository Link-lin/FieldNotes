import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearFxCacheForTests, fetchReferenceRates, invertRateTo8Decimals } from "@/server/modules/trips/fx.service";

describe("fx.service", () => {
  beforeEach(() => {
    clearFxCacheForTests();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  afterEach(() => {
    clearFxCacheForTests();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("inverts base rates accurately to 8 decimal places with half-up BigInt rounding", () => {
    expect(invertRateTo8Decimals(150)).toBe("0.00666667");
    expect(invertRateTo8Decimals(0.92)).toBe("1.08695652");
    expect(invertRateTo8Decimals(25000)).toBe("0.00004");
    expect(invertRateTo8Decimals(1e-7)).toBe("10000000");
    expect(invertRateTo8Decimals(0)).toBeNull();
    expect(invertRateTo8Decimals(-5)).toBeNull();
    expect(invertRateTo8Decimals(Number.NaN)).toBeNull();
    expect(invertRateTo8Decimals("150")).toBeNull();
  });

  it("uses custom FX_RATES_URL without throttling and sends only ISO currency codes", async () => {
    vi.stubEnv("FX_RATES_URL", "https://fx.example.test/v1/latest/");
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ base: "USD", rates: { JPY: 150, EUR: 0.92 } }), { status: 200 }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const rates = await fetchReferenceRates(["JPY", "USD", "EUR", "INVALID", "JPY"], "USD");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, init] = fetchMock.mock.calls[0]!;
    const url = new URL(String(calledUrl));
    expect(url.origin + url.pathname).toBe("https://fx.example.test/v1/latest");
    expect(url.searchParams.get("base")).toBe("USD");
    expect(url.searchParams.get("symbols")).toBe("EUR,JPY");
    expect([...url.searchParams.keys()].sort()).toEqual(["base", "symbols"]);
    expect((init as RequestInit).cache).toBe("no-store");

    expect(rates.get("JPY")).toBe("0.00666667");
    expect(rates.get("EUR")).toBe("1.08695652");
    expect(rates.has("USD")).toBe(false);

    // Second call hits 1-hour cache with zero upstream calls
    const cached = await fetchReferenceRates(["JPY", "EUR"], "USD");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(cached.get("JPY")).toBe("0.00666667");
    expect(cached.get("EUR")).toBe("1.08695652");
  });

  it("queries Frankfurter first and falls back to open.er-api for non-ECB currencies", async () => {
    vi.stubEnv("FX_RATES_URL", "");
    vi.useFakeTimers();

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith("https://api.frankfurter.dev/v1/latest")) {
        return new Response(JSON.stringify({ base: "USD", rates: { EUR: 0.92 } }), { status: 200 });
      }
      if (url === "https://open.er-api.com/v6/latest/USD") {
        return new Response(JSON.stringify({ result: "success", rates: { TWD: 32.5, VND: 25000 } }), {
          status: 200,
        });
      }
      return new Response("Not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const pending = fetchReferenceRates(["EUR", "TWD", "VND"], "USD");
    await vi.advanceTimersByTimeAsync(1100);
    const rates = await pending;

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0]![0])).toBe(
      "https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR,TWD,VND",
    );
    expect(String(fetchMock.mock.calls[1]![0])).toBe("https://open.er-api.com/v6/latest/USD");
    expect(rates.get("EUR")).toBe("1.08695652");
    expect(rates.get("TWD")).toBe("0.03076923");
    expect(rates.get("VND")).toBe("0.00004");
  });

  it("disables external network calls for FX_RATES_URL=off, bad schemes, or embedded credentials", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    for (const bad of [
      "off",
      "OFF",
      "ftp://fx.example.test",
      "file:///etc/passwd",
      "https://user:pass@fx.example.test",
    ]) {
      vi.stubEnv("FX_RATES_URL", bad);
      const res = await fetchReferenceRates(["JPY"], "USD");
      expect(res.size).toBe(0);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("enforces LRU eviction at 500 entries and degrades cleanly on network failure", async () => {
    vi.stubEnv("FX_RATES_URL", "https://fx.example.test/latest");
    const fetchMock = vi.fn().mockImplementation(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      const base = url.searchParams.get("base")!;
      const syms = (url.searchParams.get("symbols") ?? "").split(",").filter(Boolean);
      const rates: Record<string, number> = {};
      for (const s of syms) rates[s] = 2;
      return new Response(JSON.stringify({ base, rates }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    // Populate > 500 entries (10 bases * 60 targets = 600 pairs)
    const bases = ["USD", "EUR", "GBP", "JPY", "AUD", "CAD", "CHF", "CNY", "HKD", "SGD"];
    const targets = [
      "AED",
      "ARS",
      "BAM",
      "BBD",
      "BDT",
      "BHD",
      "BIF",
      "BMD",
      "BND",
      "BOB",
      "BRL",
      "BSD",
      "BTN",
      "BWP",
      "BYN",
      "BZD",
      "CLP",
      "COP",
      "CRC",
      "CUP",
      "CVE",
      "CZK",
      "DJF",
      "DKK",
      "DOP",
      "DZD",
      "EGP",
      "ERN",
      "ETB",
      "FJD",
      "FKP",
      "GEL",
      "GHS",
      "GIP",
      "GMD",
      "GNF",
      "GTQ",
      "GYD",
      "HNL",
      "HTG",
      "HUF",
      "IDR",
      "ILS",
      "INR",
      "IQD",
      "IRR",
      "ISK",
      "JMD",
      "JOD",
      "KES",
      "KGS",
      "KHR",
      "KMF",
      "KPW",
      "KRW",
      "KWD",
      "KYD",
      "KZT",
      "LAK",
      "LBP",
    ];
    for (const base of bases) {
      await fetchReferenceRates(targets, base);
    }
    const callsAfterPopulate = fetchMock.mock.calls.length;
    expect(callsAfterPopulate).toBe(10);

    // First base ("AED->USD") was evicted due to 500-entry cap, so querying it triggers a refetch
    await fetchReferenceRates(["AED"], "USD");
    expect(fetchMock.mock.calls.length).toBe(callsAfterPopulate + 1);

    // Network rejection degrades cleanly without throwing
    clearFxCacheForTests();
    fetchMock.mockRejectedValueOnce(new Error("timeout"));
    const failed = await fetchReferenceRates(["JPY"], "USD");
    expect(failed.size).toBe(0);
  });
});
