import type { TripSummaryDTO } from "@/shared/dto";
import type { TripStatus } from "@/shared/time";

export const DEFAULT_HOME: readonly [number, number] = [-96, -26];

export type Box = [x: number, y: number, w: number, h: number];

export type Bounds = {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
};

export type Circle = {
  cx: number;
  cy: number;
  r: number;
};

export type MarkerShape = "circle" | "diamond" | "ring";

export type MarkerStyleTokens = {
  markerStyle: string;
  markerUpcoming: string;
  markerOngoing: string;
  markerPast: string;
  markerPastFill: string;
  markerOutline: string;
  surface: string;
  surfaceRaised: string;
};

export type MarkerAppearance = {
  shape: MarkerShape;
  style: "pin" | "flag";
  fill: string;
  stroke: string;
  flagFill: string | null;
};

export function boxesOverlap(a: Box, b: Box): boolean {
  return a[0] < b[0] + b[2] && a[0] + a[2] > b[0] && a[1] < b[1] + b[3] && a[1] + a[3] > b[1];
}

/** True when all four corners of `box` lie inside (or on) `circle`. */
export function boxInsideCircle(box: Box, c: Circle): boolean {
  const [x, y, w, h] = box;
  const r2 = c.r * c.r;
  const dx1 = x - c.cx;
  const dx2 = x + w - c.cx;
  const dy1 = y - c.cy;
  const dy2 = y + h - c.cy;
  return (
    dx1 * dx1 + dy1 * dy1 <= r2 &&
    dx2 * dx2 + dy1 * dy1 <= r2 &&
    dx1 * dx1 + dy2 * dy2 <= r2 &&
    dx2 * dx2 + dy2 * dy2 <= r2
  );
}

/** Priority order for label placement: ongoing (0) > upcoming (1) > past (2). */
export function statusPriority(status: TripStatus): number {
  if (status === "ongoing") return 0;
  if (status === "upcoming") return 1;
  return 2;
}

export function rotationForPoint(lat: number, lon: number): [number, number] {
  return [-lon, -Math.max(-45, Math.min(50, lat))];
}

/**
 * ATLAS-1 / atlas-v1: open centred on the status card's trip (ongoing, else next departure) when
 * it has a globe point so the card and its marker appear together; otherwise fall back to DEFAULT_HOME.
 */
export function initialGlobeRotation(
  trips: ReadonlyArray<Pick<TripSummaryDTO, "id" | "atlasLocation">>,
  statusTripId: string | null | undefined,
): [number, number] {
  if (statusTripId) {
    const match = trips.find((t) => t.id === statusTripId && t.atlasLocation);
    if (match?.atlasLocation) {
      return rotationForPoint(match.atlasLocation.latitude, match.atlasLocation.longitude);
    }
  }
  return [DEFAULT_HOME[0], DEFAULT_HOME[1]];
}

/** Highest-priority status represented by a group of co-located trips: ongoing > upcoming > past. */
export function groupStatus(trips: ReadonlyArray<Pick<TripSummaryDTO, "status">>): TripStatus {
  if (trips.some((t) => t.status === "ongoing")) return "ongoing";
  if (trips.some((t) => t.status === "upcoming")) return "upcoming";
  return "past";
}

/**
 * Resolve marker shape, fill, outline, and optional flag colour strictly from role tokens.
 * Status always keeps its shape across every theme (circle upcoming, diamond ongoing, ring past).
 */
export function markerAppearance(status: TripStatus, tokens: MarkerStyleTokens): MarkerAppearance {
  const hasOutline = Boolean(tokens.markerOutline && tokens.markerOutline !== "transparent");
  const flag = tokens.markerStyle === "flag";
  if (status === "past") {
    return {
      shape: "ring",
      style: "pin",
      fill: tokens.markerPastFill || tokens.surface,
      stroke: tokens.markerPast,
      flagFill: null,
    };
  }
  const shape: MarkerShape = status === "ongoing" ? "diamond" : "circle";
  const accentFill = status === "ongoing" ? tokens.markerOngoing : tokens.markerUpcoming;
  if (flag) {
    return {
      shape,
      style: "flag",
      fill: tokens.surfaceRaised,
      stroke: hasOutline ? tokens.markerOutline : tokens.markerPast,
      flagFill: accentFill,
    };
  }
  return {
    shape,
    style: "pin",
    fill: accentFill,
    stroke: hasOutline ? tokens.markerOutline : tokens.surface,
    flagFill: null,
  };
}

/** Euclidean distance from point `(px, py)` to the nearest point on `box`. */
function pointToBoxDist(px: number, py: number, box: Box): number {
  const dx = px < box[0] ? box[0] - px : px > box[0] + box[2] ? px - (box[0] + box[2]) : 0;
  const dy = py < box[1] ? box[1] - py : py > box[1] + box[3] ? py - (box[1] + box[3]) : 0;
  return Math.hypot(dx, dy);
}

/**
 * Clamp a marker's label pill strictly inside the visible globe bounds (and sphere circle when
 * supplied) while avoiding every marker footprint, floating status card, and already-placed label.
 * When `otherPins` is supplied, slots that sit closer to another visible marker than to this
 * marker's anchor are demoted so neighbouring pins (e.g. Seoul/Kyoto) keep unambiguous labels.
 */
