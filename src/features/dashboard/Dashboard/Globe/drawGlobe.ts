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

type BaseLayerEntry = { canvas: HTMLCanvasElement; xDev: number; yDev: number };

/** Per-globe rendering cache for projected Path2D geometry, Instrument dot pattern, and <=3 offscreen theme layers. */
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
  return rgb ? `rgba(${rgb[1]},${rgb[2]},${rgb[3]},${alpha})` : "transparent";
}

function fillCircle(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, style: string | CanvasGradient) {
  ctx.fillStyle = style;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

function strokeCircle(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string, width: number) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.stroke();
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
  tile.width = tile.height = size;
  const tctx = tile.getContext("2d");
  if (!tctx) return null;
  fillCircle(tctx, size / 2, size / 2, 1.9 * dpr, ink);
  const pat = ctx.createPattern(tile, "repeat");
  if (pat && typeof DOMMatrix !== "undefined" && dpr !== 1) pat.setTransform(new DOMMatrix().scale(1 / dpr));
  cache.dotColor = key;
  cache.dotPattern = pat;
  return pat;
}

function getProjectedPaths(projection: GeoProjection, geomKey: string, cache: GlobeCache) {
  if (cache.geomKey === geomKey && cache.graticulePath && cache.landPath && cache.bordersPath) {
    return { graticule: cache.graticulePath, land: cache.landPath, borders: cache.bordersPath };
  }
  const svgPath = geoPath(projection);
  cache.geomKey = geomKey;
  cache.graticulePath = new Path2D(svgPath(GRATICULE) ?? "");
  cache.landPath = new Path2D(svgPath(LAND) ?? "");
  cache.bordersPath = new Path2D(svgPath(BORDERS) ?? "");
  return { graticule: cache.graticulePath, land: cache.landPath, borders: cache.bordersPath };
}

function fitLabelText(ctx: CanvasRenderingContext2D, text: string, maxTextW: number): string {
  if (ctx.measureText(text).width <= maxTextW) return text;
  let [lo, hi] = [1, text.length];
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(`${text.slice(0, mid)}…`).width <= maxTextW) lo = mid;
    else hi = mid - 1;
  }
  return `${text.slice(0, Math.max(1, lo))}…`;
}

