"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { cx as cn } from "@/lib/cx";
import { focusSoon, prefersReducedMotion } from "@/lib/dom";
import { haversineKm } from "@/shared/map-links";
import type { Stop } from "@/features/trips/trip-days";
import type { MapFocus, MapFocusStore } from "../map-focus";
import {
  AwayPointers,
  buildAwayPointers,
  ClusterPopover,
  MapControls,
  MapEmptyState,
  pickScaleLength,
  pinMeta,
  useDismissOpenCluster,
} from "../MapChrome";
import { buildRouteRuns, clusterPins, hitsRect } from "../VectorDayMap/pin-layout";
import { clampView, fitView, H0, PAD, relaxView, viewOnDay, viewOnStop, W0, type Framing, type View } from "./camera";
import { createCameraDirector, FRAMED, type CameraDirector } from "./camera-director";
import { cityRankLimit, closestPlacesKm, framedStops, homeSpans, project, projectionFor } from "./framing";
import { MAP_CITIES, outlinePaths, outlineProjection } from "./geography";
import styles from "./DayMap.module.css";

const [EVENT_SPAN_KM, LOOK_MIN_KM, MANUAL_MIN_KM, SAME_VENUE_KM] = [20, 6, 1, 0.15];
const HOME: View = { x: 0, y: 0, w: W0, h: H0 };
const u = (n: number) => Math.round(n * 1e4) / 1e4;

