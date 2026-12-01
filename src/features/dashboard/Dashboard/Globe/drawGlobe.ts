import { geoDistance, geoGraticule10, type GeoPath, type GeoPermissibleObjects, type GeoProjection } from "d3-geo";
import { feature } from "topojson-client";
import type { Topology, GeometryCollection } from "topojson-specification";
import land110 from "world-atlas/land-110m.json";
import { BORDERS, COUNTRY_LABELS } from "./countries";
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
  | "landLine"
  | "grid"
  | "ink"
  | "ink3"
  | "surface"
  | "surfaceRaised"
  | "accent"
  | "fontBody"
  | "fontData",
  string
>;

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

/** Draws the globe, graticule, land and one marker per group (status by shape); returns the visible pins. */
export function drawGlobe(
  ctx: CanvasRenderingContext2D,
  projection: GeoProjection,
  path: GeoPath,
  s: GlobeView,
  allGroups: Group[],
  selectedId: string | null,
  colors: GlobeColors,
  reduce: boolean,
): Pin[] {
  if (!s.w) return [];
  const narrow = s.sw < 560;
  const R = (narrow ? Math.min(s.sw * 0.44, s.sh * 0.46) : Math.min(s.sh * 0.43, s.sw * 0.42)) * s.zoom;
  const cx = s.sx + s.sw / 2;
  const cy = s.sy + s.sh / 2;
  projection.scale(R).translate([cx, cy]).rotate([s.rot[0], s.rot[1]]);
  ctx.setTransform(s.dpr, 0, 0, s.dpr, 0, 0);
  ctx.clearRect(0, 0, s.w, s.h);
  const halo = ctx.createRadialGradient(cx, cy, R * 0.97, cx, cy, R * 1.09);
  halo.addColorStop(0, colorWithAlpha(colors.surfaceRaised, 0.9));
  halo.addColorStop(1, colorWithAlpha(colors.surfaceRaised, 0));
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(cx, cy, R * 1.09, 0, 7);
  ctx.fill();
  const ocean = ctx.createRadialGradient(cx - R * 0.3, cy - R * 0.35, R * 0.05, cx, cy, R);
  ocean.addColorStop(0, colors.oceanA);
  ocean.addColorStop(1, colors.oceanB);
  ctx.fillStyle = ocean;
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, 7);
  ctx.fill();
  ctx.beginPath();
  path(GRATICULE);
  ctx.strokeStyle = colors.grid;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.beginPath();
  path(LAND);
  ctx.fillStyle = colors.land;
  ctx.fill();
  ctx.strokeStyle = colors.landLine;
  ctx.stroke();
  // Country borders: thinner and lighter than coastlines.
  ctx.beginPath();
  path(BORDERS);
  ctx.save();
  ctx.strokeStyle = colors.landLine;
  ctx.globalAlpha = 0.75;
  ctx.lineWidth = 0.6;
  ctx.stroke();
  ctx.restore();
  if (Math.min(cx - s.sx, s.sx + s.sw - cx, cy - s.sy, s.sy + s.sh - cy) > R * 1.13) {
    ctx.save();
    ctx.setLineDash([2, 8]);
    ctx.lineDashOffset = -s.pulse / 120;
    ctx.strokeStyle = colors.landLine;
    ctx.globalAlpha = 0.8;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 1.13, 0, 7);
    ctx.stroke();
    ctx.restore();
  }

  const center: [number, number] = [-s.rot[0], -s.rot[1]];
  const out: Pin[] = [];
  const boxes: Array<[number, number, number, number]> = [];
  const groups = [...allGroups].sort(
    (a, b) => Number(a.trips.some((t) => t.id === selectedId)) - Number(b.trips.some((t) => t.id === selectedId)),
  );
  // Country names go under the markers and never cover a marker or its label.
  const markerFont = `600 11.5px ${colors.fontBody}`;
  ctx.font = markerFont;
  const keepOut: Box[] = [];
  for (const g of groups) {
    if (geoDistance([g.lon, g.lat], center) > Math.PI / 2 - 0.05) continue;
    const p = projection([g.lon, g.lat]);
    if (!p) continue;
    const name = g.trips[0]!.title + (g.trips.length > 1 ? `  +${g.trips.length - 1}` : "");
    const bw = ctx.measureText(name).width + 16;
    keepOut.push(
      [p[0] - 14, p[1] - 14, 28, 28],
      [p[0] + 14 + bw > s.w - 6 ? p[0] - 14 - bw : p[0] + 14, p[1] - 30, bw, 22],
    );
  }
  drawCountryNames(ctx, projection, center, R, s, colors, keepOut);
  for (const g of groups) {
    if (geoDistance([g.lon, g.lat], center) > Math.PI / 2 - 0.05) continue;
    const p = projection([g.lon, g.lat]);
    if (!p) continue;
    const [x, y] = p;
    out.push({ x, y, g });
    const sel = g.trips.some((t) => t.id === selectedId);
    const st = g.trips.some((t) => t.status === "upcoming") ? "upcoming" : g.trips[0]!.status;
    if (sel) {
      ctx.save();
      ctx.strokeStyle = colors.ink;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 4]);
      ctx.lineDashOffset = -s.pulse / 60;
      ctx.beginPath();
      ctx.arc(x, y, 16, 0, 7);
      ctx.stroke();
      ctx.restore();
    }
    ctx.lineWidth = 2;
    if (st === "upcoming") {
      if (!reduce && s.pulse) {
        const k = (s.pulse % 2000) / 2000;
        ctx.save();
        ctx.globalAlpha = (1 - k) * 0.55;
        ctx.strokeStyle = colors.accent;
        ctx.beginPath();
        ctx.arc(x, y, 7 + k * 15, 0, 7);
        ctx.stroke();
        ctx.restore();
      }
      ctx.fillStyle = colors.accent;
      ctx.strokeStyle = colors.surface;
      ctx.beginPath();
      ctx.arc(x, y, 7, 0, 7);
      ctx.fill();
      ctx.stroke();
    } else if (st === "ongoing") {
      ctx.fillStyle = colors.ink;
      ctx.strokeStyle = colors.surface;
      ctx.beginPath();
      ctx.moveTo(x, y - 10);
      ctx.lineTo(x + 10, y);
      ctx.lineTo(x, y + 10);
      ctx.lineTo(x - 10, y);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.fillStyle = colors.surface;
      ctx.strokeStyle = colors.ink3;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(x, y, 6, 0, 7);
      ctx.fill();
      ctx.stroke();
    }
    const name = g.trips[0]!.title + (g.trips.length > 1 ? `  +${g.trips.length - 1}` : "");
    ctx.font = markerFont;
    const tw = ctx.measureText(name).width;
    let bx = x + 14;
    const by = y - 30;
    const bw = tw + 16;
    if (bx + bw > s.w - 6) bx = x - 14 - bw;
    const clash = boxes.some((b) => bx < b[0] + b[2] && bx + bw > b[0] && by < b[1] + b[3] && by + 22 > b[1]);
    if (!clash || sel) {
      boxes.push([bx, by, bw, 22]);
      ctx.fillStyle = colors.surfaceRaised;
      ctx.strokeStyle = colors.ink;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(bx, by, bw, 22, 8);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = colors.ink;
      ctx.textBaseline = "middle";
      ctx.fillText(name, bx + 8, by + 11.5);
    }
  }
  return out;
}

type Box = [x: number, y: number, w: number, h: number];
const overlaps = (a: Box, b: Box) =>
  a[0] < b[0] + b[2] && a[0] + a[2] > b[0] && a[1] < b[1] + b[3] && a[1] + a[3] > b[1];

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
    if (keepOut.some((k) => overlaps(k, box)) || placed.some((k) => overlaps(k, box))) continue;
    placed.push(box);
    ctx.strokeStyle = colors.land;
    ctx.lineWidth = 3;
    ctx.globalAlpha = 0.9;
    ctx.strokeText(text, p[0], p[1]);
    ctx.fillStyle = colors.ink3;
    ctx.globalAlpha = 0.85;
    ctx.fillText(text, p[0], p[1]);
  }
  ctx.restore();
}
