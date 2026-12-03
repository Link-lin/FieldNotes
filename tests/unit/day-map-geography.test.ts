import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { outlinePaths, outlinePathsFull, outlineProjection } from "@/features/trips/TripPage/MapPanel/DayMap/geography";

describe("day map's bundled geographic outline", () => {
  it("derives land from countries-10m without importing duplicate land-10m.json", () => {
    const src = readFileSync(
      resolve(process.cwd(), "src/features/trips/TripPage/MapPanel/DayMap/geography.ts"),
      "utf8",
    );
    expect(src).not.toMatch(/from\s+["']world-atlas\/land-10m\.json["']/);
    expect(src).toContain("countries-10m.json");
  });

  it("keeps Hawaiian places aligned with their pins and draws nearby land", () => {
    const lon = -157.86;
    const lat = 21.31;
    const horizontalScale = Math.cos((lat * Math.PI) / 180);
    const projection = outlineProjection({
      medianLon: lon,
      horizontalScale,
      fitScale: 35,
      centerX: lon * horizontalScale,
      centerY: -lat,
      width: 400,
      height: 340,
    });
    const honolulu = projection([lon, lat]);
    const hilo = projection([-155.09, 19.7]);
    expect(honolulu?.[0]).toBeCloseTo(200);
    expect(honolulu?.[1]).toBeCloseTo(170);
    expect(hilo?.[0]).toBeGreaterThan(honolulu![0]);
    expect(hilo?.[1]).toBeGreaterThan(honolulu![1]);
    expect(outlinePaths(projection).land.length).toBeGreaterThan(100);
  });

  it("places stops on either side of the date line close together", () => {
    const projection = outlineProjection({
      medianLon: -180,
      horizontalScale: 1,
      fitScale: 20,
      centerX: -180,
      centerY: 0,
      width: 400,
      height: 340,
    });
    const west = projection([179.8, 0]);
    const east = projection([-179.8, 0]);
    expect(west).not.toBeNull();
    expect(east).not.toBeNull();
    expect(Math.abs(west![0] - east![0])).toBeLessThan(10);
  });

  it("matches full-world projection exactly across islands, inland borders, and the date line, and caches results", () => {
    const cases = [
      { name: "Honolulu", lon: -157.86, lat: 21.31, fitScale: 45 },
      { name: "Maui", lon: -156.5, lat: 20.8, fitScale: 50 },
      { name: "Tokyo", lon: 139.69, lat: 35.69, fitScale: 50 },
      { name: "Kyoto", lon: 135.77, lat: 35.01, fitScale: 80 },
      { name: "London", lon: -0.12, lat: 51.5, fitScale: 50 },
      { name: "NYC", lon: -74.0, lat: 40.71, fitScale: 50 },
      { name: "Sydney", lon: 151.21, lat: -33.87, fitScale: 50 },
      { name: "Lisbon", lon: -9.14, lat: 38.72, fitScale: 90 },
      { name: "Central Europe borders", lon: 7.5, lat: 47.5, fitScale: 35 },
      { name: "Fiji antimeridian", lon: -179.9, lat: -16.8, fitScale: 40 },
      { name: "Kansas interior", lon: -98.5, lat: 38.5, fitScale: 35 },
      { name: "Open Pacific", lon: -140, lat: 0, fitScale: 50 },
    ];
    for (const c of cases) {
      const horizontalScale = Math.cos((c.lat * Math.PI) / 180);
      const proj = outlineProjection({
        medianLon: c.lon,
        horizontalScale,
        fitScale: c.fitScale,
        centerX: c.lon * horizontalScale,
        centerY: -c.lat,
        width: 400,
        height: 340,
      });
      const culled = outlinePaths(proj);
      const full = outlinePathsFull(proj);
      expect(culled.land, `${c.name} land`).toBe(full.land);
      expect(culled.borders, `${c.name} borders`).toBe(full.borders);
      expect(culled.land.length, `${c.name} non-empty land`).toBeGreaterThan(20);
      if (c.name === "Central Europe borders") {
        expect(culled.borders.length, `${c.name} non-empty borders`).toBeGreaterThan(20);
      }
      // Repeated call with identical projection parameters hits module cache and returns same object.
      const proj2 = outlineProjection({
        medianLon: c.lon,
        horizontalScale,
        fitScale: c.fitScale,
        centerX: c.lon * horizontalScale,
        centerY: -c.lat,
        width: 400,
        height: 340,
      });
      expect(outlinePaths(proj2)).toBe(culled);
    }
  });
});
