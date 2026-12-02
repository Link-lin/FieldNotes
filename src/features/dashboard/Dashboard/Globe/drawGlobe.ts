import { geoDistance, geoGraticule10, geoPath, type GeoPermissibleObjects, type GeoProjection } from "d3-geo";
import { feature } from "topojson-client";
import type { Topology, GeometryCollection } from "topojson-specification";
import land110 from "world-atlas/land-110m.json";
import { BORDERS, COUNTRY_LABELS } from "./countries";
import {
  boxesOverlap,
  groupStatus,
  markerAppearance,
  placeMarkerLabel,
  statusPriority,
  type Bounds,
  type Box,
  type Circle,
} from "./globe-layout";
import type { TripSummaryDTO } from "@/shared/dto";

const topo = land110 as unknown as Topology;
const LAND = feature(topo, topo.objects.land as GeometryCollection) as GeoPermissibleObjects;
const GRATICULE = geoGraticule10();

/** Trips that share a point on the globe (rounded to 0.01 degree). */
export type Group = { key: string; lon: number; lat: number; trips: TripSummaryDTO[] };
export type Pin = { x: number; y: number; g: Group };
export type GlobeColors = Record<
  | "oceanA"
  | "oceanB"
  | "land"
  | "landStyle"
  | "landAccent"
  | "landLine"
  | "grid"
  | "markerStyle"
  | "markerUpcoming"
  | "markerOngoing"
  | "markerPast"
  | "markerPastFill"
  | "markerOutline"
  | "ink"
  | "ink3"
  | "surface"
  | "surfaceRaised"
  | "accent"
  | "fontBody"
  | "fontData",
  string
>;

type BaseLayerEntry = {
  canvas: HTMLCanvasElement;
  xDev: number;
  yDev: number;
};

/**
 * Per-globe rendering cache: keeps projected Path2D geometry across theme switches and pulse
 * frames, caches Instrument's ink dot pattern per colour/DPR, and keeps up to 3 offscreen base
 * bitmaps (one per theme at the current view) so warm theme switches and idle pulses never
 * re-rasterize land.
 */
export type GlobeCache = {
  geomKey: string;
  graticulePath: Path2D | null;
  landPath: Path2D | null;
  bordersPath: Path2D | null;
  dotColor: string;
  dotPattern: CanvasPattern | null;
  baseGeomKey: string;
  baseLayers: Map<string, BaseLayerEntry>;
};

export function createGlobeCache(): GlobeCache {
  return {
    geomKey: "",
    graticulePath: null,
    landPath: null,
    bordersPath: null,
    dotColor: "",
    dotPattern: null,
    baseGeomKey: "",
    baseLayers: new Map(),
  };
}

/** Drop all cached base bitmaps (for example after web fonts finish loading) while keeping Path2D geometry. */
export function invalidateGlobeBaseCache(cache: GlobeCache): void {
  cache.baseLayers.clear();
  cache.baseGeomKey = "";
}

