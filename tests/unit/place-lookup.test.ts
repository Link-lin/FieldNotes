import { afterEach, describe, expect, it, vi } from "vitest";
import { placeMatches, placeQueries, type GeocodeRow } from "@/server/modules/places/geocode.rules";
import { findPlaceCandidates } from "@/server/modules/places/geocode.service";

const destination = "Maui and Hawaiʻi Island, Hawaii";
const venue = (name: string, extra: Partial<GeocodeRow> = {}): GeocodeRow => ({
  name,
  address_line1: name,
  formatted: `${name}, Maui County, HI, United States of America`,
  lat: 20.91,
  lon: -156.24,
  county: "Maui County",
  state: "Hawaii",
  country: "United States",
  country_code: "us",
  result_type: "amenity",
  rank: { confidence: 1 },
  ...extra,
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("place queries", () => {
  it("preserves a qualified venue instead of appending the multi-island trip", () => {
    expect(placeQueries("Grand Wailea, Wailea, Maui, Hawaii", destination)[0]).toBe(
      "Grand Wailea, Wailea, Maui, Hawaii",
    );
    expect(placeQueries("Livraria Lello, Porto, Portugal", "Lisbon & Porto")[0]).toBe(
      "Livraria Lello, Porto, Portugal",
    );
    expect(placeQueries("Nishiki Market", "Kyoto, Japan")[0]).toBe("Nishiki Market, Kyoto, Japan");
  });
  it("bounds retries and removes repeated locality text without losing the original query", () => {
    const queries = placeQueries("Twin Falls Maui, Haiku, Maui, Hawaii", destination);
    expect(queries).toEqual([
      "Twin Falls Maui, Haiku, Maui, Hawaii",
      "Twin Falls, Haiku, Maui, Hawaii",
      "Twin Falls, Maui, Hawaii",
    ]);
    expect(placeQueries("Mauna Kea, Hawaiʻi Island, Hawaii", destination)).toEqual([
      "Mauna Kea, Hawaiʻi Island, Hawaii",
      "Mauna Kea, Hawaii",
    ]);
  });
  it("adds a Hawaii County query variant for Big Island and avoids injecting conflicting islands", () => {
    expect(placeQueries("Greenwell Farms, Kealakekua, Big Island, HI", destination)).toEqual([
      "Greenwell Farms, Kealakekua, Big Island, HI",
      "Greenwell Farms, Kealakekua, Hawaii County, HI",
      "Greenwell Farms, Hawaii County, HI",
    ]);
    expect(placeQueries("Greenwell Farms", "Maui, Big Island, Hawaii")).toEqual(["Greenwell Farms, Hawaii"]);
    expect(placeQueries("Greenwell Farms", "Oahu, Maui, Hawaii")).toEqual(["Greenwell Farms, Hawaii"]);
    expect(placeQueries("Greenwell Farms", "Maui + Big Island, Hawaii")).toEqual(["Greenwell Farms, Hawaii"]);
  });
});

describe("pin relevance and ambiguity", () => {
  it("keeps street address context and accepts a combined state/postcode qualifier", () => {
    const duke = venue("Duke's Waikiki", {
      city: "Honolulu",
      county: "Honolulu County",
      state_code: "HI",
      postcode: "96815",
    });
    expect(placeMatches([duke], "Duke's Waikiki, 2335 Kalākaua Ave, Honolulu", "Hawaii").suggestedIndex).toBe(0);
    const address = {
      ...duke,
      name: undefined,
      formatted: "2169 Kalia Rd, Honolulu, HI 96815, United States",
      result_type: "building",
    };
    expect(placeMatches([address], "2169 Kalia Rd, Honolulu, HI 96815", "Hawaii").suggestedIndex).toBe(0);
    expect(
      placeMatches([{ ...address, postcode: "96814" }], "2169 Kalia Rd, Honolulu, HI 96815", "Hawaii").candidates,
    ).toHaveLength(0);
  });
  it("rejects a matching name in the wrong region and streets with an unrelated name", () => {
    const rows = [venue("Twin Falls", { state: "Idaho", county: "Twin Falls County" }), venue("Hawaii Street")];
    expect(placeMatches(rows, "Twin Falls, Maui, Hawaii", destination)).toEqual({
      candidates: [],
      suggestedIndex: null,
    });
    expect(
      placeMatches(
        [venue("Hawaii", { state: "Laguna", country: "Philippines", county: "Laguna" })],
        "Waiʻānapanapa State Park, Hana, Maui, Hawaii",
        destination,
      ).candidates,
    ).toHaveLength(0);
  });
  it("does not confuse Hawaii Island with a different island in Hawaii", () => {
    expect(
      placeMatches([venue("Rainbow Falls")], "Rainbow Falls, Hawaiʻi Island, Hawaii", destination).candidates,
    ).toHaveLength(0);
  });
  it("suggests an exact named venue with verified locality even below the old .95 cutoff", () => {
    const match = venue("Punalu'u Black Sand Beach", { county: "Hawaiʻi County", rank: { confidence: 0.79 } });
    const result = placeMatches(
      [match, venue("49 Black Sand Beach", { county: "Hawaii County" })],
      "Punaluʻu Black Sand Beach, Kaʻū, Hawaiʻi Island, Hawaii",
      destination,
    );
    expect(result.candidates).toHaveLength(1);
    expect(result.suggestedIndex).toBe(0);
  });
  it("does not let a campground displace the requested park", () => {
    const result = placeMatches(
      [venue("Waiʻānapanapa State Park Campground", { lat: 20.8 }), venue("Wai‘ānapanapa State Park")],
      "Waiʻānapanapa State Park, Hana, Maui, Hawaii",
      destination,
    );
    expect(result.candidates[0]?.label).toContain("Wai‘ānapanapa State Park,");
    expect(result.suggestedIndex).toBe(0);
  });
  it("knows a place by the name on its door, and puts it before the station named after it", () => {
    const paris = { county: undefined, city: "Paris", state: "Ile-de-France", country: "France", country_code: "fr" };
    const museum = venue("Museum of Orsay", {
      ...paris,
      formatted: "Museum of Orsay, 75007 Paris, France",
      other_names: { name: "Musée d'Orsay", "name:es": "Museo de Orsay", old_name: "Gare d'Orsay", ref: "MO" },
    });
    const station = venue("Musée d'Orsay", { ...paris, lat: 20.9107, formatted: "Musée d'Orsay, 75343 Paris, France" });
    const find = (name: string, rows = [museum, station]) => placeMatches(rows, name, "Paris, France");
    expect(find("Musée d'Orsay")).toMatchObject({
      candidates: [{ label: "Museum of Orsay, 75007 Paris, France" }, { label: "Musée d'Orsay, 75343 Paris, France" }],
      suggestedIndex: 0,
    });
    expect(find("Museo de Orsay", [museum]).suggestedIndex).toBe(0);
    expect(find("Museum of Orsay", [museum]).suggestedIndex).toBe(0);
    // What it used to be called, and its codes, can belong to another place now.
    expect(find("Gare d'Orsay", [museum]).suggestedIndex).toBeNull();
    expect(find("MO", [museum]).candidates).toEqual([]);
  });
  it("reads several names in one value, and survives names that are not text", () => {
    const place = (other_names: unknown) =>
      placeMatches([venue("Prado Museum", { other_names })], "El Prado, Maui, Hawaii", destination).suggestedIndex;
    expect(place({ alt_name: "Museo del Prado;El Prado" })).toBe(0);
    for (const odd of [null, "El Prado", 7, { name: 7 }, { name: null }, { name: ["El Prado"] }])
      expect(place(odd)).toBeNull();
  });
  it("leaves two plausible same-name venues far apart for the owner to choose", () => {
    const result = placeMatches(
      [
        venue("Kilauea Visitor Center"),
        venue("Kilauea Visitor Center", {
          lat: 22.23,
          lon: -159.41,
          county: "Kauai County",
          rank: { confidence: 0.7 },
        }),
      ],
      "Kilauea Visitor Center, Hawaii",
      "Hawaii",
    );
    expect(result.candidates).toHaveLength(2);
    expect(result.suggestedIndex).toBeNull();
  });
  it("never preselects an area or an unqualified global result", () => {
    expect(
      placeMatches([venue("Maui", { result_type: "county" })], "Maui, Hawaii", "Hawaii").suggestedIndex,
    ).toBeNull();
    expect(placeMatches([venue("Central Park")], "Central Park", "Paris & London").suggestedIndex).toBeNull();
  });
  it("discards invalid coordinates", () => {
    expect(
      placeMatches(
        [venue("Twin Falls", { lat: 95 }), venue("Twin Falls", { lon: NaN })],
        "Twin Falls, Maui, Hawaii",
        destination,
      ).candidates,
    ).toHaveLength(0);
  });
  it("matches Big Island and Oahu island aliases and US state codes while rejecting wrong islands", () => {
    const greenwellBigIsland = venue("Greenwell Farms", {
      city: "Kealakekua",
      county: "Hawaii County",
      formatted: "Greenwell Farms, Kealakekua, HI, United States",
    });
    const greenwellMaui = venue("Greenwell Farms", {
      city: "Kihei",
      county: "Maui County",
      formatted: "Greenwell Farms, Kihei, HI, United States",
    });
    const bigIslandResult = placeMatches(
      [greenwellMaui, greenwellBigIsland],
      "Greenwell Farms, Kealakekua, Big Island, HI",
      destination,
    );
    expect(bigIslandResult.candidates).toHaveLength(1);
    expect(bigIslandResult.candidates[0]?.label).toContain("Kealakekua");
    expect(bigIslandResult.suggestedIndex).toBe(0);

    const shaveIce = venue("Matsumoto Shave Ice", {
      city: "Haleiwa",
      county: "Honolulu County",
      formatted: "Matsumoto Shave Ice, Haleiwa, HI, United States",
    });
    const mauiShaveIce = venue("Matsumoto Shave Ice", {
      city: "Lahaina",
      county: "Maui County",
      formatted: "Matsumoto Shave Ice, Lahaina, HI, United States",
    });
    const oahuResult = placeMatches(
      [mauiShaveIce, shaveIce],
      "Matsumoto Shave Ice, Haleiwa, Oahu, Hawaii",
      "Oahu, Maui, Hawaii",
    );
    expect(oahuResult.candidates).toHaveLength(1);
    expect(oahuResult.candidates[0]?.label).toContain("Haleiwa");
    expect(oahuResult.suggestedIndex).toBe(0);
  });
  it("auto-pins shorter subset OSM landmark names and non-admin result types without accepting extra words", () => {
    const punaluu = venue("Punaluʻu Beach", {
      county: "Hawaiʻi County",
      result_type: "natural",
      formatted: "Punaluʻu Beach, Hawaiʻi County, HI, United States",
    });
    const punaluuRes = placeMatches([punaluu], "Punaluʻu Black Sand Beach, Big Island, Hawaii", destination);
    expect(punaluuRes.candidates).toHaveLength(1);
    expect(punaluuRes.suggestedIndex).toBe(0);

    const akaka = venue("ʻAkaka Falls", {
      county: "Hawaii County",
      result_type: "natural",
      formatted: "ʻAkaka Falls, Honomu, HI, United States",
    });
    const akakaRes = placeMatches([akaka], "Akaka Falls State Park, Big Island, Hawaii", destination);
    expect(akakaRes.candidates).toHaveLength(1);
    expect(akakaRes.suggestedIndex).toBe(0);

    // Extra words like "Parking" must NOT qualify as a subset auto-pin.
    const akakaParking = venue("Akaka Falls Parking", {
      county: "Hawaii County",
      result_type: "amenity",
    });
    const parkingRes = placeMatches([akakaParking], "Akaka Falls State Park, Big Island, Hawaii", destination);
    expect(parkingRes.suggestedIndex).toBeNull();

    // Bare 1-word "Akaka" with result_type: "unknown" must never auto-pin as a landmark.
    const bareAkaka = venue("Akaka", {
      county: "Hawaii County",
      result_type: "unknown",
      formatted: "Akaka, Hawaii County, HI, United States",
    });
    expect(
      placeMatches([bareAkaka], "Akaka Falls State Park, Big Island, Hawaii", destination).suggestedIndex,
    ).toBeNull();
  });

  it("rejects Big Island suburb false positives like Hawaii Kai and never auto-pins islands, suburbs, or districts", () => {
    const hawaiiKai = venue("Kona Brewing Co", {
      suburb: "Hawaii Kai",
      county: "Honolulu County",
      state: "Hawaii",
      formatted: "Kona Brewing Co, Hawaii Kai, Honolulu County, HI, United States",
    });
    const kailuaKona = venue("Kona Brewing Co", {
      city: "Kailua-Kona",
      county: "Hawaii County",
      state: "Hawaii",
      formatted: "Kona Brewing Co, Kailua-Kona, Hawaii County, HI, United States",
    });
    const konaRes = placeMatches([hawaiiKai, kailuaKona], "Kona Brewing Co, Big Island, Hawaii", destination);
    expect(konaRes.candidates).toHaveLength(1);
    expect(konaRes.candidates[0]?.label).toContain("Kailua-Kona");
    expect(konaRes.suggestedIndex).toBe(0);
    expect(placeMatches([hawaiiKai], "Kona Brewing Co, Hawaiʻi Island, Hawaii", destination).candidates).toHaveLength(
      0,
    );

    // Island aliases never auto-pin regardless of result_type.
    expect(
      placeMatches([venue("Oahu", { county: "Honolulu County", result_type: "natural" })], "Oahu, Hawaii", "Hawaii")
        .suggestedIndex,
    ).toBeNull();
    expect(
      placeMatches(
        [venue("Big Island", { county: "Hawaii County", result_type: "natural" })],
        "Big Island, Hawaii",
        "Hawaii",
      ).suggestedIndex,
    ).toBeNull();

    // Towns/suburbs/districts/unknown 1-word places never auto-pin.
    for (const resultType of ["suburb", "district", "unknown"] as const) {
      expect(
        placeMatches(
          [venue("Hilo", { county: "Hawaii County", result_type: resultType })],
          "Hilo, Big Island, Hawaii",
          destination,
        ).suggestedIndex,
      ).toBeNull();
    }

    // Suburb row for a beach query must not auto-pin.
    expect(
      placeMatches(
        [venue("Lanikai", { result_type: "suburb", county: "Honolulu County" })],
        "Lanikai Beach, Oahu, Hawaii",
        "Oahu, Hawaii",
      ).suggestedIndex,
    ).toBeNull();
  });
});

describe("bounded provider lookup", () => {
  it("retries irrelevant results with a simpler query and returns the relevant place", async () => {
    vi.stubEnv("GEOAPIFY_API_KEY", "test-key");
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ results: [venue("Hawaii Street")] }))
      .mockResolvedValueOnce(Response.json({ results: [venue("Twin Falls")] }));
    vi.stubGlobal("fetch", fetcher);
    const result = await findPlaceCandidates("Twin Falls Maui, Haiku, Maui, Hawaii", destination);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(result.suggestedIndex).toBe(0);
    expect(new URL(fetcher.mock.calls[0]![0]).searchParams.get("text")).toBe("Twin Falls Maui, Haiku, Maui, Hawaii");
  });
  it("returns no pin after bounded unrelated responses", async () => {
    vi.stubEnv("GEOAPIFY_API_KEY", "test-key");
    const fetcher = vi.fn().mockImplementation(async () => Response.json({ results: [null, venue("Hawaii Street")] }));
    vi.stubGlobal("fetch", fetcher);
    expect(await findPlaceCandidates("Twin Falls Maui, Haiku, Maui, Hawaii", destination)).toEqual({
      candidates: [],
      suggestedIndex: null,
    });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it("does not retry provider errors or expose the key", async () => {
    vi.stubEnv("GEOAPIFY_API_KEY", "test-key");
    const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 429 }));
    vi.stubGlobal("fetch", fetcher);
    await expect(findPlaceCandidates("Twin Falls, Maui, Hawaii", destination)).rejects.toMatchObject({
      code: "place_lookup_failed",
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