/** View state: w/h canvas size; sx/sy/sw/sh globe stage; rot/zoom camera; pulse animation clock. */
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

  // Backdrop glow/drop shadow, ocean gradient sphere, and graticule shared across themes.
  const glow = isIslands
    ? ctx.createRadialGradient(cx, cy + 12, R * 0.86, cx, cy + 12, R * 1.1)
    : ctx.createRadialGradient(cx, cy, R * 0.97, cx, cy, R * 1.09);
  const glowColor = isIslands ? colors.ink : colors.surfaceRaised;
  glow.addColorStop(0, colorWithAlpha(glowColor, isIslands ? 0.24 : 0.9));
  glow.addColorStop(1, colorWithAlpha(glowColor, 0));
  fillCircle(ctx, cx, isIslands ? cy + 12 : cy, R * (isIslands ? 1.1 : 1.09), glow);

  const ocean = ctx.createRadialGradient(
    cx - R * (isIslands ? 0.28 : 0.3),
    cy - R * (isIslands ? 0.34 : 0.35),
    R * 0.05,
    cx,
    cy,
    R,
  );
  ocean.addColorStop(0, colors.oceanA);
  ocean.addColorStop(1, colors.oceanB);
  fillCircle(ctx, cx, cy, R, ocean);

  ctx.strokeStyle = colors.grid;
  ctx.lineWidth = 1;
  ctx.stroke(paths.graticule);

  if (isIslands) {
    const green = colors.landAccent && colors.landAccent !== "transparent" ? colors.landAccent : colors.land;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.clip();
    ctx.lineJoin = "bevel";
    for (const [color, width] of [
      [colors.landLine, 9.5],
      [colors.land, 6.5],
    ] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.stroke(paths.land);
    }
    ctx.fillStyle = green;
    ctx.fill(paths.land);
    ctx.strokeStyle = colors.landLine;
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = 0.7;
    ctx.stroke(paths.borders);
    ctx.restore();
    strokeCircle(ctx, cx, cy, R, colors.landLine, 2.5);
  } else {
    ctx.save();
    ctx.fillStyle = isDots ? (getDotPattern(ctx, colors.ink, s.dpr, cache) ?? colors.land) : colors.land;
    ctx.fill(paths.land);
    if (!isDots) {
      ctx.strokeStyle = colors.landLine;
      ctx.lineWidth = 1;
      ctx.stroke(paths.land);
    }
    ctx.strokeStyle = colors.landLine;
    ctx.globalAlpha = isDots ? 0.65 : 0.75;
    ctx.lineWidth = isDots ? 0.7 : 0.6;
    ctx.stroke(paths.borders);
    ctx.restore();
    if (isDots) strokeCircle(ctx, cx, cy, R, colors.landLine, 1.4);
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
  const R = (s.sw < 560 ? Math.min(s.sw * 0.44, s.sh * 0.46) : Math.min(s.sh * 0.43, s.sw * 0.42)) * s.zoom;
  const spareRight = s.cardKeepOut && s.zoom <= 1.05 ? Math.max(0, (s.sw - R * 2.26) / 2 - 8) : 0;
  const cx = s.sx + s.sw / 2 + Math.min(96, spareRight);
  let cy = s.sy + s.sh / 2;
  const center: [number, number] = [-s.rot[0], -s.rot[1]];
  projection.scale(R).translate([cx, cy]).rotate([s.rot[0], s.rot[1]]);

  if (s.cardKeepOut && s.zoom <= 1.05) {
    const [cardX, cardY, cardW, cardH] = s.cardKeepOut;
    let maxOverlapY = 0;
    for (const g of allGroups) {
      if (geoDistance([g.lon, g.lat], center) > Math.PI / 2 - 0.05) continue;
      const p = projection([g.lon, g.lat]);
      if (!p) continue;
      const [px, py] = p;
      const pinTop = py - 40;
      if (px - 13 < cardX + cardW && px + 30 > cardX && pinTop < cardY + cardH && py + 12 > cardY) {
        maxOverlapY = Math.max(maxOverlapY, cardY + cardH - pinTop);
      }
    }
    if (maxOverlapY > 0) {
      const cardShiftY = Math.min(46, maxOverlapY + 6, Math.max(0, (s.sh - R * 2) / 2 - 14));
      if (cardShiftY > 0) {
        cy += cardShiftY;
        projection.translate([cx, cy]);
      }
    }
  }

  const r2 = (n: number) => Math.round(n * 100) / 100;
  const geomKey = `${r2(s.rot[0])}|${r2(s.rot[1])}|${r2(R)}|${r2(cx)}|${r2(cy)}`;
  const paths = getProjectedPaths(projection, geomKey, cache);

  const groups = [...allGroups].sort((a, b) => {
    const aSel = Number(a.trips.some((t) => t.id === selectedId));
    const bSel = Number(b.trips.some((t) => t.id === selectedId));
    return aSel - bSel || statusPriority(groupStatus(b.trips)) - statusPriority(groupStatus(a.trips));
  });
  const isFlagTheme = colors.markerStyle === "flag";
  const markerFont = `600 11.5px ${colors.fontBody}`;
  ctx.setTransform(s.dpr, 0, 0, s.dpr, 0, 0);
  ctx.font = markerFont;

  const stageBounds: Bounds = {
    minX: Math.max(6, s.sx + 6, cx - R + 6),
    maxX: Math.min(s.w - 6, s.sx + s.sw - 6, cx + R - 6),
    minY: Math.max(6, s.sy + 6, cy - R + 6),
    maxY: Math.min(s.h - 6, s.sy + s.sh - 6, cy + R - 6),
  };
  const sphereCircle: Circle = { cx, cy, r: Math.max(10, R - 6) };
  const avoidBoxes: Box[] = s.cardKeepOut ? [s.cardKeepOut] : [];
  const maxLabelTextW = Math.max(40, stageBounds.maxX - stageBounds.minX - 20);

  const visiblePins: Array<{
    g: Group;
    x: number;
    y: number;
    sel: boolean;
    st: ReturnType<typeof groupStatus>;
    name: string;
    labelW: number;
    hasFlag: boolean;
  }> = [];
  const markerBoxes: Box[] = [];

  for (const g of groups) {
    if (geoDistance([g.lon, g.lat], center) > Math.PI / 2 - 0.05) continue;
    const p = projection([g.lon, g.lat]);
    if (!p) continue;
    const [x, y] = p;
    if (x < s.sx + 4 || x > s.sx + s.sw - 4 || y < s.sy + 4 || y > s.sy + s.sh - 4) continue;
    const sel = g.trips.some((t) => t.id === selectedId);
    const st = groupStatus(g.trips);
    const hasFlag = isFlagTheme && st !== "past";
    const name = fitLabelText(
      ctx,
      g.trips[0]!.title + (g.trips.length > 1 ? `  +${g.trips.length - 1}` : ""),
      maxLabelTextW,
    );
    markerBoxes.push(hasFlag ? [x - 13, y - 40, 44, 52] : [x - 13, y - 13, 26, 26]);
    visiblePins.push({ g, x, y, sel, st, name, labelW: ctx.measureText(name).width + 16, hasFlag });
  }

  const placedLabels: Box[] = [];
  const labelForPin: Array<Box | null> = new Array(visiblePins.length).fill(null);
  const placementOrder = visiblePins
    .map((_, idx) => idx)
    .sort((ia, ib) => {
      const [a, b] = [visiblePins[ia]!, visiblePins[ib]!];
      return a.sel !== b.sel ? (a.sel ? -1 : 1) : statusPriority(a.st) - statusPriority(b.st);
    });
  for (const idx of placementOrder) {
    const vp = visiblePins[idx]!;
    const otherPins = visiblePins.flatMap((v, j) => (j === idx ? [] : ([[v.x, v.y]] as const)));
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
  const keepOutKey = keepOut.map((b) => b.map(Math.round).join(",")).join(";");
  const styleKey = [
    colors.oceanA,
    colors.oceanB,
    colors.land,
    colors.landStyle,
    colors.landAccent,
    colors.landLine,
    colors.grid,
    colors.ink,
    colors.ink3,
    colors.surfaceRaised,
    colors.fontData,
  ].join("|");

  const pad = Math.ceil(R * 1.14);
  const bxDev = Math.max(0, Math.floor((cx - pad) * s.dpr));
  const byDev = Math.max(0, Math.floor((cy - pad) * s.dpr));
  const targetW = Math.max(1, Math.min(Math.round(s.w * s.dpr), Math.ceil((cx + pad) * s.dpr)) - bxDev);
  const targetH = Math.max(1, Math.min(Math.round(s.h * s.dpr), Math.ceil((cy + pad + 14) * s.dpr)) - byDev);
  const baseKey = `${geomKey}|${bxDev},${byDev},${targetW}x${targetH}@${s.dpr}|${styleKey}|${keepOutKey}`;

  if (typeof document !== "undefined") {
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
        baseCanvas = cache.baseLayers.get(oldestKey)!.canvas;
        cache.baseLayers.delete(oldestKey);
      } else {
        baseCanvas = document.createElement("canvas");
      }
      if (baseCanvas.width !== targetW || baseCanvas.height !== targetH) {
        baseCanvas.width = targetW;
        baseCanvas.height = targetH;
      }
      const bctx = baseCanvas.getContext("2d");
      if (bctx) {
        drawBaseLayer(
          bctx,
          projection,
          s,
          R,
          cx,
          cy,
          center,
          colors,
          paths,
          keepOut,
          cache,
          bxDev / s.dpr,
          byDev / s.dpr,
          targetW / s.dpr,
          targetH / s.dpr,
        );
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

  if (colors.landStyle !== "islands" && Math.min(cx - s.sx, s.sx + s.sw - cx, cy - s.sy, s.sy + s.sh - cy) > R * 1.13) {
    ctx.save();
    ctx.setLineDash([2, 8]);
    ctx.lineDashOffset = -s.pulse / 120;
    ctx.globalAlpha = 0.8;
    strokeCircle(ctx, cx, cy, R * 1.13, colors.landLine, 1);
    ctx.restore();
  }

  return visiblePins.map((vp, i) => {
    const { g, x, y, sel, st } = vp;
    if (sel) {
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.lineDashOffset = -s.pulse / 60;
      strokeCircle(ctx, x, y, 16, colors.ink, 1.5);
      ctx.restore();
    }

    const app = markerAppearance(st, colors);
    if (st === "upcoming" && !reduce && s.pulse) {
      const k = (s.pulse % 2000) / 2000;
      ctx.save();
      ctx.globalAlpha = (1 - k) * 0.55;
      strokeCircle(ctx, x, y, 7 + k * 15, app.style === "flag" ? colors.ink : app.fill, 2);
      ctx.restore();
    }

    if (app.style === "flag" && app.flagFill) {
      const poleTop = st === "ongoing" ? y - 38 : y - 33;
      const [flagW, flagH] = st === "ongoing" ? [28, 18] : [24, 15];
      ctx.save();
      ctx.strokeStyle = app.stroke;
      ctx.lineWidth = 2;
      ctx.lineCap = ctx.lineJoin = "round";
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

    ctx.save();
    ctx.fillStyle = app.fill;
    ctx.strokeStyle = app.stroke;
    ctx.lineWidth = app.shape === "ring" ? 2.5 : 2;
    ctx.beginPath();
    if (app.shape === "diamond") {
      const r = app.style === "flag" ? 8.5 : 10;
      ctx.moveTo(x, y - r);
      ctx.lineTo(x + r, y);
      ctx.lineTo(x, y + r);
      ctx.lineTo(x - r, y);
      ctx.closePath();
    } else {
      const r = app.shape === "circle" ? (app.style === "flag" ? 6.5 : 7) : 6;
      ctx.arc(x, y, r, 0, Math.PI * 2);
    }
    ctx.fill();
    ctx.stroke();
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
    return { x, y, g };
  });
}

/** Country names, largest first, clearing markers and previously placed names. */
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
  const isDots = colors.landStyle === "dots";
  const haloColor = isDots ? colors.surfaceRaised : colors.land;
  const minSpan = isDots ? 56 : 34;
  const placed: Box[] = [];
  for (const c of COUNTRY_LABELS) {
    const span = Math.sqrt(c.area) * R;
    if (span < minSpan) break;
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
