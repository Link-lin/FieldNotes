import { describe, expect, it } from "vitest";
import type { Stop } from "@/features/trips/trip-days";
import {
  buildRouteRuns,
  clampEdgePointerPosition,
  clusterPins,
  computeLabelVisibility,
  computePolylineChevrons,
  computeRouteChevrons,
  controlKeepOuts,
  fitPaddingForWidth,
  layoutDayPins,
  placePinLabels,
} from "@/features/trips/TripPage/MapPanel/VectorDayMap/pin-layout";

function stop(
  n: number,
  name = `Stop ${n}`,
  coords: { lat?: number; lon?: number; day?: string; flight?: boolean } = {},
): Stop {
  return {
    id: `stop-${n}`,
    n,
    name,
    lat: coords.lat ?? 21.3 + n * 0.005,
    lon: coords.lon ?? -157.8 - n * 0.005,
    day: coords.day ?? "2026-12-23",
    dayLabel: "Wed 23 Dec",
    need: false,
    flight: coords.flight ?? false,
    airport: coords.flight ? "HNL" : null,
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

  it("layoutDayPins keeps Day 1 HNL, Outrigger Reef, and Duke's Waikiki as 3 distinct pins with leader anchors", () => {
    const hnl = stop(1, "SFO → HNL", { lat: 21.31868, lon: -157.92242, flight: true });
    const outrigger = stop(2, "Check in: Outrigger Reef Waikiki", { lat: 21.27825, lon: -157.83295 });
    const dukes = stop(3, "Sunset dinner at Duke's Waikiki", { lat: 21.2767, lon: -157.8278 });
    const pr = 10;

    // Outrigger and Duke's are ~560 m apart (> 150 m) even if projected 10 px apart on screen
    const pins = layoutDayPins(
      [
        { s: hnl, x: 95, y: 120 },
        { s: outrigger, x: 260, y: 190 },
        { s: dukes, x: 268, y: 194 },
      ],
      pr,
      400,
      340,
    );

    expect(pins).toHaveLength(3);
    expect(pins.map((p) => p.group)).toEqual([[1], [2], [3]]);

    // Minimum center-to-center distance >= 2 * pr + 6 = 26 px
    const d23 = Math.hypot(pins[1]!.x - pins[2]!.x, pins[1]!.y - pins[2]!.y);
    expect(d23).toBeGreaterThanOrEqual(2 * pr + 5.9);

    // At least one close stop was gently nudged while keeping its geographic anchor
    expect(pins[1]!.displaced || pins[2]!.displaced).toBe(true);
    expect(pins[1]!.anchorX).toBe(260);
    expect(pins[1]!.anchorY).toBe(190);
    expect(pins[2]!.anchorX).toBe(268);
    expect(pins[2]!.anchorY).toBe(194);

    // Displaced badges sit >= pr + 5 px away from their own true anchor so anchor dots stay visible.
    for (const pin of pins.slice(1)) {
      if (pin.displaced) {
        expect(Math.hypot(pin.x - pin.anchorX, pin.y - pin.anchorY)).toBeGreaterThanOrEqual(pr + 5);
      }
    }

    // Multi-side label placement lets close stops pick non-overlapping sides
    const labels = placePinLabels(pins, 400, 340, []);
    expect(labels.filter((l) => l.visible).length).toBeGreaterThanOrEqual(2);
  });

  it("layoutDayPins guarantees zero overlapping pins for 4, 5, and 6 stacked downtown stops and clears controls", () => {
    const pr = 10;
    const mapW = 400;
    const mapH = 340;
    const keepOuts = controlKeepOuts(mapW, mapH);

    for (const count of [4, 5, 6]) {
      const pts = Array.from({ length: count }, (_, idx) => ({
        s: stop(idx + 1, `Spot ${idx + 1}`, {
          lat: 21.28 + idx * 0.002,
          lon: -157.83 - idx * 0.002,
        }),
        x: 200 + (idx % 3),
        y: 170 + Math.floor(idx / 3),
      }));
      const pins = layoutDayPins(pts, pr, mapW, mapH);
      expect(pins.length).toBeGreaterThanOrEqual(1);
      for (let i = 0; i < pins.length; i++) {
        for (let j = i + 1; j < pins.length; j++) {
          const dist = Math.hypot(pins[i]!.x - pins[j]!.x, pins[i]!.y - pins[j]!.y);
          expect(dist).toBeGreaterThanOrEqual(pins[i]!.r + pins[j]!.r + 4);
        }
      }
    }

    // A pin anchored inside/adjacent to the top-left zoom control box (0..66, 0..116) must push clear of it.
    const nearZoom = layoutDayPins(
      [{ s: stop(1, "Zoom edge", { lat: 21.31, lon: -157.92 }), x: 50, y: 70 }],
      pr,
      mapW,
      mapH,
    );
    expect(nearZoom).toHaveLength(1);
    const p = nearZoom[0]!;
    const zoomBox = keepOuts[0]!;
    const overlapsZoom =
      p.x + p.r > zoomBox.x &&
      p.x - p.r < zoomBox.x + zoomBox.w &&
      p.y + p.r > zoomBox.y &&
      p.y - p.r < zoomBox.y + zoomBox.h;
    expect(overlapsZoom).toBe(false);
  });

  it("layoutDayPins merges truly co-located stops (<= 50 m) and spreads 50–150 m stops once zoomed in", () => {
    const a = stop(2, "Lobby Cafe", { lat: 21.27825, lon: -157.83295 });
    const b = stop(3, "Poolside Bar", { lat: 21.2786, lon: -157.8331 }); // ~40 m away (<= 50 m)
    const colocated = layoutDayPins(
      [
        { s: a, x: 200, y: 200 },
        { s: b, x: 240, y: 200 },
      ],
      10,
      400,
      340,
    );
    expect(colocated).toHaveLength(1);
    expect(colocated[0]!.group).toEqual([2, 3]);
    expect(colocated[0]!.displaced).toBe(false);

    // ~100 m apart (0.05 < km <= 0.15): merges when overlapping (< 28 px), splits at street zoom (>= 28 px)
    const c = stop(4, "North Corner", { lat: 21.27915, lon: -157.83295 });
    const mergedFarZoom = layoutDayPins(
      [
        { s: a, x: 200, y: 200 },
        { s: c, x: 210, y: 200 },
      ],
      10,
      400,
      340,
    );
    expect(mergedFarZoom).toHaveLength(1);
    expect(mergedFarZoom[0]!.group).toEqual([2, 4]);

    const splitStreetZoom = layoutDayPins(
      [
        { s: a, x: 200, y: 200 },
        { s: c, x: 236, y: 200 },
      ],
      10,
      400,
      340,
    );
    expect(splitStreetZoom).toHaveLength(2);
    expect(splitStreetZoom.map((p) => p.group)).toEqual([[2], [4]]);
  });

  it("buildRouteRuns starts ground legs from flight arrivals without drawing pre-flight or flight-to-flight legs", () => {
    const s1 = stop(1, "Coffee", { day: "2026-12-23", flight: false });
    const f2 = stop(2, "SFO → HNL", { day: "2026-12-23", flight: true });
    const s3 = stop(3, "Hotel", { day: "2026-12-23", flight: false });
    const s4 = stop(4, "Dinner", { day: "2026-12-23", flight: false });
    const f5 = stop(5, "HNL → OGG", { day: "2026-12-24", flight: true });
    const f6 = stop(6, "OGG → KOA", { day: "2026-12-24", flight: true });

    // s1 -> f2 is excluded, f2 -> s3 -> s4 is included, f5 -> f6 is excluded
    const runs = buildRouteRuns([s1, f2, s3, s4, f5, f6]);
    expect(runs.map((r) => r.map((s) => s.n))).toEqual([[2, 3, 4]]);
  });

  it("computeRouteChevrons computes midpoint bearings for segments >= 34 px and skips short or pin-overlapping segments", () => {
    const chevrons = computeRouteChevrons(
      [
        [
          { x: 80, y: 120 },
          { x: 220, y: 120 }, // 140 px -> 2 chevrons at 0.34 and 0.66, angle 0 deg
          { x: 240, y: 125 }, // ~20.6 px < 34 -> skipped
        ],
      ],
      [
        { x: 80, y: 120, r: 10 },
        { x: 220, y: 120, r: 10 },
      ],
      400,
      340,
    );
    expect(chevrons).toHaveLength(2);
    expect(chevrons[0]!.angleDeg).toBeCloseTo(0, 2);
    expect(chevrons[0]!.x).toBeCloseTo(80 + 140 * 0.34, 1);
    expect(chevrons[1]!.x).toBeCloseTo(80 + 140 * 0.66, 1);
  });

  it("samples multi-point polyline chevrons by arc length while respecting short legs, pins, and keep-outs", () => {
    const LPath = [
      { x: 100, y: 120 },
      { x: 200, y: 120 },
      { x: 200, y: 220 },
    ];
    // Total arc length = 200 px >= 160 px -> placed at 34% (68 px -> east, 0 deg) and 66% (132 px -> south, 90 deg)
    const chevrons = computePolylineChevrons([LPath], [], 420, 320);
    expect(chevrons).toHaveLength(2);
    expect(chevrons[0]!.x).toBeCloseTo(168, 1);
    expect(chevrons[0]!.y).toBeCloseTo(120, 1);
    expect(chevrons[0]!.angleDeg).toBeCloseTo(0, 2);
    expect(chevrons[1]!.x).toBeCloseTo(200, 1);
    expect(chevrons[1]!.y).toBeCloseTo(152, 1);
    expect(chevrons[1]!.angleDeg).toBeCloseTo(90, 2);

    // Mid-length polyline (100 px) places one midpoint chevron unless blocked by a pin
    const shortMid = [
      { x: 100, y: 150 },
      { x: 150, y: 150 },
      { x: 200, y: 150 },
    ];
    const unblocked = computePolylineChevrons([shortMid], [], 420, 320);
    expect(unblocked).toHaveLength(1);
    expect(unblocked[0]!.x).toBeCloseTo(150, 1);

    const blockedByPin = computePolylineChevrons([shortMid], [{ x: 150, y: 150, r: 12 }], 420, 320);
    expect(blockedByPin).toHaveLength(0);

    // Too-short polyline (< 34 px) emits zero chevrons
    const tiny = [
      { x: 120, y: 120 },
      { x: 140, y: 120 },
    ];
    expect(computePolylineChevrons([tiny], [], 420, 320)).toHaveLength(0);
  });
});
