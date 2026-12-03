import { describe, expect, it } from "vitest";
import {
  curvedGroundFallback,
  greatCircleArc,
  greatCircleSegments,
  isGroundLegRoutable,
  MAX_ROUTED_KM,
  MIN_ROUTED_KM,
  roundRouteCoord,
  routeLegsPostSchema,
} from "@/shared/route-geometry";

describe("greatCircleArc & greatCircleSegments", () => {
  const SFO: [number, number] = [37.61981, -122.37482];
  const HNL: [number, number] = [21.31839, -157.92567];
  const NRT: [number, number] = [35.76858, 140.38871];
  const TYO: [number, number] = [35.6762, 139.6503];

  it("interpolates along the spherical slerp path with exact [lon, lat] endpoints", () => {
    const arc = greatCircleArc(SFO, HNL, 24);
    expect(arc).toHaveLength(25);
    expect(arc[0]).toEqual([-122.37482, 37.61981]);
    expect(arc[arc.length - 1]).toEqual([-157.92567, 21.31839]);

    for (const [lon, lat] of arc) {
      expect(Number.isFinite(lon)).toBe(true);
      expect(Number.isFinite(lat)).toBe(true);
      expect(lon).toBeGreaterThanOrEqual(-180);
      expect(lon).toBeLessThanOrEqual(180);
      expect(lat).toBeGreaterThanOrEqual(-90);
      expect(lat).toBeLessThanOrEqual(90);
    }

    // Northern-hemisphere great-circle midpoint bows northward relative to linear midpoint.
    const mid = arc[12]!;
    const linearMidLat = (SFO[0] + HNL[0]) / 2;
    expect(mid[1]).toBeGreaterThan(linearMidLat);
  });

  it("keeps non-antimeridian arcs as a single segment", () => {
    const segs = greatCircleSegments(SFO, HNL, 32);
    expect(segs).toHaveLength(1);
    expect(segs[0]).toHaveLength(33);
  });

  it("splits antimeridian-crossing routes (SFO -> NRT, HNL -> TYO, NRT -> SFO) into non-wrapping MultiLineString segments", () => {
    for (const [from, to] of [
      [SFO, NRT],
      [HNL, TYO],
      [NRT, SFO],
    ] as const) {
      const segs = greatCircleSegments(from, to, 40);
      expect(segs.length).toBe(2);

      for (const seg of segs) {
        expect(seg.length).toBeGreaterThanOrEqual(2);
        for (let i = 1; i < seg.length; i++) {
          expect(Math.abs(seg[i]![0] - seg[i - 1]![0])).toBeLessThanOrEqual(180);
        }
      }

      const firstEnd = segs[0]![segs[0]!.length - 1]!;
      const secondStart = segs[1]![0]!;
      expect(Math.abs(firstEnd[0])).toBe(180);
      expect(Math.abs(secondStart[0])).toBe(180);
      expect(firstEnd[0]).toBe(-secondStart[0]);
      expect(firstEnd[1]).toBeCloseTo(secondStart[1], 6);
    }
  });

  it("handles identical and antipodal points cleanly without NaN", () => {
    const same = greatCircleArc(SFO, SFO);
    expect(same).toEqual([
      [-122.37482, 37.61981],
      [-122.37482, 37.61981],
    ]);

    const antipodal = greatCircleArc([0, 0], [0, 180], 16);
    expect(antipodal).toHaveLength(17);
    for (const [lon, lat] of antipodal) {
      expect(Number.isFinite(lon)).toBe(true);
      expect(Number.isFinite(lat)).toBe(true);
    }
  });
});

describe("curvedGroundFallback", () => {
  it("returns a gentle curve preserving endpoints and handles short/identical legs", () => {
    const curve = curvedGroundFallback([21.3187, -157.9225], [21.2766, -157.8271]);
    expect(curve.length).toBeGreaterThan(2);
    expect(curve[0]).toEqual([-157.9225, 21.3187]);
    expect(curve[curve.length - 1]).toEqual([-157.8271, 21.2766]);

    const identical = curvedGroundFallback([21.3, -157.9], [21.3, -157.9]);
    expect(identical).toEqual([
      [-157.9, 21.3],
      [-157.9, 21.3],
    ]);
  });
});

describe("routeLegsPostSchema", () => {
  const validLeg = { from: [21.3187, -157.9225], to: [21.2766, -157.8271] };

  it("defaults mode to drive and accepts 1..25 valid legs", () => {
    const parsed = routeLegsPostSchema.parse({ legs: [validLeg] });
    expect(parsed.mode).toBe("drive");
    expect(parsed.legs).toHaveLength(1);

    const walkMax = routeLegsPostSchema.parse({ mode: "walk", legs: Array(25).fill(validLeg) });
    expect(walkMax.mode).toBe("walk");
    expect(walkMax.legs).toHaveLength(25);
  });

  it("rejects invalid modes, leg counts, out-of-range/non-finite coords, and extra fields", () => {
    expect(routeLegsPostSchema.safeParse({ legs: [] }).success).toBe(false);
    expect(routeLegsPostSchema.safeParse({ legs: Array(26).fill(validLeg) }).success).toBe(false);
    expect(routeLegsPostSchema.safeParse({ mode: "fly", legs: [validLeg] }).success).toBe(false);
    expect(routeLegsPostSchema.safeParse({ legs: [{ from: [90.1, 0], to: [0, 0] }] }).success).toBe(false);
    expect(routeLegsPostSchema.safeParse({ legs: [{ from: [-90.1, 0], to: [0, 0] }] }).success).toBe(false);
    expect(routeLegsPostSchema.safeParse({ legs: [{ from: [0, 180.1], to: [0, 0] }] }).success).toBe(false);
    expect(routeLegsPostSchema.safeParse({ legs: [{ from: [0, -180.1], to: [0, 0] }] }).success).toBe(false);
    expect(routeLegsPostSchema.safeParse({ legs: [{ from: [Number.NaN, 0], to: [0, 0] }] }).success).toBe(false);
    expect(routeLegsPostSchema.safeParse({ legs: [validLeg], extra: true }).success).toBe(false);
  });
});

describe("roundRouteCoord & isGroundLegRoutable", () => {
  it("rounds coordinates to 4 decimal places (~11 m)", () => {
    expect(roundRouteCoord(21.278251)).toBe(21.2783);
    expect(roundRouteCoord(-157.832959)).toBe(-157.833);
    expect(roundRouteCoord(0)).toBe(0);
  });

  it("checks ground leg routability within [MIN_ROUTED_KM, MAX_ROUTED_KM]", () => {
    expect(MIN_ROUTED_KM).toBe(0.03);
    expect(MAX_ROUTED_KM).toBe(250);
    // < 30 m same-spot
    expect(isGroundLegRoutable([21.2766, -157.8271], [21.27661, -157.82711])).toBe(false);
    // ~2.8 km Waikiki -> Diamond Head
    expect(isGroundLegRoutable([21.2766, -157.8271], [21.2619, -157.806])).toBe(true);
    // > 250 km HNL -> KOA
    expect(isGroundLegRoutable([21.31839, -157.92567], [19.7388, -156.0456])).toBe(false);
  });
});
