import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CACHE } from "@/lib/offline/caches";
import { TILE_LIMIT, tileAt, tileKey, tileOfUrl, tilesAround } from "@/lib/offline/tiles";

const poipu = { latitude: 21.8739, longitude: -159.4547 };

describe("saved map tiles (TRIP-13)", () => {
  it("covers street zooms around each stop, and the stop's own tiles first", () => {
    const tiles = tilesAround([poipu]);
    for (const z of [10, 11, 12, 13, 14]) expect(tiles).toContainEqual(tileAt(poipu, z));
    expect(tiles.filter((t) => t.z === 14)).toHaveLength(9);
    expect(new Set(tiles.map(tileKey)).size).toBe(tiles.length);
  });

  it("never passes the limit for a trip, and keeps every stop's own tiles", () => {
    const stops = Array.from({ length: 40 }, (_, i) => ({ latitude: 20 + i * 0.3, longitude: -159 + i * 0.3 }));
    const tiles = tilesAround(stops);
    expect(tiles).toHaveLength(TILE_LIMIT);
    const keys = new Set(tiles.map(tileKey));
    for (const stop of stops) expect(keys.has(tileKey(tileAt(stop, 12)))).toBe(true);
  });

  it("keeps a tile under its place, whatever the map's version", () => {
    const url = "https://tiles.openfreemap.org/planet/20261216_001001_pt/14/931/7163.pbf";
    expect(tileKey(tileOfUrl(url)!)).toBe("/__tiles__/14/931/7163");
    expect(tileOfUrl("https://tiles.openfreemap.org/fonts/Noto%20Sans%20Regular/0-255.pbf")).toBeNull();
  });

  it("uses the same cache names as the service worker", () => {
    const worker = readFileSync("public/sw.js", "utf8");
    for (const name of Object.values(CACHE)) expect(worker).toContain(`"${name}"`);
  });
});
