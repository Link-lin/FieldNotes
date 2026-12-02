import { describe, expect, it } from "vitest";
import {
  boxesOverlap,
  boxInsideCircle,
  DEFAULT_HOME,
  groupStatus,
  initialGlobeRotation,
  markerAppearance,
  placeMarkerLabel,
  rotationForPoint,
  statusPriority,
  type Box,
  type Bounds,
  type Circle,
  type MarkerStyleTokens,
} from "@/features/dashboard/Dashboard/Globe/globe-layout";

const PAPER_TOKENS: MarkerStyleTokens = {
  markerStyle: "pin",
  markerUpcoming: "#de4f2a",
  markerOngoing: "#3a3026",
  markerPast: "#766a55",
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
  markerUpcoming: "#ffd166",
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
    expect(markerAppearance("ongoing", PAPER_TOKENS)).toEqual({
      shape: "diamond",
      style: "pin",
      fill: "#3a3026",
      stroke: "#faf5e8",
      flagFill: null,
    });
    expect(markerAppearance("past", PAPER_TOKENS)).toEqual({
      shape: "ring",
      style: "pin",
      fill: "#faf5e8",
      stroke: "#766a55",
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
      flagFill: "#ffd166",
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
  const circle: Circle = { cx: 200, cy: 200, r: 160 };

  function assertInsideBounds(box: Box, b: Bounds) {
    expect(box[0]).toBeGreaterThanOrEqual(b.minX);
    expect(box[0] + box[2]).toBeLessThanOrEqual(b.maxX);
    expect(box[1]).toBeGreaterThanOrEqual(b.minY);
    expect(box[1] + box[3]).toBeLessThanOrEqual(b.maxY);
  }

  it("clamps edge and diagonal rim markers strictly inside the globe circle and clear of the marker", () => {
    // All test pins lie inside the globe circle (r = 160 around (200, 200)), including 45-degree diagonal rims.
    const edgePins: Array<[number, number]> = [
      [352, 200], // right rim
      [48, 200], // left rim
      [200, 48], // top rim
      [200, 352], // bottom rim
      [304, 96], // NE diagonal rim (~147 px from center)
      [96, 96], // NW diagonal rim
      [304, 304], // SE diagonal rim
      [96, 304], // SW diagonal rim
    ];
    for (const [x, y] of edgePins) {
      const markerBox: Box = [x - 10, y - 10, 20, 20];
      const placed = placeMarkerLabel(x, y, 110, 22, bounds, [markerBox], [], { circle });
      expect(placed).not.toBeNull();
      assertInsideBounds(placed!, bounds);
      expect(boxInsideCircle(placed!, circle)).toBe(true);
      expect(boxesOverlap(placed!, markerBox)).toBe(false);
    }
  });

  it("keeps labels clear of floating avoidBoxes such as the desktop StatusCard", () => {
    const statusCard: Box = [40, 40, 140, 120];
    const x = 145;
    const y = 170;
    const markerBox: Box = [x - 10, y - 10, 20, 20];
    const placed = placeMarkerLabel(x, y, 110, 22, bounds, [markerBox], [], {
      circle,
      avoidBoxes: [statusCard],
    });
    expect(placed).not.toBeNull();
    expect(boxInsideCircle(placed!, circle)).toBe(true);
    expect(boxesOverlap(placed!, statusCard)).toBe(false);
    expect(boxesOverlap(placed!, markerBox)).toBe(false);
  });

  it("clears Archipelago flag poles without overlapping the marker or flag box", () => {
    const x = 290;
    const y = 110;
    const flagMarkerBox: Box = [x - 13, y - 40, 44, 52];
    const placed = placeMarkerLabel(x, y, 100, 22, bounds, [flagMarkerBox], [], { flag: true, circle });
    expect(placed).not.toBeNull();
    assertInsideBounds(placed!, bounds);
    expect(boxInsideCircle(placed!, circle)).toBe(true);
    expect(boxesOverlap(placed!, flagMarkerBox)).toBe(false);
  });

  it("ranks status priority ongoing > upcoming > past for label placement", () => {
    expect(statusPriority("ongoing")).toBeLessThan(statusPriority("upcoming"));
    expect(statusPriority("upcoming")).toBeLessThan(statusPriority("past"));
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

  it("pairs nearby vertical markers (Seoul/Kyoto) with their own label rather than sitting beside the neighbour", () => {
    // Reproduces Seoul above Kyoto near the StatusCard keep-out box.
    const statusCard: Box = [40, 40, 130, 95];
    const seoul: [number, number] = [176, 148];
    const kyoto: [number, number] = [194, 198];
    const seoulBox: Box = [seoul[0] - 13, seoul[1] - 40, 44, 52];
    const kyotoBox: Box = [kyoto[0] - 11, kyoto[1] - 11, 22, 22];
    const markerBoxes = [seoulBox, kyotoBox];

    const seoulLabel = placeMarkerLabel(seoul[0], seoul[1], 102, 22, bounds, markerBoxes, [], {
      flag: true,
      circle,
      avoidBoxes: [statusCard],
      otherPins: [kyoto],
    });
    expect(seoulLabel).not.toBeNull();
    assertInsideBounds(seoulLabel!, bounds);
    expect(boxesOverlap(seoulLabel!, seoulBox)).toBe(false);
    expect(boxesOverlap(seoulLabel!, kyotoBox)).toBe(false);
    expect(boxesOverlap(seoulLabel!, statusCard)).toBe(false);
    // Seoul's label center must sit closer to Seoul's anchor Y than to Kyoto's anchor Y.
    const seoulCenterY = seoulLabel![1] + seoulLabel![3] / 2;
    expect(Math.abs(seoulCenterY - seoul[1])).toBeLessThan(Math.abs(seoulCenterY - kyoto[1]));

    const kyotoLabel = placeMarkerLabel(kyoto[0], kyoto[1], 124, 22, bounds, markerBoxes, [seoulLabel!], {
      circle,
      avoidBoxes: [statusCard],
      otherPins: [seoul],
    });
    expect(kyotoLabel).not.toBeNull();
    assertInsideBounds(kyotoLabel!, bounds);
    expect(boxesOverlap(kyotoLabel!, seoulLabel!)).toBe(false);
    expect(boxesOverlap(kyotoLabel!, seoulBox)).toBe(false);
    expect(boxesOverlap(kyotoLabel!, kyotoBox)).toBe(false);
    const kyotoCenterY = kyotoLabel![1] + kyotoLabel![3] / 2;
    expect(Math.abs(kyotoCenterY - kyoto[1])).toBeLessThan(Math.abs(kyotoCenterY - seoul[1]));
    // Seoul's label sits above Kyoto's label (no vertical inversion).
    expect(seoulCenterY).toBeLessThan(kyotoCenterY);
  });
});