/** Outline day map (MAP-3 to MAP-5) with bundled coastlines, borders, city labels, and camera director. */
export function DayMap({ stops, focus, onPin }: { stops: Stop[]; focus: MapFocusStore; onPin: (id: string) => void }) {
  const uid = useId();
  const [gridId, dotsId, wavesId] = [`${uid}-grid`, `${uid}-dots`, `${uid}-waves`];
  const svg = useRef<SVGSVGElement>(null);
  const [vb, setVb] = useState<View>(HOME);
  const vbRef = useRef(vb);
  useLayoutEffect(() => {
    vbRef.current = vb;
  }, [vb]);
  const director = useRef<CameraDirector | null>(null);
  const resolveRef = useRef<(f: MapFocus, now: View) => View | typeof FRAMED | null>(() => null);
  const relaxRef = useRef<(shown: View) => View>((shown) => shown);
  const focused = useSyncExternalStore(focus.subscribe, focus.get, () => null);
  const litId = focused?.kind === "event" ? focused.id : null;
  const [screenW, setScreenW] = useState(0);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number; id: number; moved: boolean } | null>(null);
  const ptrs = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ d: number; w: number } | null>(null);
  const moved = useRef(false);
  const [openLead, setOpenLead] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setScreenW(el.getBoundingClientRect().width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [stops.length]);

  const fit = useMemo(() => {
    const core = framedStops(stops);
    const proj = projectionFor(stops, core);
    const points = core.map((i) => project(proj, stops[i]!.lon, stops[i]!.lat));
    const towns = points.length ? MAP_CITIES.map(([, lon, lat]) => project(proj, lon, lat)) : [];
    const spans = points.length
      ? homeSpans(
          points,
          towns,
          { width: W0, innerX: W0 - 2 * PAD - 40, innerY: H0 - 2 * PAD, aspect: H0 / W0 },
          closestPlacesKm(stops, core),
        )
      : { cx: 0, cy: 0, spanX: 1, spanY: 1 };
    return { core, proj, ...spans };
  }, [stops]);
  const { medianLon: med, kx } = fit.proj;
  const sc = Math.min((W0 - 2 * PAD - 40) / Math.max(fit.spanX, 1e-9), (H0 - 2 * PAD) / Math.max(fit.spanY, 1e-9));
  const projection = useMemo(
    () =>
      outlineProjection({
        medianLon: med,
        horizontalScale: kx,
        fitScale: sc,
        centerX: fit.cx,
        centerY: fit.cy,
        width: W0,
        height: H0,
      }),
    [med, kx, sc, fit.cx, fit.cy],
  );
  const outline = useMemo(
    () => (stops.length ? outlinePaths(projection) : { land: "", borders: "" }),
    [projection, stops.length],
  );
  const nearbyCities = useMemo(
    () =>
      stops.length
        ? MAP_CITIES.flatMap(([name, lon, lat, rank]) => {
            const at = projection([lon, lat]);
            return at ? [{ name, rank, x: at[0], y: at[1] }] : [];
          })
        : [],
    [projection, stops.length],
  );
  const all = stops.map((s) => {
    const at = projection([s.lon, s.lat]);
    return { s, x: at?.[0] ?? W0 / 2, y: at?.[1] ?? H0 / 2 };
  });
  const reachable = (q: { x: number; y: number }) =>
    q.x >= -W0 * 0.5 && q.x <= W0 * 1.5 && q.y >= -H0 * 0.5 && q.y <= H0 * 1.5;
  const [pts, away, pr, z] = [
    all.filter(reachable),
    all.filter((q) => !reachable(q)),
    stops.length > 5 ? 11 : 14,
    W0 / vb.w,
  ];
  const unitsPerKm = sc / 111.32;
  const [span, minW] = [EVENT_SPAN_KM * unitsPerKm, Math.min(W0 / 4, MANUAL_MIN_KM * unitsPerKm)];
  const lookMin = Math.min(W0, Math.max(minW, LOOK_MIN_KM * unitsPerKm));
  const [mapW, k] = [screenW || W0, (screenW || W0) / W0];
  const mapH = mapW * (H0 / W0);
  const toScreen = (q: { x: number; y: number }) => ({
    x: ((q.x - vb.x) / vb.w) * mapW,
    y: ((q.y - vb.y) / vb.h) * mapH,
  });
  const posById = new Map(pts.map((p) => [p.s.id, { x: p.x, y: p.y }]));

  const shown = clusterPins(
    pts.map((p) => ({ s: p.s, ...toScreen(p) })),
    pr,
    mapW,
  ).map((c) => ({
    ...c,
    pos: posById.get(c.together[0]!.id)!,
    right: posById.get(c.together[0]!.id)!.x < W0 * 0.62,
  }));

  const pointers = buildAwayPointers(
    away.map((q) => ({ s: q.s, ...toScreen(q) })),
    pts,
    mapW,
    mapH,
  );

  const placed = pointers.map((ptr) => ({ x: ptr.left - ptr.half, y: ptr.top - 12, w: ptr.half * 2, h: 24 }));
  const circles = shown.map((d) => ({ x: d.x, y: d.y, r: (d.r + 2) * k }));
  const labelOn = shown.map((d, ix) => {
    const [c, w, h, off] = [circles[ix]!, d.label.length * 6.8 * k, 16 * k, (d.r + 6) * k];
    const [bx, by] = [d.right ? c.x + off : c.x - off - w, c.y - 8 * k];
    const ok =
      !placed.some((q) => hitsRect(bx, by, w, h, q)) &&
      !circles.some(
        (q, j) => j !== ix && hitsRect(bx, by, w, h, { x: q.x - q.r, y: q.y - q.r, w: q.r * 2, h: q.r * 2 }),
      );
    if (ok) placed.push({ x: bx, y: by, w, h });
    return ok;
  });

  const open = shown.find((d) => d.together[0]!.id === openLead && d.group.length > 1) ?? null;
  useDismissOpenCluster(openLead, list, setOpenLead);

  const closeList = (refocus: boolean) => {
    const leadId = openLead;
    setOpenLead(null);
    if (refocus && leadId)
      focusSoon(() => svg.current?.querySelector<SVGGElement>(`[data-pin="${CSS.escape(leadId)}"]`));
  };

  function activate(d: (typeof shown)[number]) {
    const leadId = d.together[0]!.id;
    if (d.group.length < 2) return onPin(leadId);
    const members = d.together.flatMap((s) => pts.filter((q) => q.s.id === s.id));
    if (members.some((a) => members.some((b) => haversineKm([a.s.lat, a.s.lon], [b.s.lat, b.s.lon]) > SAME_VENUE_KM))) {
      setOpenLead(null);
      return director.current?.glide(clampView(fitView(members, minW)));
    }
    const opening = openLead !== leadId;
    setOpenLead(opening ? leadId : null);
    if (opening) focusSoon(() => list.current?.querySelector<HTMLButtonElement>("button"));
  }

  const cityLabels: Array<{ name: string; x: number; y: number }> = [];
  const [labelBoxes, rankLimit] = [[...placed], cityRankLimit(vb.w / unitsPerKm)];
  for (const city of nearbyCities) {
    if (city.rank > rankLimit) continue;
    const { x, y } = toScreen(city);
    if (x < 12 * k || x > mapW - 12 * k || y < 12 * k || y > mapH - 12 * k) continue;
    const box = { x: x + 5 * k, y: y - 11 * k, w: (city.name.length * 5.8 + 4) * k, h: 13 * k };
    if (
      circles.some((c) =>
        hitsRect(box.x, box.y, box.w, box.h, {
          x: c.x - c.r - 5 * k,
          y: c.y - c.r - 5 * k,
          w: (c.r + 5 * k) * 2,
          h: (c.r + 5 * k) * 2,
        }),
      )
    )
      continue;
    if (labelBoxes.some((b) => hitsRect(box.x, box.y, box.w, box.h, b))) continue;
    labelBoxes.push(box);
    cityLabels.push({ name: city.name, x: city.x, y: city.y });
    if (cityLabels.length >= 10) break;
  }

  const mpx = ((111320 / sc) * vb.w) / mapW;
  const pick = pickScaleLength(mpx);

  function zoomTo(ux: number, uy: number, nw: number): boolean {
    const w = Math.max(minW, Math.min(W0 * 2, nw));
    if (Math.abs(w - vb.w) < vb.w * 1e-4) return false;
    const h = (w * H0) / W0;
    director.current?.takeOver();
    setOpenLead(null);
    setVb(clampView({ x: ux - ((ux - vb.x) * w) / vb.w, y: uy - ((uy - vb.y) * h) / vb.h, w, h }));
    return true;
  }
  function toUser(clientX: number, clientY: number): [number, number] {
    const r = svg.current!.getBoundingClientRect();
    return [vb.x + ((clientX - r.left) / r.width) * vb.w, vb.y + ((clientY - r.top) / r.height) * vb.h];
  }

  useLayoutEffect(() => {
    resolveRef.current = (f, now) => {
      if (!pts.length) return null;
      const framing: Framing = { home: HOME, span, floor: lookMin, pixels: mapW };
      if (f.kind === "event") {
        const at = pts.find((q) => q.s.id === f.id);
        return !at
          ? away.some((q) => q.s.id === f.id)
            ? FRAMED
            : null
          : (viewOnStop(
              at,
              now,
              framing,
              pts.filter((q) => q !== at),
            ) ?? FRAMED);
      }
      const day = pts.filter((q) => q.s.day === f.day);
      return day.length
        ? (viewOnDay(day, now, framing) ?? FRAMED)
        : away.some((q) => q.s.day === f.day)
          ? FRAMED
          : null;
    };
    relaxRef.current = (s) => (pts.length ? relaxView(s, HOME) : s);
  });

  useEffect(() => {
    const d = createCameraDirector({
      clock: {
        now: () => performance.now(),
        setTimeout: (fn, ms) => window.setTimeout(fn, ms),
        clearTimeout: (id) => window.clearTimeout(id as number),
        requestFrame: (fn) => requestAnimationFrame(fn),
        cancelFrame: (id) => cancelAnimationFrame(id as number),
      },
      view: () => vbRef.current,
      show: (v) =>
        flushSync(() => {
          setOpenLead(null);
          setVb(clampView(v));
        }),
      resolve: (f, now) => resolveRef.current(f, now),
      relax: (s) => relaxRef.current(s),
      instant: prefersReducedMotion,
      visible: () => {
        const r = svg.current?.getBoundingClientRect();
        return !!r && r.width > 0 && r.bottom > 0 && r.top < window.innerHeight;
      },
    });
    director.current = d;
    const unsub = focus.subscribe(() => d.point(focus.get()));
    return () => {
      unsub();
      d.dispose();
      director.current = null;
    };
  }, [focus]);

  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const [ux, uy] = toUser(e.clientX, e.clientY);
      const dy = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
      if (zoomTo(ux, uy, vb.w * Math.exp(dy * (e.ctrlKey ? 0.01 : 0.0018)))) e.preventDefault();
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  });

  function onDown(e: React.PointerEvent) {
    director.current?.takeOver();
    ptrs.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (ptrs.current.size === 2) {
      const [a, b] = [...ptrs.current.values()] as [{ x: number; y: number }, { x: number; y: number }];
      pinch.current = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, w: vb.w };
      drag.current = null;
    } else {
      drag.current = { x: e.clientX, y: e.clientY, vx: vb.x, vy: vb.y, id: e.pointerId, moved: false };
      moved.current = false;
    }
  }
  function onMove(e: React.PointerEvent) {
    if (ptrs.current.has(e.pointerId)) ptrs.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch.current && ptrs.current.size === 2) {
      const [a, b] = [...ptrs.current.values()] as [{ x: number; y: number }, { x: number; y: number }];
      const [ux, uy] = toUser((a.x + b.x) / 2, (a.y + b.y) / 2);
      zoomTo(ux, uy, (pinch.current.w * pinch.current.d) / (Math.hypot(a.x - b.x, a.y - b.y) || 1));
      moved.current = true;
      return;
    }
    const d = drag.current;
    if (!d) return;
    const [dx, dy] = [e.clientX - d.x, e.clientY - d.y];
    if (!d.moved && Math.abs(dx) + Math.abs(dy) > 4) {
      d.moved = moved.current = true;
      svg.current?.setPointerCapture(d.id);
    }
    if (d.moved) {
      const r = svg.current!.getBoundingClientRect();
      setOpenLead(null);
      setVb(clampView({ ...vb, x: d.vx - (dx / r.width) * vb.w, y: d.vy - (dy / r.height) * vb.h }));
    }
  }
  function onUp(e: React.PointerEvent) {
    ptrs.current.delete(e.pointerId);
    if (ptrs.current.size < 2) pinch.current = null;
    if (!ptrs.current.size) drag.current = null;
  }

  if (!stops.length) return <MapEmptyState className={styles.empty} />;

  const runs = buildRouteRuns(pts.map((p) => ({ ...p.s, x: p.x, y: p.y })));

  return (
    <div
      className={styles.wrap}
      onPointerEnter={() => director.current?.hold()}
      onPointerLeave={() => director.current?.release()}
    >
      <svg
        ref={svg}
        className={styles.map}
        viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`}
        role="group"
        aria-label="Outline map with coastlines, country borders, cities and the stops in order. Use the plus and minus buttons, the mouse wheel or a pinch to zoom, and drag to move."
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onClickCapture={(e) => {
          if (moved.current) {
            e.stopPropagation();
            e.preventDefault();
            moved.current = false;
          }
        }}
      >
        <defs>
          <pattern className={styles.grid} id={gridId} width="40" height="40" patternUnits="userSpaceOnUse">
            <path d="M40 0H0V40" />
          </pattern>
          <pattern id={dotsId} width="8" height="8" patternUnits="userSpaceOnUse" patternTransform={`scale(${1 / z})`}>
            <circle className={styles.dotPattern} cx="4" cy="4" r="1.2" />
          </pattern>
          <pattern
            id={wavesId}
            width="34"
            height="18"
            patternUnits="userSpaceOnUse"
            patternTransform={`scale(${1 / z})`}
          >
            <path className={styles.wavePattern} d="M3 10q7-4.5 14 0t14 0" />
          </pattern>
        </defs>
        <rect className={styles.landGround} x={vb.x} y={vb.y} width={vb.w} height={vb.h} />
        <rect className={styles.landDots} x={vb.x} y={vb.y} width={vb.w} height={vb.h} fill={`url(#${dotsId})`} />
        <path className={styles.landCoastOuter} d={outline.land} />
        <path className={styles.landCoastGap} d={outline.land} />
        <path className={styles.land} d={outline.land} />
        <path className={styles.landWaves} d={outline.land} fill={`url(#${wavesId})`} />
        {z < 16 ? (
          <rect className={styles.gridLayer} x={-2000} y={-2000} width={4400} height={4340} fill={`url(#${gridId})`} />
        ) : null}
        <path className={styles.borders} d={outline.borders} />
        {runs.map((r, i) => {
          const ptsStr = r.map((p) => `${u(p.x)},${u(p.y)}`).join(" ");
          return (
            <g key={i}>
              <polyline className={styles.routeUnder} points={ptsStr} />
              <polyline className={styles.route} points={ptsStr} />
            </g>
          );
        })}
        {cityLabels.map((c) => (
          <g
            key={`${c.name}-${c.x}-${c.y}`}
            className={styles.city}
            transform={`translate(${u(c.x)} ${u(c.y)}) scale(${1 / z})`}
            aria-hidden="true"
          >
            <circle r={2} />
            <text x={5} y={-3}>
              {c.name}
            </text>
          </g>
        ))}
        {shown.map((d, ix) => {
          const { lead, alsoIds, label } = pinMeta(d);
          return (
            <g
              key={lead.id}
              className={styles.pin}
              data-hl={lead.id}
              data-hl-also={alsoIds}
              data-lit={litId !== null && d.together.some((s) => s.id === litId) ? "" : undefined}
              transform={`translate(${u(d.pos.x)} ${u(d.pos.y)}) scale(${1 / z})`}
              data-pin={lead.id}
              tabIndex={0}
              role="button"
              aria-label={label}
              aria-haspopup={d.group.length > 1 ? "dialog" : undefined}
              aria-expanded={d.group.length > 1 ? openLead === lead.id : undefined}
              onClick={() => activate(d)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  activate(d);
                }
              }}
            >
              <circle className={cn(styles.dot, lead.need && styles.need)} r={d.r} />
              <text className={styles.pinNum} style={{ fontSize: d.text.length > 2 ? 10 : pr > 12 ? 13 : 11 }}>
                {d.text}
              </text>
              {labelOn[ix] ? (
                <text
                  className={styles.pinLabel}
                  x={d.right ? d.r + 6 : -(d.r + 6)}
                  y={4}
                  textAnchor={d.right ? "start" : "end"}
                >
                  {d.label}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
      {open ? (
        <ClusterPopover
          open={open}
          left={Math.max(8, Math.min(open.x + (open.r + 8) * k, mapW - 288))}
          top={Math.max(8, open.y - 18)}
          heading={`Same place · ${open.group.length} stops`}
          listRef={list}
          styles={styles}
          onCloseList={closeList}
          onClearOpen={() => setOpenLead(null)}
          onPin={onPin}
        />
      ) : null}
      {screenW > 0 ? <AwayPointers pointers={pointers} styles={styles} onPin={onPin} /> : null}
      <MapControls
        styles={styles}
        disableZoomIn={vb.w < minW * 1.01}
        disableZoomOut={z < 0.51}
        onZoomIn={() => zoomTo(vb.x + vb.w / 2, vb.y + vb.h / 2, vb.w / 1.5)}
        onZoomOut={() => zoomTo(vb.x + vb.w / 2, vb.y + vb.h / 2, vb.w * 1.5)}
        scaleMeters={pick}
        mpx={mpx}
        showReset={Math.abs(z - 1) > 0.02}
        onReset={() => director.current?.glide(HOME)}
      />
    </div>
  );
}
