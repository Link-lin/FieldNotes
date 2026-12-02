import { geoDistance, geoGraticule10, geoPath, type GeoPermissibleObjects, type GeoProjection } from "d3-geo";
import { feature } from "topojson-client";
import type { Topology, GeometryCollection } from "topojson-specification";
import land110 from "world-atlas/land-110m.json";
import { BORDERS, COUNTRY_LABELS } from "./countries";
import { boxesOverlap, groupStatus, markerAppearance, placeMarkerLabel, type Bounds, type Box } from "./globe-layout";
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

/**
 * Per-globe rendering cache: keeps projected Path2D geometry across theme switches and pulse
 * frames, caches Instrument's ink dot pattern per colour, and keeps an offscreen base canvas
 * (sphere, graticule, land, borders, country names) so idle pulse frames do not re-draw land.
 */
export type GlobeCache = {
  geomKey: string;
  graticulePath: Path2D | null;
  landPath: Path2D | null;
  bordersPath: Path2D | null;
  dotColor: string;
  dotPattern: CanvasPattern | null;
  baseKey: string;
  baseCanvas: HTMLCanvasElement | null;
  baseX: number;
  baseY: number;
  baseW: number;
  baseH: number;
};

export function createGlobeCache(): GlobeCache {
  return {
    geomKey: "",
    graticulePath: null,
    landPath: null,
    bordersPath: null,
    dotColor: "",
    dotPattern: null,
    baseKey: "",
    baseCanvas: null,
    baseX: 0,
    baseY: 0,
    baseW: 0,
    baseH: 0,
  };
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

function getDotPattern(ctx: CanvasRenderingContext2D, ink: string, cache: GlobeCache): CanvasPattern | null {
  if (cache.dotPattern && cache.dotColor === ink) return cache.dotPattern;
  if (typeof document === "undefined") return null;
  const tile = document.createElement("canvas");
  tile.width = 8;
  tile.height = 8;
  const tctx = tile.getContext("2d");
  if (!tctx) return null;
  tctx.fillStyle = ink;
  tctx.beginPath();
  tctx.arc(4, 4, 1.65, 0, Math.PI * 2);
  tctx.fill();
  const pat = ctx.createPattern(tile, "repeat");
  cache.dotColor = ink;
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
  baseDpr = s.dpr,
) {
  ctx.setTransform(baseDpr, 0, 0, baseDpr, 0, 0);
  ctx.clearRect(0, 0, clearW, clearH);
  if (offsetX || offsetY) ctx.translate(-offsetX, -offsetY);

  const isDots = colors.landStyle === "dots";
  const isIslands = colors.landStyle === "islands";

  if (isIslands) {
    // Archipelago: draw green land + inner sand shore via `source-atop` first on the clean canvas,
    // then composite graticule, ocean sphere, and drop shadow behind it with `destination-over`.
    // Zero intermediate canvases, zero `clip(paths.land)`, and zero extra `drawImage` flushes.
    const green = colors.landAccent && colors.landAccent !== "transparent" ? colors.landAccent : colors.land;
    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = green;
    ctx.fill(paths.land);

    ctx.globalCompositeOperation = "source-atop";
    ctx.strokeStyle = colors.land;
    ctx.lineWidth = Math.max(8, Math.min(16, R * 0.055));
    ctx.lineJoin = "bevel";
    ctx.stroke(paths.land);

    ctx.globalCompositeOperation = "source-over";
    ctx.strokeStyle = colors.landLine;
    ctx.lineWidth = 1.6;
    ctx.lineJoin = "bevel";
    ctx.stroke(paths.land);
    ctx.save();
    ctx.strokeStyle = colors.landLine;
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = 0.7;
    ctx.stroke(paths.borders);
    ctx.restore();

    // Composite graticule, ocean sphere, and soft drop shadow behind the land.
    ctx.globalCompositeOperation = "destination-over";
    ctx.strokeStyle = colors.grid;
    ctx.lineWidth = 1;
    ctx.stroke(paths.graticule);

    const ocean = ctx.createRadialGradient(cx - R * 0.28, cy - R * 0.34, R * 0.05, cx, cy, R);
    ocean.addColorStop(0, colors.oceanA);
    ocean.addColorStop(1, colors.oceanB);
    ctx.fillStyle = ocean;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fill();

    const drop = ctx.createRadialGradient(cx, cy + 12, R * 0.86, cx, cy + 12, R * 1.1);
    drop.addColorStop(0, colorWithAlpha(colors.ink, 0.24));
    drop.addColorStop(1, colorWithAlpha(colors.ink, 0));
    ctx.fillStyle = drop;
    ctx.beginPath();
    ctx.arc(cx, cy + 12, R * 1.1, 0, Math.PI * 2);
    ctx.fill();

    // Bold ink outer rim on top of the sphere.
    ctx.globalCompositeOperation = "source-over";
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
    const pat = getDotPattern(ctx, colors.ink, cache);
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = pat ?? colors.land;
    ctx.fill(paths.land);
    ctx.imageSmoothingEnabled = true;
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
  const cx = s.sx + s.sw / 2;
  const cy = s.sy + s.sh / 2;
  projection.scale(R).translate([cx, cy]).rotate([s.rot[0], s.rot[1]]);

  const r2 = (n: number) => Math.round(n * 100) / 100;
  const geomKey = `${r2(s.rot[0])}|${r2(s.rot[1])}|${r2(R)}|${r2(cx)}|${r2(cy)}`;
  const paths = getProjectedPaths(projection, geomKey, cache);

  const center: [number, number] = [-s.rot[0], -s.rot[1]];
  const groups = [...allGroups].sort(
    (a, b) => Number(a.trips.some((t) => t.id === selectedId)) - Number(b.trips.some((t) => t.id === selectedId)),
  );
  const isFlagTheme = colors.markerStyle === "flag";
  const markerFont = `600 11.5px ${colors.fontBody}`;
  ctx.setTransform(s.dpr, 0, 0, s.dpr, 0, 0);
  ctx.font = markerFont;

  // Clamp marker labels strictly inside both the globe sphere's edge and the visible stage
  // so edge markers never hang past the globe rim or get cut off.
  const stageBounds: Bounds = {
    minX: Math.max(6, s.sx + 6, cx - R + 6),
    maxX: Math.min(s.w - 6, s.sx + s.sw - 6, cx + R - 6),
    minY: Math.max(6, s.sy + 6, cy - R + 6),
    maxY: Math.min(s.h - 6, s.sy + s.sh - 6, cy + R - 6),
  };

  // Pre-project visible markers and their footprints so labels and country names never cover any marker.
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
    const sel = g.trips.some((t) => t.id === selectedId);
    const st = groupStatus(g.trips);
    const hasFlag = isFlagTheme && st !== "past";
    const rawName = g.trips[0]!.title + (g.trips.length > 1 ? `  +${g.trips.length - 1}` : "");
    const name = fitLabelText(ctx, rawName, maxLabelTextW);
    const labelW = ctx.measureText(name).width + 16;
    const markerBox: Box = hasFlag ? [x - 13, y - 34, 38, 46] : [x - 13, y - 13, 26, 26];
    markerBoxes.push(markerBox);
    visiblePins.push({ g, x, y, sel, st, name, labelW, markerBox, hasFlag });
  }

  // Place labels in order so selected/high-priority markers get clean clamped slots without covering any marker.
  const placedLabels: Box[] = [];
  const labelForPin: Array<Box | null> = [];
  for (const vp of visiblePins) {
    const box = placeMarkerLabel(vp.x, vp.y, vp.labelW, 22, stageBounds, markerBoxes, placedLabels, {
      flag: vp.hasFlag,
      force: vp.sel,
    });
    if (box) placedLabels.push(box);
    labelForPin.push(box);
  }

  const keepOut: Box[] = [...markerBoxes, ...placedLabels];
  const keepOutKey = keepOut.map((b) => `${Math.round(b[0])},${Math.round(b[1])}`).join(";");
  const styleKey = `${colors.oceanA}|${colors.oceanB}|${colors.land}|${colors.landStyle}|${colors.landAccent}|${colors.landLine}|${colors.grid}|${colors.ink}|${colors.ink3}|${colors.surfaceRaised}|${colors.fontData}`;
  const pad = Math.ceil(R * 1.14);
  const bx = Math.max(0, Math.floor(cx - pad));
  const by = Math.max(0, Math.floor(cy - pad));
  const bw = Math.max(1, Math.min(Math.ceil(s.w), Math.ceil(cx + pad)) - bx);
  const bh = Math.max(1, Math.min(Math.ceil(s.h), Math.ceil(cy + pad + 14)) - by);
  const baseDpr = colors.landStyle === "solid" ? s.dpr : 1;
  const baseKey = `${geomKey}|${bx},${by},${bw}x${bh}@${baseDpr}|${styleKey}|${keepOutKey}`;

  if (typeof document !== "undefined") {
    if (!cache.baseCanvas) cache.baseCanvas = document.createElement("canvas");
    const targetW = Math.round(bw * baseDpr);
    const targetH = Math.round(bh * baseDpr);
    if (cache.baseCanvas.width !== targetW || cache.baseCanvas.height !== targetH) {
      cache.baseCanvas.width = targetW;
      cache.baseCanvas.height = targetH;
      cache.baseKey = "";
    }
    if (cache.baseKey !== baseKey) {
      const bctx = cache.baseCanvas.getContext("2d");
      if (bctx) {
        drawBaseLayer(bctx, projection, s, R, cx, cy, center, colors, paths, keepOut, cache, bx, by, bw, bh, baseDpr);
        cache.baseKey = baseKey;
        cache.baseX = bx;
        cache.baseY = by;
        cache.baseW = bw;
        cache.baseH = bh;
      }
    }
    ctx.setTransform(s.dpr, 0, 0, s.dpr, 0, 0);
    ctx.clearRect(0, 0, s.w, s.h);
    ctx.drawImage(cache.baseCanvas, 0, 0, targetW, targetH, cache.baseX, cache.baseY, cache.baseW, cache.baseH);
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
      const poleTop = st === "ongoing" ? y - 34 : y - 30;
      const flagW = st === "ongoing" ? 24 : 20;
      const flagH = st === "ongoing" ? 15 : 13;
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
  const placed: Box[] = [];
  for (const c of COUNTRY_LABELS) {
    const span = Math.sqrt(c.area) * R; // rough on-screen size of the country in pixels
    if (span < 34) break; // sorted by area: every later country is smaller still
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
    ctx.lineWidth = colors.landStyle === "dots" ? 3.5 : 3;
    ctx.globalAlpha = 0.9;
    ctx.strokeText(text, p[0], p[1]);
    ctx.fillStyle = colors.ink3;
    ctx.globalAlpha = 0.85;
    ctx.fillText(text, p[0], p[1]);
  }
  ctx.restore();
}