function colorWithAlpha(color: string, alpha: number): string {
  const c = color.trim();
  const hex = /^#([0-9a-f]{6})$/i.exec(c);
  if (hex) {
    const n = parseInt(hex[1]!, 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(c);
  if (rgb) return `rgba(${rgb[1]},${rgb[2]},${rgb[3]},${alpha})`;
  return "transparent";
}

function getDotPattern(
  ctx: CanvasRenderingContext2D,
  ink: string,
  dpr: number,
  cache: GlobeCache,
): CanvasPattern | null {
  const key = `${ink}@${dpr}`;
  if (cache.dotPattern && cache.dotColor === key) return cache.dotPattern;
  if (typeof document === "undefined") return null;
  const tile = document.createElement("canvas");
  const size = Math.max(8, Math.round(9 * dpr));
  tile.width = size;
  tile.height = size;
  const tctx = tile.getContext("2d");
  if (!tctx) return null;
  tctx.fillStyle = ink;
  tctx.beginPath();
  tctx.arc(size / 2, size / 2, 1.9 * dpr, 0, Math.PI * 2);
  tctx.fill();
  const pat = ctx.createPattern(tile, "repeat");
  if (pat && typeof DOMMatrix !== "undefined" && dpr !== 1) {
    pat.setTransform(new DOMMatrix().scale(1 / dpr));
  }
  cache.dotColor = key;
  cache.dotPattern = pat;
  return pat;
}

function getProjectedPaths(projection: GeoProjection, geomKey: string, cache: GlobeCache) {
  if (cache.geomKey === geomKey && cache.graticulePath && cache.landPath && cache.bordersPath) {
    return { graticule: cache.graticulePath, land: cache.landPath, borders: cache.bordersPath };
  }
  const svgPath = geoPath(projection);
  const graticule = new Path2D(svgPath(GRATICULE) ?? "");
  const land = new Path2D(svgPath(LAND) ?? "");
  const borders = new Path2D(svgPath(BORDERS) ?? "");
  cache.geomKey = geomKey;
  cache.graticulePath = graticule;
  cache.landPath = land;
  cache.bordersPath = borders;
  return { graticule, land, borders };
}

function fitLabelText(ctx: CanvasRenderingContext2D, text: string, maxTextW: number): string {
  if (ctx.measureText(text).width <= maxTextW) return text;
  let lo = 1;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(`${text.slice(0, mid)}…`).width <= maxTextW) lo = mid;
    else hi = mid - 1;
  }
  return `${text.slice(0, Math.max(1, lo))}…`;
}

/**
 * View state. w/h: canvas size; sx/sy/sw/sh: the stage the globe is centred in (on desktop the
 * canvas also runs under the trip column); rot/zoom: the camera; pulse: animation clock.
 */
export type GlobeView = {
  rot: [number, number];
  zoom: number;
  w: number;
  h: number;
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  dpr: number;
  pulse: number;
  /** Floating status card keep-out rect in canvas CSS coordinates (desktop >= 1061 px only). */
  cardKeepOut?: Box | null;
};

export function groupsOf(trips: TripSummaryDTO[]): Group[] {
  const m = new Map<string, Group>();
  for (const t of trips) {
    if (!t.atlasLocation) continue;
    const key = `${t.atlasLocation.latitude.toFixed(2)},${t.atlasLocation.longitude.toFixed(2)}`;
    const g = m.get(key) ?? { key, lon: t.atlasLocation.longitude, lat: t.atlasLocation.latitude, trips: [] };
    g.trips.push(t);
    m.set(key, g);
  }
  return [...m.values()];
}

