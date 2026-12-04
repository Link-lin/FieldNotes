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

export type DayPin = ClusteredPin & {
  anchorX: number;
  anchorY: number;
  displaced: boolean;
};

export type LabelSide = "right" | "left" | "top" | "bottom";

export type PlacedPinLabel = {
  visible: boolean;
  side: LabelSide;
};

export type RouteChevron = {
  x: number;
  y: number;
  angleDeg: number;
};

export type Rect = { x: number; y: number; w: number; h: number };

export const SAME_VENUE_KM = 0.15;
const MIN_CHEVRON_SEGMENT_PX = 34;

const short = (s: string, n = 22) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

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
  return { members: ordered, x, y, together, group, text, r, label, right: x < mapW * 0.62 };
}

/** Padding around bounds that clears top-left zoom (up to 44 px coarse tap + 18 px cluster radius), north, scale, and reset controls. */
export function fitPaddingForWidth(width: number): { top: number; right: number; bottom: number; left: number } {
  if (width > 0 && width < 380) {
    return { top: 64, right: 56, bottom: 56, left: 76 };
  }
  return { top: 62, right: 60, bottom: 56, left: 74 };
}

/**
 * Iteratively merges closest screen-space stops until every remaining marker maintains
 * a minimum 4 px edge-to-edge gap (`dist >= rA + rB + 4`), eliminating overlapping pins.
 */
export function clusterPins(pts: readonly ScreenPoint[], pr: number, mapW: number): ClusteredPin[] {
  const clusters = pts.map((_, idx) => buildCluster(pts, [idx], pr, mapW));
  while (clusters.length > 1) {
    let bestI = -1;
    let bestJ = -1;
    let bestDist = Infinity;
    for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        const a = clusters[i]!;
        const b = clusters[j]!;
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        if (dist < a.r + b.r + 4 && dist < bestDist) {
          bestDist = dist;
          bestI = i;
          bestJ = j;
        }
      }
    }
    if (bestI < 0) break;
    clusters[bestI] = buildCluster(pts, [...clusters[bestI]!.members, ...clusters[bestJ]!.members], pr, mapW);
    clusters.splice(bestJ, 1);
  }

  return clusters.map(({ x, y, together, group, text, r, label, right }) => ({
    x,
    y,
    together,
    group,
    text,
    r,
    label,
    right,
  }));
}

/**
 * Single-day pin layout: merges truly co-located stops (`<= 0.05 km`, or `0.05–0.15 km` while
 * overlapping on screen, or > 6 stops packed within 18 px) and gently pushes distinct close stops
 * apart so every stop stays separately numbered with an anchor dot + leader line at its true coordinate.
 */
