import type { Stop } from "@/features/trips/trip-days";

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

export type Rect = { x: number; y: number; w: number; h: number };

const short = (s: string, n = 22) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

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
  const build = (members: number[]) => {
    const ordered = [...members].sort((a, b) => pts[a]!.s.n - pts[b]!.s.n);
    const together = ordered.map((idx) => pts[idx]!.s);
    const group = together.map((s) => s.n);
    const joined = group.join("·");
    const text =
      group.length > 1 ? (joined.length <= 5 ? joined : `${group[0]}+${group.length - 1}`) : String(group[0]);
    const r = group.length > 1 ? pr + (text.length > 2 ? 7 : 3) : pr;
    const x = ordered.reduce((sum, idx) => sum + pts[idx]!.x, 0) / ordered.length;
    const y = ordered.reduce((sum, idx) => sum + pts[idx]!.y, 0) / ordered.length;
    const label = group.length > 1 ? `Stops ${group.join(", ")}` : short(together[0]!.name);
    return { members: ordered, x, y, together, group, text, r, label, right: x < mapW * 0.62 };
  };

  const clusters = pts.map((_, idx) => build([idx]));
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
    clusters[bestI] = build([...clusters[bestI]!.members, ...clusters[bestJ]!.members]);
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
 * Collision-tests stop labels offset `r + 8 px` from each pin center against corner controls,
 * edge pointers, circles, and previously placed labels so no label ever overlaps its pin or another badge.
 */
export function computeLabelVisibility(
  shown: readonly ClusteredPin[],
  mapW: number,
  mapH: number,
  pointerBoxes: readonly Rect[],
): boolean[] {
  const placed: Rect[] = [...pointerBoxes, ...controlKeepOuts(mapW, mapH)];
  const circles = shown.map((d) => ({ x: d.x, y: d.y, r: d.r + 3 }));

  return shown.map((d, ix) => {
    const c = circles[ix]!;
    const w = d.label.length * 6.8 + 10;
    const h = 18;
    const off = d.r + 8;
    const bx = d.right ? c.x + off : c.x - off - w;
    const by = c.y - h / 2;
    if (bx < 6 || bx + w > mapW - 6 || by < 6 || by + h > mapH - 36) return false;
    let ok = !placed.some((q) => bx < q.x + q.w && bx + w > q.x && by < q.y + q.h && by + h > q.y);
    if (ok) {
      ok = !circles.some((q) => bx < q.x + q.r && bx + w > q.x - q.r && by < q.y + q.r && by + h > q.y - q.r);
    }
    if (ok) placed.push({ x: bx, y: by, w, h });
    return ok;
  });
}