function drawBaseLayer(
  ctx: CanvasRenderingContext2D,
  projection: GeoProjection,
  s: GlobeView,
  R: number,
  cx: number,
  cy: number,
  center: [number, number],
  colors: GlobeColors,
  paths: { graticule: Path2D; land: Path2D; borders: Path2D },
  keepOut: Box[],
  cache: GlobeCache,
  offsetX = 0,
  offsetY = 0,
  clearW = s.w,
  clearH = s.h,
) {
  ctx.setTransform(s.dpr, 0, 0, s.dpr, 0, 0);
  ctx.clearRect(0, 0, clearW, clearH);
  if (offsetX || offsetY) ctx.translate(-offsetX, -offsetY);

  const isDots = colors.landStyle === "dots";
  const isIslands = colors.landStyle === "islands";

  if (isIslands) {
    // Archipelago: pure source-over layering (zero source-atop / destination-over readbacks on GPU).
    // Ocean + graticule first, then a sphere-clipped sand beach + ink outline around lush green
    // interiors so even small islands stay vibrant and crisp at full 2x DPR in < 16 ms.
    const drop = ctx.createRadialGradient(cx, cy + 12, R * 0.86, cx, cy + 12, R * 1.1);
    drop.addColorStop(0, colorWithAlpha(colors.ink, 0.24));
    drop.addColorStop(1, colorWithAlpha(colors.ink, 0));
    ctx.fillStyle = drop;
    ctx.beginPath();
    ctx.arc(cx, cy + 12, R * 1.1, 0, Math.PI * 2);
    ctx.fill();

    const ocean = ctx.createRadialGradient(cx - R * 0.28, cy - R * 0.34, R * 0.05, cx, cy, R);
    ocean.addColorStop(0, colors.oceanA);
    ocean.addColorStop(1, colors.oceanB);
    ctx.fillStyle = ocean;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = colors.grid;
    ctx.lineWidth = 1;
    ctx.stroke(paths.graticule);

    const green = colors.landAccent && colors.landAccent !== "transparent" ? colors.landAccent : colors.land;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.clip();

    // Outer ink outline (1.75 px beyond the sand edge), then golden sand beach, then green interior.
    ctx.lineJoin = "bevel";
    ctx.strokeStyle = colors.landLine;
    ctx.lineWidth = 9.5;
    ctx.stroke(paths.land);

    ctx.strokeStyle = colors.land;
    ctx.lineWidth = 6.5;
    ctx.stroke(paths.land);

    ctx.fillStyle = green;
    ctx.fill(paths.land);

    ctx.strokeStyle = colors.landLine;
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = 0.7;
    ctx.stroke(paths.borders);
    ctx.restore();

    // Bold ink outer rim on top of the sphere.
    ctx.strokeStyle = colors.landLine;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.stroke();

    drawCountryNames(ctx, projection, center, R, s, colors, keepOut);
    return;
  }

  // Halo + ocean sphere (Paper & Instrument).
  const halo = ctx.createRadialGradient(cx, cy, R * 0.97, cx, cy, R * 1.09);
  halo.addColorStop(0, colorWithAlpha(colors.surfaceRaised, 0.9));
  halo.addColorStop(1, colorWithAlpha(colors.surfaceRaised, 0));
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(cx, cy, R * 1.09, 0, Math.PI * 2);
  ctx.fill();

  const ocean = ctx.createRadialGradient(cx - R * 0.3, cy - R * 0.35, R * 0.05, cx, cy, R);
  ocean.addColorStop(0, colors.oceanA);
  ocean.addColorStop(1, colors.oceanB);
  ctx.fillStyle = ocean;
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.fill();

  // Graticule.
  ctx.strokeStyle = colors.grid;
  ctx.lineWidth = 1;
  ctx.stroke(paths.graticule);

  // Land art per theme role token (`solid`, `dots`).
  if (isDots) {
    const pat = getDotPattern(ctx, colors.ink, s.dpr, cache);
    ctx.save();
    ctx.fillStyle = pat ?? colors.land;
    ctx.fill(paths.land);
    ctx.strokeStyle = colors.landLine;
    ctx.lineWidth = 0.7;
    ctx.globalAlpha = 0.65;
    ctx.stroke(paths.borders);
    ctx.restore();
    // Crisp sphere rim on Instrument's white globe.
    ctx.strokeStyle = colors.landLine;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.stroke();
  } else {
    // Paper: exact pre-theme solid land, coastline stroke, and borders.
    ctx.fillStyle = colors.land;
    ctx.fill(paths.land);
    ctx.strokeStyle = colors.landLine;
    ctx.lineWidth = 1;
    ctx.stroke(paths.land);
    ctx.save();
    ctx.strokeStyle = colors.landLine;
    ctx.globalAlpha = 0.75;
    ctx.lineWidth = 0.6;
    ctx.stroke(paths.borders);
    ctx.restore();
  }

  drawCountryNames(ctx, projection, center, R, s, colors, keepOut);
}