export function layoutDayPins(pts: readonly ScreenPoint[], pr: number, mapW: number, mapH: number): DayPin[] {
  if (pts.length === 0) return [];

  // 1. Merge truly co-located same-venue stops (<= 0.05 km) unconditionally, and 0.05–0.15 km stops
  //    only while their markers would overlap on screen so street-level zoom separates them.
  const n = pts.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  const unite = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = pts[i]!.s;
      const b = pts[j]!.s;
      const km = haversineKm([a.lat, a.lon], [b.lat, b.lon]);
      const screenDist = Math.hypot(pts[i]!.x - pts[j]!.x, pts[i]!.y - pts[j]!.y);
      if (km <= 0.05 || (km <= SAME_VENUE_KM && screenDist < pr * 2 + 8)) {
        unite(i, j);
      }
    }
  }

  const venueGroups = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    const list = venueGroups.get(root);
    if (list) list.push(i);
    else venueGroups.set(root, [i]);
  }
  let groups = [...venueGroups.values()].map((members) => buildCluster(pts, members, pr, mapW));

  // 2. Only cluster distinct venues if > 6 stops pack within 18 px
  if (groups.length > 6) {
    const gLen = groups.length;
    const gParent = Array.from({ length: gLen }, (_, i) => i);
    const gFind = (i: number): number => (gParent[i] === i ? i : (gParent[i] = gFind(gParent[i]!)));
    for (let i = 0; i < gLen; i++) {
      for (let j = i + 1; j < gLen; j++) {
        if (Math.hypot(groups[i]!.x - groups[j]!.x, groups[i]!.y - groups[j]!.y) < 18) {
          const ra = gFind(i);
          const rb = gFind(j);
          if (ra !== rb) gParent[rb] = ra;
        }
      }
    }
    const dense = new Map<number, number[]>();
    for (let i = 0; i < gLen; i++) {
      const r = gFind(i);
      const list = dense.get(r);
      if (list) list.push(i);
      else dense.set(r, [i]);
    }
    const nextGroups: typeof groups = [];
    for (const idxs of dense.values()) {
      if (idxs.length > 6) {
        nextGroups.push(
          buildCluster(
            pts,
            idxs.flatMap((idx) => groups[idx]!.members),
            pr,
            mapW,
          ),
        );
      } else {
        for (const idx of idxs) nextGroups.push(groups[idx]!);
      }
    }
    groups = nextGroups;
  }

  // 3. Separate distinct close pins deterministically while anchoring true geographic points
  const keepOuts = controlKeepOuts(mapW, mapH);
  const maxOffset = 34;
  const minGap = 6;
  const minX = pr + 8;
  const maxX = Math.max(minX, mapW - pr - 8);
  const minY = pr + 8;
  const maxY = Math.max(minY, mapH - pr - 8);

  type WorkingPin = DayPin & { members: number[] };

  const clampPinToSafeBounds = (pin: WorkingPin, limitOffset: boolean) => {
    if (limitOffset) {
      const ox = pin.x - pin.anchorX;
      const oy = pin.y - pin.anchorY;
      const od = Math.hypot(ox, oy);
      if (od > maxOffset) {
        const scale = maxOffset / od;
        pin.x = pin.anchorX + ox * scale;
        pin.y = pin.anchorY + oy * scale;
      }
    }
    pin.x = Math.max(minX, Math.min(maxX, pin.x));
    pin.y = Math.max(minY, Math.min(maxY, pin.y));

    const pad = pin.r + 6;
    for (const box of keepOuts) {
      const left = box.x - pad;
      const right = box.x + box.w + pad;
      const top = box.y - pad;
      const bottom = box.y + box.h + pad;
      if (pin.x > left && pin.x < right && pin.y > top && pin.y < bottom) {
        const candidates: Array<{ x: number; y: number }> = [];
        if (left >= minX) candidates.push({ x: left, y: pin.y });
        if (right <= maxX) candidates.push({ x: right, y: pin.y });
        if (top >= minY) candidates.push({ x: pin.x, y: top });
        if (bottom <= maxY) candidates.push({ x: pin.x, y: bottom });
        if (candidates.length > 0) {
          let best = candidates[0]!;
          let bestMove = Math.hypot(best.x - pin.x, best.y - pin.y);
          for (let k = 1; k < candidates.length; k++) {
            const c = candidates[k]!;
            const m = Math.hypot(c.x - pin.x, c.y - pin.y);
            if (m < bestMove) {
              best = c;
              bestMove = m;
            }
          }
          pin.x = best.x;
          pin.y = best.y;
        }
      }
    }
    pin.x = Math.max(minX, Math.min(maxX, pin.x));
    pin.y = Math.max(minY, Math.min(maxY, pin.y));
  };

  const pins: WorkingPin[] = groups.map((g) => {
    const p: WorkingPin = {
      members: g.members,
      x: g.x,
      y: g.y,
      anchorX: g.x,
      anchorY: g.y,
      displaced: false,
      together: g.together,
      group: g.group,
      text: g.text,
      r: g.r,
      label: g.label,
      right: g.right,
    };
    clampPinToSafeBounds(p, false);
    return p;
  });

  const runRepulsion = (iterations: number) => {
    for (let iter = 0; iter < iterations; iter++) {
      let moved = false;
      for (let i = 0; i < pins.length; i++) {
        for (let j = i + 1; j < pins.length; j++) {
          const a = pins[i]!;
          const b = pins[j]!;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dist = Math.hypot(dx, dy);
          const minDist = a.r + b.r + minGap;
          if (dist >= minDist) continue;
          moved = true;
          let ux: number;
          let uy: number;
          if (dist > 1e-3) {
            ux = dx / dist;
            uy = dy / dist;
          } else {
            const angle = ((i + 1) * 2.1 + j * 0.7) % (Math.PI * 2);
            ux = Math.cos(angle);
            uy = Math.sin(angle);
          }
          const push = (minDist - dist) * 0.55;
          a.x -= ux * push;
          a.y -= uy * push;
          b.x += ux * push;
          b.y += uy * push;
          clampPinToSafeBounds(a, true);
          clampPinToSafeBounds(b, true);
        }
      }
      if (!moved) break;
    }
  };

  runRepulsion(28);

  // Ensure displaced badges stand at least `r + 6 px` from their own anchor so the 3 px anchor dot stays clearly visible.
  let expandedAny = false;
  for (const pin of pins) {
    const dx = pin.x - pin.anchorX;
    const dy = pin.y - pin.anchorY;
    const od = Math.hypot(dx, dy);
    const minAnchorGap = pin.r + 6;
    if (od > 1.5 && od < minAnchorGap) {
      pin.x = pin.anchorX + (dx / od) * minAnchorGap;
      pin.y = pin.anchorY + (dy / od) * minAnchorGap;
      clampPinToSafeBounds(pin, true);
      expandedAny = true;
    }
  }
  if (expandedAny) runRepulsion(16);

  // 4. Hard invariant check: if >3 dense stops still collide (< rA + rB + 4), iteratively merge closest violating pair.
  while (pins.length > 1) {
    let bestI = -1;
    let bestJ = -1;
    let bestDist = Infinity;
    for (let i = 0; i < pins.length; i++) {
      for (let j = i + 1; j < pins.length; j++) {
        const a = pins[i]!;
        const b = pins[j]!;
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        if (dist < a.r + b.r + 4 && dist < bestDist) {
          bestDist = dist;
          bestI = i;
          bestJ = j;
        }
      }
    }
    if (bestI < 0) break;
    const mergedMembers = [...pins[bestI]!.members, ...pins[bestJ]!.members];
    const cluster = buildCluster(pts, mergedMembers, pr, mapW);
    const merged: WorkingPin = {
      members: cluster.members,
      x: cluster.x,
      y: cluster.y,
      anchorX: cluster.x,
      anchorY: cluster.y,
      displaced: false,
      together: cluster.together,
      group: cluster.group,
      text: cluster.text,
      r: cluster.r,
      label: cluster.label,
      right: cluster.right,
    };
    clampPinToSafeBounds(merged, false);
    pins[bestI] = merged;
    pins.splice(bestJ, 1);
  }

  return pins.map((pin) => ({
    x: pin.x,
    y: pin.y,
    anchorX: pin.anchorX,
    anchorY: pin.anchorY,
    displaced: Math.hypot(pin.x - pin.anchorX, pin.y - pin.anchorY) > 1.5,
    together: pin.together,
    group: pin.group,
    text: pin.text,
    r: pin.r,
    label: pin.label,
    right: pin.x < mapW * 0.62,
  }));
}

