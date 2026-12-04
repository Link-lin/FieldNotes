import type { Stop } from "@/features/trips/trip-days";
import { haversineKm } from "@/shared/map-links";

export type ScreenPoint = { s: Stop; x: number; y: number };
export type ClusteredPin = {
  x: number;
  y: number;
  together: Stop[];
  group: number[];
  text: string;
  r: number;
  label: string;
  right: boolean;
};
export type DayPin = ClusteredPin & { anchorX: number; anchorY: number; displaced: boolean };
export type LabelSide = "right" | "left" | "top" | "bottom";
export type PlacedPinLabel = { visible: boolean; side: LabelSide };
export type RouteChevron = { x: number; y: number; angleDeg: number };
export type Rect = { x: number; y: number; w: number; h: number };

export const SAME_VENUE_KM = 0.15;
const MIN_CHEVRON_SEGMENT_PX = 34;
const short = (s: string, n = 22) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
export const hitsRect = (x: number, y: number, w: number, h: number, b: Rect) =>
  x < b.x + b.w && x + w > b.x && y < b.y + b.h && y + h > b.y;

function buildCluster(pts: readonly ScreenPoint[], members: number[], pr: number, mapW: number) {
  const ordered = [...members].sort((a, b) => pts[a]!.s.n - pts[b]!.s.n);
  const together = ordered.map((idx) => pts[idx]!.s);
  const group = together.map((s) => s.n);
  const joined = group.join("·");
  const text = group.length > 1 ? (joined.length <= 5 ? joined : `${group[0]}+${group.length - 1}`) : String(group[0]);
  const r = group.length > 1 ? pr + (text.length > 2 ? 7 : 3) : pr;
  const x = ordered.reduce((sum, idx) => sum + pts[idx]!.x, 0) / ordered.length;
  const y = ordered.reduce((sum, idx) => sum + pts[idx]!.y, 0) / ordered.length;
  const label = group.length > 1 ? `Stops ${group.join(", ")}` : short(together[0]!.name);
  return {
    members: ordered,
    x,
    y,
    anchorX: x,
    anchorY: y,
    displaced: false,
    together,
    group,
    text,
    r,
    label,
    right: x < mapW * 0.62,
  };
}

/** Padding around bounds that clears top-left zoom, north arrow, scale bar, and reset controls. */
export function fitPaddingForWidth(width: number): { top: number; right: number; bottom: number; left: number } {
  return width > 0 && width < 380
    ? { top: 64, right: 56, bottom: 56, left: 76 }
    : { top: 62, right: 60, bottom: 56, left: 74 };
}

function mergeOverlapping<T extends { x: number; y: number; r: number; members: number[] }>(
  items: T[],
  merge: (members: number[]) => T,
): T[] {
  while (items.length > 1) {
    let [bestI, bestJ, bestDist] = [-1, -1, Infinity];
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const [a, b] = [items[i]!, items[j]!];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        if (dist < a.r + b.r + 4 && dist < bestDist) [bestI, bestJ, bestDist] = [i, j, dist];
      }
    }
    if (bestI < 0) break;
    items[bestI] = merge([...items[bestI]!.members, ...items[bestJ]!.members]);
    items.splice(bestJ, 1);
  }
  return items;
}

function unionComponents(n: number, shouldJoin: (i: number, j: number) => boolean): number[][] {
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (!shouldJoin(i, j)) continue;
      const [ra, rb] = [find(i), find(j)];
      if (ra !== rb) parent[rb] = ra;
    }
  }
  const comps = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    comps.set(root, [...(comps.get(root) ?? []), i]);
  }
  return [...comps.values()];
}

/** Iteratively merges closest screen-space stops until `dist >= rA + rB + 4`. */
export function clusterPins(pts: readonly ScreenPoint[], pr: number, mapW: number): ClusteredPin[] {
  const items = pts.map((_, idx) => buildCluster(pts, [idx], pr, mapW));
  return mergeOverlapping(items, (m) => buildCluster(pts, m, pr, mapW));
}

