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

/**
 * Clamp a marker's label pill strictly inside the visible globe bounds while avoiding every marker
 * footprint (and already-placed labels unless `force` is set for the selected marker).
 */
export function placeMarkerLabel(
  pinX: number,
  pinY: number,
  labelW: number,
  labelH: number,
  bounds: Bounds,
  markerBoxes: ReadonlyArray<Box>,
  placedLabels: ReadonlyArray<Box>,
  options: { flag?: boolean; force?: boolean } = {},
): Box | null {
  const maxW = Math.max(0, bounds.maxX - bounds.minX);
  if (maxW <= 0) return null;
  const w = Math.min(labelW, maxW);
  const h = labelH;
  const clampX = (x: number) => Math.max(bounds.minX, Math.min(bounds.maxX - w, x));
  const clampY = (y: number) => Math.max(bounds.minY, Math.min(bounds.maxY - h, y));

  const rightX = options.flag ? pinX + 26 : pinX + 14;
  const leftX = pinX - 14 - w;
  const aboveY = options.flag ? pinY - 46 : pinY - 30;
  const belowY = pinY + 14;
  const midY = pinY - h / 2;

  const candidates: Box[] = [
    [clampX(rightX), clampY(aboveY), w, h],
    [clampX(leftX), clampY(aboveY), w, h],
    [clampX(rightX), clampY(belowY), w, h],
    [clampX(leftX), clampY(belowY), w, h],
    [clampX(pinX - w / 2), clampY(belowY + 4), w, h],
    [clampX(pinX - w / 2), clampY(aboveY - 6), w, h],
    [clampX(rightX + 4), clampY(midY), w, h],
    [clampX(leftX - 4), clampY(midY), w, h],
  ];

  // First pass: clear of both markers and already-placed labels.
  for (const cand of candidates) {
    if (!markerBoxes.some((m) => boxesOverlap(cand, m)) && !placedLabels.some((l) => boxesOverlap(cand, l))) {
      return cand;
    }
  }
  // Second pass (selected marker only): still never cover a marker even if it overlaps another label.
  if (options.force) {
    for (const cand of candidates) {
      if (!markerBoxes.some((m) => boxesOverlap(cand, m))) {
        return cand;
      }
    }
  }
  return null;
}