/** Keep-out regions for the 4 map corner controls (`+`/`−`, north arrow, scale bar, reset button). */
export function controlKeepOuts(mapW: number, mapH: number): Rect[] {
  return [
    { x: 0, y: 0, w: 66, h: 116 }, // zoom buttons (44 px coarse-tap safe)
    { x: Math.max(0, mapW - 56), y: 0, w: 56, h: 66 }, // north arrow
    { x: 0, y: Math.max(0, mapH - 54), w: 120, h: 54 }, // scale bar
    { x: Math.max(0, mapW - 110), y: Math.max(0, mapH - 50), w: 110, h: 50 }, // Reset view
  ];
}

/** Clamps an edge-pointer pill inside the map viewport and clear of corner controls. */
export function clampEdgePointerPosition(
  rawX: number,
  rawY: number,
  half: number,
  mapW: number,
  mapH: number,
): { left: number; top: number } {
  const halfH = 14;
  const maxHalf = Math.max(16, (mapW - 12) / 2);
  const effectiveHalf = Math.min(half, maxHalf);
  let left = Math.max(effectiveHalf + 6, Math.min(mapW - effectiveHalf - 6, rawX));
  let top = Math.max(halfH + 4, Math.min(mapH - halfH - 4, rawY));

  const intersects = (box: Rect) =>
    left - effectiveHalf < box.x + box.w &&
    left + effectiveHalf > box.x &&
    top - halfH < box.y + box.h &&
    top + halfH > box.y;

  const zoomBox: Rect = { x: 0, y: 0, w: 66, h: 116 };
  const northBox: Rect = { x: Math.max(0, mapW - 56), y: 0, w: 56, h: 66 };
  const scaleBox: Rect = { x: 0, y: Math.max(0, mapH - 54), w: 120, h: 54 };
  const resetBox: Rect = { x: Math.max(0, mapW - 110), y: Math.max(0, mapH - 50), w: 110, h: 50 };

  if (intersects(northBox)) {
    if (rawX >= mapW - 72) top = Math.min(mapH - halfH - 4, northBox.y + northBox.h + halfH);
    else left = Math.max(effectiveHalf + 6, northBox.x - effectiveHalf);
  }
  if (intersects(zoomBox)) {
    if (rawX <= 72) top = Math.min(mapH - halfH - 4, zoomBox.y + zoomBox.h + halfH);
    else left = Math.min(mapW - effectiveHalf - 6, zoomBox.x + zoomBox.w + effectiveHalf);
  }
  if (intersects(scaleBox)) {
    if (rawX <= 120) top = Math.max(halfH + 4, scaleBox.y - halfH);
    else left = Math.min(mapW - effectiveHalf - 6, scaleBox.x + scaleBox.w + effectiveHalf);
  }
  if (intersects(resetBox)) {
    if (rawX >= mapW - 110) top = Math.max(halfH + 4, resetBox.y - halfH);
    else left = Math.max(effectiveHalf + 6, resetBox.x - effectiveHalf);
  }

  return { left, top };
}