export function placeMarkerLabel(
  pinX: number,
  pinY: number,
  labelW: number,
  labelH: number,
  bounds: Bounds,
  markerBoxes: ReadonlyArray<Box>,
  placedLabels: ReadonlyArray<Box>,
  options: {
    flag?: boolean;
    force?: boolean;
    circle?: Circle;
    avoidBoxes?: ReadonlyArray<Box>;
    otherPins?: ReadonlyArray<readonly [number, number]>;
  } = {},
): Box | null {
  const maxW = Math.max(0, bounds.maxX - bounds.minX);
  if (maxW <= 0) return null;
  const w = Math.min(labelW, maxW);
  const h = labelH;
  const circle = options.circle;
  const blocked = options.avoidBoxes?.length ? [...markerBoxes, ...options.avoidBoxes] : markerBoxes;

  const minY = circle ? Math.max(bounds.minY, circle.cy - circle.r) : bounds.minY;
  const maxY = circle ? Math.min(bounds.maxY - h, circle.cy + circle.r - h) : bounds.maxY - h;
  if (maxY < minY) return null;

  const clampCandidate = (rawX: number, rawY: number): Box | null => {
    const y = Math.max(minY, Math.min(maxY, rawY));
    let loX = bounds.minX;
    let hiX = bounds.maxX - w;
    if (circle) {
      const farDy = Math.max(Math.abs(y - circle.cy), Math.abs(y + h - circle.cy));
      if (farDy > circle.r) return null;
      const halfChord = Math.sqrt(Math.max(0, circle.r * circle.r - farDy * farDy));
      loX = Math.max(loX, circle.cx - halfChord);
      hiX = Math.min(hiX, circle.cx + halfChord - w);
      if (hiX < loX) return null;
    }
    const x = Math.max(loX, Math.min(hiX, rawX));
    const cand: Box = [x, y, w, h];
    if (circle && !boxInsideCircle(cand, circle)) return null;
    return cand;
  };

  const rightX = options.flag ? pinX + 30 : pinX + 14;
  const leftX = pinX - 14 - w;
  const aboveY = options.flag ? pinY - 52 : pinY - 30;
  const flagSideY = pinY - 32;
  const belowY = pinY + 14;
  const midY = pinY - h / 2;

  const rawCandidates: Array<[number, number]> = [
    [rightX, midY],
    [leftX, midY],
    [rightX, aboveY],
    [leftX, aboveY],
    ...(options.flag
      ? ([
          [rightX, flagSideY],
          [leftX, flagSideY],
        ] as Array<[number, number]>)
      : []),
    [rightX, belowY],
    [leftX, belowY],
    [pinX - w / 2, belowY],
    [pinX - w / 2, aboveY],
    [rightX + 4, midY],
    [leftX - 4, midY],
  ];
  // For markers near a diagonal rim, also try slots nudged inward toward the sphere centre.
  if (circle) {
    const inX = pinX > circle.cx ? leftX - 10 : rightX + 10;
    const inY = pinY > circle.cy ? aboveY - 12 : belowY + 12;
    rawCandidates.push([inX, midY], [inX, inY], [pinX - w / 2, inY]);
  }

  const candidates: Box[] = [];
  for (const [rx, ry] of rawCandidates) {
    const cand = clampCandidate(rx, ry);
    if (cand) candidates.push(cand);
  }

  const anchorY = options.flag ? pinY - 14 : pinY;
  const otherPins = options.otherPins ?? [];
  /**
   * 0 = unambiguously closer to own marker than to every other marker (both edge & Y)
   * 1 = equidistant / sits in the gap between own marker and another marker
   * 2 = clearly closer to another marker than to own marker
   */
  const pairingTier = (box: Box): number => {
    if (!otherPins.length) return 0;
    const ownEdge = pointToBoxDist(pinX, anchorY, box);
    const ownDy = Math.abs(box[1] + box[3] / 2 - anchorY);
    let tier = 0;
    for (const [ox, oy] of otherPins) {
      const otherEdge = pointToBoxDist(ox, oy, box);
      const otherDy = Math.abs(box[1] + box[3] / 2 - oy);
      if (otherEdge + 2 < ownEdge && otherDy + 4 < ownDy) return 2;
      if (otherEdge <= ownEdge + 4 && otherDy <= ownDy + 4) tier = 1;
    }
    return tier;
  };

  // Prefer slots unambiguously paired with this marker first, then nearest to its anchor.
  candidates.sort((a, b) => {
    const aTier = pairingTier(a);
    const bTier = pairingTier(b);
    if (aTier !== bTier) return aTier - bTier;
    const aEdge = pointToBoxDist(pinX, anchorY, a);
    const bEdge = pointToBoxDist(pinX, anchorY, b);
    if (Math.abs(aEdge - bEdge) > 3) return aEdge - bEdge;
    const da = Math.hypot(a[0] + a[2] / 2 - pinX, a[1] + a[3] / 2 - anchorY);
    const db = Math.hypot(b[0] + b[2] / 2 - pinX, b[1] + b[3] / 2 - anchorY);
    return da - db;
  });

  // First pass: clear of markers, floating status card, and already-placed labels.
  for (const cand of candidates) {
    if (!blocked.some((m) => boxesOverlap(cand, m)) && !placedLabels.some((l) => boxesOverlap(cand, l))) {
      return cand;
    }
  }
  // Second pass (selected marker only): still never cover a marker or status card.
  if (options.force) {
    for (const cand of candidates) {
      if (!blocked.some((m) => boxesOverlap(cand, m))) {
        return cand;
      }
    }
  }
  return null;
}
