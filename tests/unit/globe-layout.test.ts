import { describe, expect, it } from "vitest";
import {
  boxesOverlap,
  DEFAULT_HOME,
  groupStatus,
  initialGlobeRotation,
  markerAppearance,
  placeMarkerLabel,
  rotationForPoint,
  type Box,
  type Bounds,
  type MarkerStyleTokens,
} from "@/features/dashboard/Dashboard/Globe/globe-layout";

const PAPER_TOKENS: MarkerStyleTokens = {
  markerStyle: "pin",
  markerUpcoming: "#de4f2a",
  markerOngoing: "#de4f2a",
  markerPast: "#516b55",
  markerPastFill: "#faf5e8",
  markerOutline: "transparent",
  surface: "#faf5e8",
  surfaceRaised: "#fffdf6",
};

const INSTRUMENT_TOKENS: MarkerStyleTokens = {
  markerStyle: "pin",
  markerUpcoming: "#ff5a1f",
  markerOngoing: "#ff5a1f",
  markerPast: "#161614",
  markerPastFill: "#ffffff",
  markerOutline: "#161614",
  surface: "#ecece8",
  surfaceRaised: "#ffffff",
};

const ARCHIPELAGO_TOKENS: MarkerStyleTokens = {
  markerStyle: "flag",
  markerUpcoming: "#f5c242",
  markerOngoing: "#ff7a5c",
  markerPast: "#1f2340",
  markerPastFill: "#fffdf8",
  markerOutline: "#1f2340",
  surface: "#8ed0d6",
  surfaceRaised: "#fffdf8",
};

describe("initialGlobeRotation", () => {
  const trips = [
    { id: "kauai", atlasLocation: { latitude: 22.05, longitude: -159.5, source: "catalog" as const } },
    { id: "kyoto", atlasLocation: { latitude: 35.01, longitude: 135.77, source: "owner" as const } },
    { id: "osaka", atlasLocation: null },
  ];

  it("centres on the status card trip when it has a globe point", () => {
    expect(initialGlobeRotation(trips, "kauai")).toEqual([159.5, -22.05]);
    expect(initialGlobeRotation(trips, "kyoto")).toEqual([-135.77, -35.01]);
  });

  it("falls back to DEFAULT_HOME when the status trip is missing or unlocated", () => {
    expect(initialGlobeRotation(trips, "osaka")).toEqual([...DEFAULT_HOME]);
    expect(initialGlobeRotation(trips, null)).toEqual([...DEFAULT_HOME]);
    expect(initialGlobeRotation(trips, undefined)).toEqual([...DEFAULT_HOME]);
    expect(initialGlobeRotation(trips, "unknown")).toEqual([...DEFAULT_HOME]);
  });

  it("clamps extreme latitudes to [-45, 50]", () => {
    expect(rotationForPoint(70, 25)).toEqual([-25, -50]);
    expect(rotationForPoint(-65, -40)).toEqual([40, 45]);
  });
});

describe("groupStatus", () => {
  it("prioritizes ongoing over upcoming over past", () => {
    expect(groupStatus([{ status: "past" }, { status: "ongoing" }, { status: "upcoming" }])).toBe("ongoing");
    expect(groupStatus([{ status: "past" }, { status: "upcoming" }])).toBe("upcoming");
    expect(groupStatus([{ status: "past" }])).toBe("past");
  });
});