/**
 * Collision-tests stop labels offset `r + 8 px` from each pin center (trying right, left, top, and
 * bottom placements) against corner controls, edge pointers, pin circles, and previously placed labels.
 */
export function placePinLabels(
  shown: readonly ClusteredPin[],
  mapW: number,
  mapH: number,
  pointerBoxes: readonly Rect[],
): PlacedPinLabel[] {
  const placed: Rect[] = [...pointerBoxes, ...controlKeepOuts(mapW, mapH)];
  const circles = shown.map((d) => ({ x: d.x, y: d.y, r: d.r + 3 }));

  return shown.map((d, ix) => {
    const c = circles[ix]!;
    const w = d.label.length * 6.8 + 10;
    const h = 18;
    const off = d.r + 8;
    const sides: LabelSide[] = d.right ? ["right", "left", "top", "bottom"] : ["left", "right", "top", "bottom"];

    for (const side of sides) {
      let bx: number;
      let by: number;
      if (side === "right") {
        bx = c.x + off;
        by = c.y - h / 2;
      } else if (side === "left") {
        bx = c.x - off - w;
        by = c.y - h / 2;
      } else if (side === "top") {
        bx = c.x - w / 2;
        by = c.y - off - h;
      } else {
        bx = c.x - w / 2;
        by = c.y + off;
      }

      if (bx < 6 || bx + w > mapW - 6 || by < 6 || by + h > mapH - 6) continue;
      if (placed.some((q) => bx < q.x + q.w && bx + w > q.x && by < q.y + q.h && by + h > q.y)) continue;
      if (circles.some((q) => bx < q.x + q.r && bx + w > q.x - q.r && by < q.y + q.r && by + h > q.y - q.r)) continue;

      placed.push({ x: bx, y: by, w, h });
      return { visible: true, side };
    }

    return { visible: false, side: d.right ? "right" : "left" };
  });
}