/** Single-day pin layout: merges co-located stops and separates nearby stops with anchor dots + leader lines. */
export function layoutDayPins(pts: readonly ScreenPoint[], pr: number, mapW: number, mapH: number): DayPin[] {
  if (!pts.length) return [];

  let groups = unionComponents(pts.length, (i, j) => {
    const [a, b] = [pts[i]!.s, pts[j]!.s];
    const dKm = haversineKm([a.lat, a.lon], [b.lat, b.lon]);
    const px = Math.hypot(pts[i]!.x - pts[j]!.x, pts[i]!.y - pts[j]!.y);
    return dKm <= 0.05 || (dKm <= SAME_VENUE_KM && px < pr * 2 + 8);
  }).map((members) => buildCluster(pts, members, pr, mapW));

  if (groups.length > 6) {
    groups = unionComponents(
      groups.length,
      (i, j) => Math.hypot(groups[i]!.x - groups[j]!.x, groups[i]!.y - groups[j]!.y) < 18,
    ).flatMap((idxs) =>
      idxs.length > 6
        ? [
            buildCluster(
              pts,
              idxs.flatMap((idx) => groups[idx]!.members),
              pr,
              mapW,
            ),
          ]
        : idxs.map((idx) => groups[idx]!),
    );
  }

  const keepOuts = controlKeepOuts(mapW, mapH);
  const [minX, minY] = [pr + 8, pr + 8];
  const [maxX, maxY] = [Math.max(minX, mapW - pr - 8), Math.max(minY, mapH - pr - 8)];
  const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

  const clampPin = (pin: ReturnType<typeof buildCluster>, limitOffset: boolean) => {
    if (limitOffset) {
      const [ox, oy] = [pin.x - pin.anchorX, pin.y - pin.anchorY];
      const od = Math.hypot(ox, oy);
      if (od > 34) [pin.x, pin.y] = [pin.anchorX + (ox * 34) / od, pin.anchorY + (oy * 34) / od];
    }
    [pin.x, pin.y] = [clamp(pin.x, minX, maxX), clamp(pin.y, minY, maxY)];
    const pad = pin.r + 6;
    for (const box of keepOuts) {
      const [L, R, T, B] = [box.x - pad, box.x + box.w + pad, box.y - pad, box.y + box.h + pad];
      if (pin.x <= L || pin.x >= R || pin.y <= T || pin.y >= B) continue;
      const cands = [
        ...(L >= minX ? [{ x: L, y: pin.y }] : []),
        ...(R <= maxX ? [{ x: R, y: pin.y }] : []),
        ...(T >= minY ? [{ x: pin.x, y: T }] : []),
        ...(B <= maxY ? [{ x: pin.x, y: B }] : []),
      ];
      if (cands.length) {
        const best = cands.reduce((a, b) =>
          Math.hypot(b.x - pin.x, b.y - pin.y) < Math.hypot(a.x - pin.x, a.y - pin.y) ? b : a,
        );
        [pin.x, pin.y] = [clamp(best.x, minX, maxX), clamp(best.y, minY, maxY)];
      }
    }
  };

  const pins = groups.map((g) => {
    clampPin(g, false);
    return g;
  });
  const runRepulsion = (iters: number) => {
    for (let it = 0; it < iters; it++) {
      let moved = false;
      for (let i = 0; i < pins.length; i++) {
        for (let j = i + 1; j < pins.length; j++) {
          const [a, b] = [pins[i]!, pins[j]!];
          const [dx, dy] = [b.x - a.x, b.y - a.y];
          const dist = Math.hypot(dx, dy);
          const minDist = a.r + b.r + 6;
          if (dist >= minDist) continue;
          moved = true;
          const angle = ((i + 1) * 2.1 + j * 0.7) % (Math.PI * 2);
          const [ux, uy] = dist > 1e-3 ? [dx / dist, dy / dist] : [Math.cos(angle), Math.sin(angle)];
          const push = (minDist - dist) * 0.55;
          a.x -= ux * push;
          a.y -= uy * push;
          b.x += ux * push;
          b.y += uy * push;
          clampPin(a, true);
          clampPin(b, true);
        }
      }
      if (!moved) break;
    }
  };

  runRepulsion(28);
  let expanded = false;
  for (const pin of pins) {
    const [dx, dy] = [pin.x - pin.anchorX, pin.y - pin.anchorY];
    const od = Math.hypot(dx, dy);
    const gap = pin.r + 6;
    if (od > 1.5 && od < gap) {
      pin.x = pin.anchorX + (dx / od) * gap;
      pin.y = pin.anchorY + (dy / od) * gap;
      clampPin(pin, true);
      expanded = true;
    }
  }
  if (expanded) runRepulsion(16);

  mergeOverlapping(pins, (m) => {
    const merged = buildCluster(pts, m, pr, mapW);
    clampPin(merged, false);
    return merged;
  });

  return pins.map((p) => ({
    ...p,
    displaced: Math.hypot(p.x - p.anchorX, p.y - p.anchorY) > 1.5,
    right: p.x < mapW * 0.62,
  }));
}