/** Draws the globe, graticule, land and one marker per group (status by shape); returns the visible pins. */
export function drawGlobe(
  ctx: CanvasRenderingContext2D,
  projection: GeoProjection,
  s: GlobeView,
  allGroups: Group[],
  selectedId: string | null,
  colors: GlobeColors,
  reduce: boolean,
  cache: GlobeCache = createGlobeCache(),
): Pin[] {
  if (!s.w) return [];
  const narrow = s.sw < 560;
  const R = (narrow ? Math.min(s.sw * 0.44, s.sh * 0.46) : Math.min(s.sh * 0.43, s.sw * 0.42)) * s.zoom;
  // When a floating StatusCard occupies the top-left corner on wide screens, nudge the sphere right
  // (and slightly down if a top-left marker/flag still touches the card) within spare stage margin.
  const spareRight = s.cardKeepOut && s.zoom <= 1.05 ? Math.max(0, (s.sw - R * 2.26) / 2 - 8) : 0;
  const cardShiftX = Math.min(96, spareRight);
  const cx = s.sx + s.sw / 2 + cardShiftX;
  let cy = s.sy + s.sh / 2;
  const center: [number, number] = [-s.rot[0], -s.rot[1]];
  projection.scale(R).translate([cx, cy]).rotate([s.rot[0], s.rot[1]]);

  if (s.cardKeepOut && s.zoom <= 1.05) {
    const [cardX, cardY, cardW, cardH] = s.cardKeepOut;
    const cardRight = cardX + cardW;
    const cardBottom = cardY + cardH;
    let maxOverlapY = 0;
    for (const g of allGroups) {
      if (geoDistance([g.lon, g.lat], center) > Math.PI / 2 - 0.05) continue;
      const p = projection([g.lon, g.lat]);
      if (!p) continue;
      const [px, py] = p;
      const pinTop = py - 40;
      const pinRight = px + 30;
      const pinLeft = px - 13;
      if (pinLeft < cardRight && pinRight > cardX && pinTop < cardBottom && py + 12 > cardY) {
        maxOverlapY = Math.max(maxOverlapY, cardBottom - pinTop);
      }
    }
    if (maxOverlapY > 0) {
      const spareBottom = Math.max(0, (s.sh - R * 2) / 2 - 14);
      const cardShiftY = Math.min(46, maxOverlapY + 6, spareBottom);
      if (cardShiftY > 0) {
        cy += cardShiftY;
        projection.translate([cx, cy]);
      }
    }
  }

  const r2 = (n: number) => Math.round(n * 100) / 100;
  const geomKey = `${r2(s.rot[0])}|${r2(s.rot[1])}|${r2(R)}|${r2(cx)}|${r2(cy)}`;
  const paths = getProjectedPaths(projection, geomKey, cache);

  // Draw order: past -> upcoming -> ongoing -> selected on top.
  const groups = [...allGroups].sort((a, b) => {
    const aSel = Number(a.trips.some((t) => t.id === selectedId));
    const bSel = Number(b.trips.some((t) => t.id === selectedId));
    if (aSel !== bSel) return aSel - bSel;
    return statusPriority(groupStatus(b.trips)) - statusPriority(groupStatus(a.trips));
  });
  const isFlagTheme = colors.markerStyle === "flag";
  const markerFont = `600 11.5px ${colors.fontBody}`;
  ctx.setTransform(s.dpr, 0, 0, s.dpr, 0, 0);
  ctx.font = markerFont;

  // Clamp marker labels strictly inside both the visible stage and the globe sphere circle.
  const stageBounds: Bounds = {
    minX: Math.max(6, s.sx + 6, cx - R + 6),
    maxX: Math.min(s.w - 6, s.sx + s.sw - 6, cx + R - 6),
    minY: Math.max(6, s.sy + 6, cy - R + 6),
    maxY: Math.min(s.h - 6, s.sy + s.sh - 6, cy + R - 6),
  };
  const sphereCircle: Circle = { cx, cy, r: Math.max(10, R - 6) };
  const avoidBoxes: Box[] = s.cardKeepOut ? [s.cardKeepOut] : [];

  // Pre-project visible on-stage markers and their footprints so labels and country names never cover any marker.
  type VisiblePin = {
    g: Group;
    x: number;
    y: number;
    sel: boolean;
    st: ReturnType<typeof groupStatus>;
    name: string;
    labelW: number;
    markerBox: Box;
    hasFlag: boolean;
  };
  const visiblePins: VisiblePin[] = [];
  const markerBoxes: Box[] = [];
  const maxLabelTextW = Math.max(40, stageBounds.maxX - stageBounds.minX - 20);

  for (const g of groups) {
    if (geoDistance([g.lon, g.lat], center) > Math.PI / 2 - 0.05) continue;
    const p = projection([g.lon, g.lat]);
    if (!p) continue;
    const [x, y] = p;
    // Skip markers projected outside the visible stage (e.g. when zoomed in) so no phantom labels appear.
    if (x < s.sx + 4 || x > s.sx + s.sw - 4 || y < s.sy + 4 || y > s.sy + s.sh - 4) continue;
    const sel = g.trips.some((t) => t.id === selectedId);
    const st = groupStatus(g.trips);
    const hasFlag = isFlagTheme && st !== "past";
    const rawName = g.trips[0]!.title + (g.trips.length > 1 ? `  +${g.trips.length - 1}` : "");
    const name = fitLabelText(ctx, rawName, maxLabelTextW);
    const labelW = ctx.measureText(name).width + 16;
    const markerBox: Box = hasFlag ? [x - 13, y - 40, 44, 52] : [x - 13, y - 13, 26, 26];
    markerBoxes.push(markerBox);
    visiblePins.push({ g, x, y, sel, st, name, labelW, markerBox, hasFlag });
  }

  // Place labels in priority order (selected first, then ongoing > upcoming > past), while markers draw in z-order.
  const placementOrder = visiblePins
    .map((_, idx) => idx)
    .sort((ia, ib) => {
      const a = visiblePins[ia]!;
      const b = visiblePins[ib]!;
      if (a.sel !== b.sel) return a.sel ? -1 : 1;
      return statusPriority(a.st) - statusPriority(b.st);
    });
  const placedLabels: Box[] = [];
  const labelForPin: Array<Box | null> = new Array(visiblePins.length).fill(null);
  for (const idx of placementOrder) {
    const vp = visiblePins[idx]!;
    const otherPins: Array<readonly [number, number]> = [];
    for (let j = 0; j < visiblePins.length; j++) {
      if (j !== idx) otherPins.push([visiblePins[j]!.x, visiblePins[j]!.y]);
    }
    const box = placeMarkerLabel(vp.x, vp.y, vp.labelW, 22, stageBounds, markerBoxes, placedLabels, {
      flag: vp.hasFlag,
      force: vp.sel,
      circle: sphereCircle,
      avoidBoxes,
      otherPins,
    });
    if (box) placedLabels.push(box);
    labelForPin[idx] = box;
  }

  const keepOut: Box[] = [...markerBoxes, ...placedLabels, ...avoidBoxes];
  const keepOutKey = keepOut
    .map((b) => `${Math.round(b[0])},${Math.round(b[1])},${Math.round(b[2])},${Math.round(b[3])}`)
    .join(";");
  const styleKey = `${colors.oceanA}|${colors.oceanB}|${colors.land}|${colors.landStyle}|${colors.landAccent}|${colors.landLine}|${colors.grid}|${colors.ink}|${colors.ink3}|${colors.surfaceRaised}|${colors.fontData}`;

  // Align offscreen base layer to exact device pixels at full s.dpr for every theme (sharp on 1.25x/1.5x/2x).
  const pad = Math.ceil(R * 1.14);
  const bxDev = Math.max(0, Math.floor((cx - pad) * s.dpr));
  const byDev = Math.max(0, Math.floor((cy - pad) * s.dpr));
  const rightDev = Math.min(Math.round(s.w * s.dpr), Math.ceil((cx + pad) * s.dpr));
  const bottomDev = Math.min(Math.round(s.h * s.dpr), Math.ceil((cy + pad + 14) * s.dpr));
  const targetW = Math.max(1, rightDev - bxDev);
  const targetH = Math.max(1, bottomDev - byDev);
  const bx = bxDev / s.dpr;
  const by = byDev / s.dpr;
  const bw = targetW / s.dpr;
  const bh = targetH / s.dpr;
  const baseKey = `${geomKey}|${bxDev},${byDev},${targetW}x${targetH}@${s.dpr}|${styleKey}|${keepOutKey}`;

  if (typeof document !== "undefined") {
    // Keep up to 3 rendered theme bitmaps for the current view geometry so warm theme switches are instant blits.
    const viewGeom = `${geomKey}|${s.w}x${s.h}@${s.dpr}`;
    if (cache.baseGeomKey !== viewGeom) {
      cache.baseLayers.clear();
      cache.baseGeomKey = viewGeom;
    }
    let entry = cache.baseLayers.get(baseKey);
    if (!entry) {
      let baseCanvas: HTMLCanvasElement;
      if (cache.baseLayers.size >= 3) {
        const oldestKey = cache.baseLayers.keys().next().value as string;
        const oldest = cache.baseLayers.get(oldestKey)!;
        cache.baseLayers.delete(oldestKey);
        baseCanvas = oldest.canvas;
      } else {
        baseCanvas = document.createElement("canvas");
      }
      if (baseCanvas.width !== targetW || baseCanvas.height !== targetH) {
        baseCanvas.width = targetW;
        baseCanvas.height = targetH;
      }
      const bctx = baseCanvas.getContext("2d");
      if (bctx) {
        drawBaseLayer(bctx, projection, s, R, cx, cy, center, colors, paths, keepOut, cache, bx, by, bw, bh);
      }
      entry = { canvas: baseCanvas, xDev: bxDev, yDev: byDev };
      cache.baseLayers.set(baseKey, entry);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, Math.round(s.w * s.dpr), Math.round(s.h * s.dpr));
    ctx.drawImage(entry.canvas, entry.xDev, entry.yDev);
    ctx.setTransform(s.dpr, 0, 0, s.dpr, 0, 0);
  } else {
    drawBaseLayer(ctx, projection, s, R, cx, cy, center, colors, paths, keepOut, cache);
  }

  // Outer dashed orbit ring (animated on pulse; skipped in Archipelago where the bold ink rim frames the sphere).
  if (colors.landStyle !== "islands" && Math.min(cx - s.sx, s.sx + s.sw - cx, cy - s.sy, s.sy + s.sh - cy) > R * 1.13) {
    ctx.save();
    ctx.setLineDash([2, 8]);
    ctx.lineDashOffset = -s.pulse / 120;
    ctx.strokeStyle = colors.landLine;
    ctx.globalAlpha = 0.8;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 1.13, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  const out: Pin[] = [];
  for (let i = 0; i < visiblePins.length; i++) {
    const vp = visiblePins[i]!;
    const { g, x, y, sel, st } = vp;
    out.push({ x, y, g });

    if (sel) {
      ctx.save();
      ctx.strokeStyle = colors.ink;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 4]);
      ctx.lineDashOffset = -s.pulse / 60;
      ctx.beginPath();
      ctx.arc(x, y, 16, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    const app = markerAppearance(st, colors);

    // Decorative pulse ring on upcoming markers (skipped under reduced motion).
    if (st === "upcoming" && !reduce && s.pulse) {
      const k = (s.pulse % 2000) / 2000;
      ctx.save();
      ctx.globalAlpha = (1 - k) * 0.55;
      ctx.strokeStyle = app.style === "flag" ? colors.ink : app.fill;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y, 7 + k * 15, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Archipelago flag pole + pennant above the status-shaped base.
    if (app.style === "flag" && app.flagFill) {
      const poleTop = st === "ongoing" ? y - 38 : y - 33;
      const flagW = st === "ongoing" ? 28 : 24;
      const flagH = st === "ongoing" ? 18 : 15;
      ctx.save();
      ctx.strokeStyle = app.stroke;
      ctx.lineWidth = 2;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x, poleTop);
      ctx.stroke();
      ctx.fillStyle = app.flagFill;
      ctx.beginPath();
      ctx.moveTo(x + 1, poleTop);
      ctx.lineTo(x + 1 + flagW, poleTop);
      ctx.lineTo(x + 1 + flagW - 5, poleTop + flagH / 2);
      ctx.lineTo(x + 1 + flagW, poleTop + flagH);
      ctx.lineTo(x + 1, poleTop + flagH);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Status shape base: circle (upcoming), diamond (ongoing), ring (past).
    ctx.save();
    if (app.shape === "diamond") {
      const r = app.style === "flag" ? 8.5 : 10;
      ctx.fillStyle = app.fill;
      ctx.strokeStyle = app.stroke;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x, y - r);
      ctx.lineTo(x + r, y);
      ctx.lineTo(x, y + r);
      ctx.lineTo(x - r, y);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (app.shape === "circle") {
      const r = app.style === "flag" ? 6.5 : 7;
      ctx.fillStyle = app.fill;
      ctx.strokeStyle = app.stroke;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.fillStyle = app.fill;
      ctx.strokeStyle = app.stroke;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(x, y, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();

    const box = labelForPin[i];
    if (box) {
      const [bx, by, bw, bh] = box;
      ctx.save();
      ctx.font = markerFont;
      ctx.fillStyle = colors.surfaceRaised;
      ctx.strokeStyle = colors.ink;
      ctx.lineWidth = colors.landStyle === "islands" ? 1.5 : 1;
      ctx.beginPath();
      ctx.roundRect(bx, by, bw, bh, 8);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = colors.ink;
      ctx.textBaseline = "middle";
      ctx.fillText(vp.name, bx + 8, by + bh / 2 + 0.5);
      ctx.restore();
    }
  }
  return out;
}

/**
 * Country names, largest countries first. A name shows only when the country is big enough on
 * screen to hold it, faces the viewer, sits in the globe's own stage (not under the trip list),
 * and clears the markers and every name already placed. Zooming in reveals smaller countries.
 */
function drawCountryNames(
  ctx: CanvasRenderingContext2D,
  projection: GeoProjection,
  center: [number, number],
  R: number,
  s: GlobeView,
  colors: GlobeColors,
  keepOut: Box[],
) {
  ctx.save();
  ctx.font = `500 10px ${colors.fontData}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  if ("letterSpacing" in ctx) (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = "0.08em";
  const haloColor = colors.landStyle === "dots" ? colors.surfaceRaised : colors.land;
  const minSpan = colors.landStyle === "dots" ? 56 : 34;
  const placed: Box[] = [];
  for (const c of COUNTRY_LABELS) {
    const span = Math.sqrt(c.area) * R; // rough on-screen size of the country in pixels
    if (span < minSpan) break; // sorted by area: every later country is smaller still
    if (geoDistance(c.at, center) > Math.PI / 2 - 0.3) continue;
    const p = projection(c.at);
    if (!p) continue;
    const text = c.name.toUpperCase();
    const w = ctx.measureText(text).width;
    if (w > span * 1.1) continue;
    const box: Box = [p[0] - w / 2 - 3, p[1] - 8, w + 6, 16];
    if (box[0] < s.sx + 8 || box[0] + box[2] > s.w - 8 || box[1] < 4 || box[1] + box[3] > s.h - 4) continue;
    if (keepOut.some((k) => boxesOverlap(k, box)) || placed.some((k) => boxesOverlap(k, box))) continue;
    placed.push(box);
    const isDots = colors.landStyle === "dots";
    ctx.strokeStyle = haloColor;
    ctx.lineWidth = isDots ? 5 : 3;
    ctx.globalAlpha = isDots ? 1 : 0.9;
    ctx.strokeText(text, p[0], p[1]);
    ctx.fillStyle = colors.ink3;
    ctx.globalAlpha = 1;
    ctx.fillText(text, p[0], p[1]);
  }
  ctx.restore();
}
