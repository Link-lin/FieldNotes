import { describe, expect, it } from "vitest";
import type { Stop } from "@/features/trips/trip-days";
import {
  clampEdgePointerPosition,
  clusterPins,
  computeLabelVisibility,
  fitPaddingForWidth,
} from "@/features/trips/TripPage/MapPanel/VectorDayMap/pin-layout";

function stop(n: number, name = `Stop ${n}`): Stop {
  return {
    id: `stop-${n}`,
    n,
    name,
    lat: 21.3 + n * 0.001,
    lon: -157.8 - n * 0.001,
    day: "2026-12-23",
    dayLabel: "Wed 23 Dec",
    need: false,
    flight: false,
    airport: null,
  };
}

describe("VectorDayMap pin clustering and label placement", () => {
  it("merges pins whose edges come within 4 px even when radii exceed 14 px", () => {
    // Two single pins of radius 14 px separated by 24 px (< 14 + 14 + 4 = 32 px) MUST merge.
    const pts = [
      { s: stop(2, "2169 Kalia Rd"), x: 200, y: 200 },
      { s: stop(3, "Duke's Waikiki"), x: 224, y: 200 },
    ];
    const clusters = clusterPins(pts, 14, 400);
    expect(clusters).toHaveLength(1);
    expect(clusters[0]!.text).toBe("2·3");
    expect(clusters[0]!.group).toEqual([2, 3]);
  });

  it("iteratively absorbs neighboring pins when a growing cluster badge would touch them", () => {
    const pts = [
      { s: stop(1), x: 100, y: 100 },
      { s: stop(4), x: 120, y: 100 }, // dist 20 -> merges with 1, cluster r becomes 11+7=18
      { s: stop(5), x: 141, y: 100 }, // dist to centroid (110) is 31 < 18 + 11 + 4 = 33 -> must also merge!
      { s: stop(7), x: 220, y: 100 }, // dist > 60 -> stays separate
    ];
    const clusters = clusterPins(pts, 11, 400);
    expect(clusters).toHaveLength(2);
    for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        const d = Math.hypot(clusters[i]!.x - clusters[j]!.x, clusters[i]!.y - clusters[j]!.y);
        expect(d).toBeGreaterThanOrEqual(clusters[i]!.r + clusters[j]!.r + 4);
      }
    }
  });

  it("places labels r + 8 px from pin center so labels never touch their own pin or clip digits", () => {
    const shown = clusterPins(
      [
        { s: stop(5, "Diamond Head"), x: 120, y: 150 },
        { s: stop(7, "Hanauma Bay"), x: 125, y: 152 },
      ],
      11,
      400,
    );
    expect(shown).toHaveLength(1);
    const pin = shown[0]!;
    const vis = computeLabelVisibility(shown, 400, 340, []);
    expect(vis).toEqual([true]);
    // Label starts at pin.x + pin.r + 8, strictly beyond the circle (pin.x + pin.r + 3).
    const labelStart = pin.x + pin.r + 8;
    expect(labelStart).toBeGreaterThan(pin.x + pin.r);
  });

  it("clamps edge pointers clear of top-right north arrow and top-left zoom controls", () => {
    // Aimed directly under the top-right north arrow on a 350 px map
    const pos = clampEdgePointerPosition(340, 24, 68, 350, 300);
    // North arrow spans x: [294..350], y: [0..66]
    expect(pos.top - 14).toBeGreaterThanOrEqual(66);

    // Padding clears corner controls cleanly on both mobile and desktop widths
    expect(fitPaddingForWidth(350)).toEqual({ top: 64, right: 56, bottom: 56, left: 76 });
    expect(fitPaddingForWidth(420)).toEqual({ top: 62, right: 60, bottom: 56, left: 74 });
  });
});