export function computeLabelVisibility(
  shown: readonly ClusteredPin[],
  mapW: number,
  mapH: number,
  pointerBoxes: readonly Rect[],
): boolean[] {
  return placePinLabels(shown, mapW, mapH, pointerBoxes).map((p) => p.visible);
}

/**
 * Splits stops into same-day ground runs. A flight arrival ends any prior run and starts a new
 * ground run to subsequent same-day stops, while keeping flight-to-flight legs excluded.
 */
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

/**
 * Computes crisp directional chevrons along visible route segments (`>= 34 px`), avoiding corner
 * controls and displayed pin circles.
 */
export function computeRouteChevrons(
  projectedRuns: ReadonlyArray<ReadonlyArray<{ x: number; y: number }>>,
  pins: ReadonlyArray<{ x: number; y: number; r: number }>,
  mapW: number,
  mapH: number,
): RouteChevron[] {
  const chevrons: RouteChevron[] = [];
  const keepOuts = controlKeepOuts(mapW, mapH);

  for (const run of projectedRuns) {
    for (let i = 0; i < run.length - 1; i++) {
      const a = run[i]!;
      const b = run[i + 1]!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      if (len < MIN_CHEVRON_SEGMENT_PX) continue;

      const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
      const fractions = len >= 140 ? [0.34, 0.66] : [0.5];

      for (const t of fractions) {
        const x = a.x + dx * t;
        const y = a.y + dy * t;
        if (x < 12 || x > mapW - 12 || y < 12 || y > mapH - 12) continue;
        if (keepOuts.some((q) => x >= q.x - 6 && x <= q.x + q.w + 6 && y >= q.y - 6 && y <= q.y + q.h + 6)) {
          continue;
        }
        if (pins.some((p) => Math.hypot(x - p.x, y - p.y) < p.r + 7)) {
          continue;
        }
        chevrons.push({ x, y, angleDeg });
      }
    }
  }

  return chevrons;
}

/**
 * Samples directional chevrons along multi-point screen-projected leg polylines (e.g. street-routed roads),
 * placing chevrons by cumulative arc length while avoiding corner controls and displayed pin circles.
 */
export function computePolylineChevrons(
  polylines: ReadonlyArray<ReadonlyArray<{ x: number; y: number }>>,
  pins: ReadonlyArray<{ x: number; y: number; r: number }>,
  mapW: number,
  mapH: number,
): RouteChevron[] {
  const chevrons: RouteChevron[] = [];
  const keepOuts = controlKeepOuts(mapW, mapH);

  for (const pts of polylines) {
    if (pts.length < 2) continue;
    const cum: number[] = [0];
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]!;
      const b = pts[i]!;
      total += Math.hypot(b.x - a.x, b.y - a.y);
      cum.push(total);
    }
    if (total < MIN_CHEVRON_SEGMENT_PX) continue;

    const fractions = total >= 160 ? [0.34, 0.66] : [0.5];
    for (const frac of fractions) {
      const target = frac * total;
      let segIdx = 0;
      while (segIdx < pts.length - 2 && cum[segIdx + 1]! < target) segIdx += 1;
      const a = pts[segIdx]!;
      const b = pts[segIdx + 1]!;
      const segStart = cum[segIdx]!;
      const segLen = cum[segIdx + 1]! - segStart;
      if (segLen <= 0.001) continue;
      const t = Math.max(0, Math.min(1, (target - segStart) / segLen));
      const x = a.x + (b.x - a.x) * t;
      const y = a.y + (b.y - a.y) * t;
      if (x < 12 || x > mapW - 12 || y < 12 || y > mapH - 12) continue;
      if (keepOuts.some((q) => x >= q.x - 6 && x <= q.x + q.w + 6 && y >= q.y - 6 && y <= q.y + q.h + 6)) {
        continue;
      }
      if (pins.some((p) => Math.hypot(x - p.x, y - p.y) < p.r + 7)) {
        continue;
      }
      const angleDeg = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
      chevrons.push({ x, y, angleDeg });
    }
  }

  return chevrons;
}