describe("markerAppearance", () => {
  it("preserves status shapes (circle upcoming, diamond ongoing, ring past) in every theme", () => {
    for (const tokens of [PAPER_TOKENS, INSTRUMENT_TOKENS, ARCHIPELAGO_TOKENS]) {
      expect(markerAppearance("upcoming", tokens).shape).toBe("circle");
      expect(markerAppearance("ongoing", tokens).shape).toBe("diamond");
      expect(markerAppearance("past", tokens).shape).toBe("ring");
    }
  });

  it("resolves Paper pins with surface halos and no ink outline", () => {
    expect(markerAppearance("upcoming", PAPER_TOKENS)).toEqual({
      shape: "circle",
      style: "pin",
      fill: "#de4f2a",
      stroke: "#faf5e8",
      flagFill: null,
    });
    expect(markerAppearance("past", PAPER_TOKENS)).toEqual({
      shape: "ring",
      style: "pin",
      fill: "#faf5e8",
      stroke: "#516b55",
      flagFill: null,
    });
  });

  it("resolves Instrument orange pins outlined in ink", () => {
    expect(markerAppearance("ongoing", INSTRUMENT_TOKENS)).toEqual({
      shape: "diamond",
      style: "pin",
      fill: "#ff5a1f",
      stroke: "#161614",
      flagFill: null,
    });
    expect(markerAppearance("past", INSTRUMENT_TOKENS)).toEqual({
      shape: "ring",
      style: "pin",
      fill: "#ffffff",
      stroke: "#161614",
      flagFill: null,
    });
  });

  it("resolves Archipelago flags (coral ongoing, yellow upcoming) on ink-outlined bases and rings for past", () => {
    expect(markerAppearance("ongoing", ARCHIPELAGO_TOKENS)).toEqual({
      shape: "diamond",
      style: "flag",
      fill: "#fffdf8",
      stroke: "#1f2340",
      flagFill: "#ff7a5c",
    });
    expect(markerAppearance("upcoming", ARCHIPELAGO_TOKENS)).toEqual({
      shape: "circle",
      style: "flag",
      fill: "#fffdf8",
      stroke: "#1f2340",
      flagFill: "#f5c242",
    });
    expect(markerAppearance("past", ARCHIPELAGO_TOKENS)).toEqual({
      shape: "ring",
      style: "pin",
      fill: "#fffdf8",
      stroke: "#1f2340",
      flagFill: null,
    });
  });
});

describe("placeMarkerLabel", () => {
  const bounds: Bounds = { minX: 40, maxX: 360, minY: 40, maxY: 360 };

  function assertInsideBounds(box: Box, b: Bounds) {
    expect(box[0]).toBeGreaterThanOrEqual(b.minX);
    expect(box[0] + box[2]).toBeLessThanOrEqual(b.maxX);
    expect(box[1]).toBeGreaterThanOrEqual(b.minY);
    expect(box[1] + box[3]).toBeLessThanOrEqual(b.maxY);
  }

  it("clamps edge markers strictly inside the globe edge and clear of the marker itself", () => {
    const edgePins: Array<[number, number]> = [
      [352, 200], // right edge
      [48, 200], // left edge
      [200, 48], // top edge
      [200, 352], // bottom edge
      [345, 55], // top-right corner
    ];
    for (const [x, y] of edgePins) {
      const markerBox: Box = [x - 10, y - 10, 20, 20];
      const placed = placeMarkerLabel(x, y, 120, 22, bounds, [markerBox], []);
      expect(placed).not.toBeNull();
      assertInsideBounds(placed!, bounds);
      expect(boxesOverlap(placed!, markerBox)).toBe(false);
    }
  });

  it("clears Archipelago flag poles without overlapping the marker or flag box", () => {
    const x = 335;
    const y = 70;
    const flagMarkerBox: Box = [x - 10, y - 30, 34, 40];
    const placed = placeMarkerLabel(x, y, 110, 22, bounds, [flagMarkerBox], [], { flag: true });
    expect(placed).not.toBeNull();
    assertInsideBounds(placed!, bounds);
    expect(boxesOverlap(placed!, flagMarkerBox)).toBe(false);
  });

  it("avoids already-placed labels and falls back on force without ever covering a marker", () => {
    const x = 200;
    const y = 200;
    const markerBox: Box = [x - 10, y - 10, 20, 20];
    const first = placeMarkerLabel(x, y, 90, 22, bounds, [markerBox], []);
    expect(first).not.toBeNull();

    // Blocking every slot with existing labels yields null when not forced.
    const coverAll: Box[] = [[bounds.minX, bounds.minY, bounds.maxX - bounds.minX, bounds.maxY - bounds.minY]];
    expect(placeMarkerLabel(x, y, 90, 22, bounds, [markerBox], coverAll)).toBeNull();

    // When forced (selected marker), it places a label that still does not cover any marker.
    const forced = placeMarkerLabel(x, y, 90, 22, bounds, [markerBox], coverAll, { force: true });
    expect(forced).not.toBeNull();
    assertInsideBounds(forced!, bounds);
    expect(boxesOverlap(forced!, markerBox)).toBe(false);
  });
});