/** Keep-out regions for zoom, north arrow, scale bar, and Reset view controls. */
export function controlKeepOuts(mapW: number, mapH: number): Rect[] {
  return [
    { x: 0, y: 0, w: 66, h: 116 },
    { x: Math.max(0, mapW - 56), y: 0, w: 56, h: 66 },
    { x: 0, y: Math.max(0, mapH - 54), w: 120, h: 54 },
    { x: Math.max(0, mapW - 110), y: Math.max(0, mapH - 50), w: 110, h: 50 },
  ];
}

/** Clamps an edge-pointer pill inside the map viewport and clear of corner controls. */
export function clampEdgePointerPosition(rawX: number, rawY: number, half: number, mapW: number, mapH: number) {
  const [halfH, effHalf] = [14, Math.min(half, Math.max(16, (mapW - 12) / 2))];
  let left = Math.max(effHalf + 6, Math.min(mapW - effHalf - 6, rawX));
  let top = Math.max(halfH + 4, Math.min(mapH - halfH - 4, rawY));
  const [zoomBox, northBox, scaleBox, resetBox] = controlKeepOuts(mapW, mapH) as [Rect, Rect, Rect, Rect];
  const hits = (b: Rect) => hitsRect(left - effHalf, top - halfH, effHalf * 2, halfH * 2, b);

  if (hits(northBox)) {
    if (rawX >= mapW - 72) top = Math.min(mapH - halfH - 4, northBox.y + northBox.h + halfH);
    else left = Math.max(effHalf + 6, northBox.x - effHalf);
  }
  if (hits(zoomBox)) {
    if (rawX <= 72) top = Math.min(mapH - halfH - 4, zoomBox.y + zoomBox.h + halfH);
    else left = Math.min(mapW - effHalf - 6, zoomBox.x + zoomBox.w + effHalf);
  }
  if (hits(scaleBox)) {
    if (rawX <= 120) top = Math.max(halfH + 4, scaleBox.y - halfH);
    else left = Math.min(mapW - effHalf - 6, scaleBox.x + scaleBox.w + effHalf);
  }
  if (hits(resetBox)) {
    if (rawX >= mapW - 110) top = Math.max(halfH + 4, resetBox.y - halfH);
    else left = Math.max(effHalf + 6, resetBox.x - effHalf);
  }
  return { left, top };
}

/** Collision-tests stop labels (`right`, `left`, `top`, `bottom`) against controls, pointers, pins, and labels. */
export function placePinLabels(
  shown: readonly ClusteredPin[],
  mapW: number,
  mapH: number,
  pointerBoxes: readonly Rect[],
): PlacedPinLabel[] {
  const placed: Rect[] = [...pointerBoxes, ...controlKeepOuts(mapW, mapH)];
  const circles = shown.map((d) => ({ x: d.x, y: d.y, r: d.r + 3 }));

  return shown.map((d, ix) => {
    const [c, w, h, off] = [circles[ix]!, d.label.length * 6.8 + 10, 18, d.r + 8];
    const sides: LabelSide[] = d.right ? ["right", "left", "top", "bottom"] : ["left", "right", "top", "bottom"];
    for (const side of sides) {
      const bx = side === "right" ? c.x + off : side === "left" ? c.x - off - w : c.x - w / 2;
      const by = side === "top" ? c.y - off - h : side === "bottom" ? c.y + off : c.y - h / 2;
      if (bx < 6 || bx + w > mapW - 6 || by < 6 || by + h > mapH - 6) continue;
      if (placed.some((q) => hitsRect(bx, by, w, h, q))) continue;
      if (circles.some((q) => hitsRect(bx, by, w, h, { x: q.x - q.r, y: q.y - q.r, w: q.r * 2, h: q.r * 2 }))) continue;
      placed.push({ x: bx, y: by, w, h });
      return { visible: true, side };
    }
    return { visible: false, side: d.right ? "right" : "left" };
  });
}

export const computeLabelVisibility = (
  shown: readonly ClusteredPin[],
  mapW: number,
  mapH: number,
  ptrs: readonly Rect[],
) => placePinLabels(shown, mapW, mapH, ptrs).map((p) => p.visible);

/** Splits stops into same-day ground runs (a flight arrival ends the prior run and starts a new one). */
export function buildRouteRuns<T extends { day: string; flight: boolean }>(stops: readonly T[]): T[][] {
  const runs: T[][] = [];
  let run: T[] = [];
  for (const stop of stops) {
    if (stop.flight || (run.length > 0 && run[run.length - 1]!.day !== stop.day)) {
      if (run.length > 1) runs.push(run);
      run = [];
    }
    run.push(stop);
  }
  if (run.length > 1) runs.push(run);
  return runs;
}

function pushChevronIfClear(
  a: { x: number; y: number },
  b: { x: number; y: number },
  t: number,
  pins: ReadonlyArray<{ x: number; y: number; r: number }>,
  keepOuts: readonly Rect[],
  mapW: number,
  mapH: number,
  out: RouteChevron[],
) {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const [x, y] = [a.x + dx * t, a.y + dy * t];
  if (x < 12 || x > mapW - 12 || y < 12 || y > mapH - 12) return;
  if (keepOuts.some((q) => x >= q.x - 6 && x <= q.x + q.w + 6 && y >= q.y - 6 && y <= q.y + q.h + 6)) return;
  if (pins.some((p) => Math.hypot(x - p.x, y - p.y) < p.r + 7)) return;
  out.push({ x, y, angleDeg: (Math.atan2(dy, dx) * 180) / Math.PI });
}

/** Directional chevrons along straight projected route segments (`>= 34 px`). */
export function computeRouteChevrons(
  projectedRuns: ReadonlyArray<ReadonlyArray<{ x: number; y: number }>>,
  pins: ReadonlyArray<{ x: number; y: number; r: number }>,
  mapW: number,
  mapH: number,
): RouteChevron[] {
  const [out, keepOuts] = [[] as RouteChevron[], controlKeepOuts(mapW, mapH)];
  for (const run of projectedRuns) {
    for (let i = 0; i < run.length - 1; i++) {
      const [a, b] = [run[i]!, run[i + 1]!];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (len < MIN_CHEVRON_SEGMENT_PX) continue;
      for (const t of len >= 140 ? [0.34, 0.66] : [0.5]) pushChevronIfClear(a, b, t, pins, keepOuts, mapW, mapH, out);
    }
  }
  return out;
}

/** Directional chevrons sampled by arc length along multi-point leg polylines. */
export function computePolylineChevrons(
  polylines: ReadonlyArray<ReadonlyArray<{ x: number; y: number }>>,
  pins: ReadonlyArray<{ x: number; y: number; r: number }>,
  mapW: number,
  mapH: number,
): RouteChevron[] {
  const [out, keepOuts] = [[] as RouteChevron[], controlKeepOuts(mapW, mapH)];
  for (const pts of polylines) {
    if (pts.length < 2) continue;
    const cum = [0];
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
      total += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y);
      cum.push(total);
    }
    if (total < MIN_CHEVRON_SEGMENT_PX) continue;
    for (const frac of total >= 160 ? [0.34, 0.66] : [0.5]) {
      const target = frac * total;
      let i = 0;
      while (i < pts.length - 2 && cum[i + 1]! < target) i += 1;
      const segLen = cum[i + 1]! - cum[i]!;
      if (segLen > 0.001) {
        const t = Math.max(0, Math.min(1, (target - cum[i]!) / segLen));
        pushChevronIfClear(pts[i]!, pts[i + 1]!, t, pins, keepOuts, mapW, mapH, out);
      }
    }
  }
  return out;
}
