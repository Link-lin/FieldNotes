"use client";

import { useEffect, useRef, useState } from "react";
import { geoOrthographic } from "d3-geo";
import { useTheme } from "@/components/layout/ThemeProvider/ThemeProvider";
import type { TripSummaryDTO } from "@/shared/dto";
import { cx } from "@/lib/cx";
import {
  createGlobeCache,
  drawGlobe,
  groupsOf,
  invalidateGlobeBaseCache,
  type GlobeCache,
  type GlobeColors,
  type GlobeView,
  type Pin,
} from "./drawGlobe";
import { initialGlobeRotation, rotationForPoint } from "./globe-layout";
import { clampLat, clampZoom, glide, type Motion } from "./globe-motion";
import { GlobeCallout } from "./GlobeCallout/GlobeCallout";
import { GlobeControls } from "./GlobeControls/GlobeControls";
import styles from "./Globe.module.css";

type Props = {
  trips: TripSummaryDTO[];
  selectedId: string | null;
  focusKey: number;
  onSelect: (id: string | null, fromGlobe: boolean) => void;
  /** Placement from the page layout. */
  className?: string;
  /** Whether a floating StatusCard overlaps the top-left corner on wide viewports. */
  hasStatus?: boolean;
  /** Status card trip id so the globe opens centred on it when it has a point (atlas-v1). */
  initialTripId?: string | null;
};

function readGlobeColors(): GlobeColors {
  const cs = getComputedStyle(document.documentElement);
  const v = (name: string) => cs.getPropertyValue(name).trim();
  return {
    oceanA: v("--globe-ocean-a"),
    oceanB: v("--globe-ocean-b"),
    land: v("--globe-land"),
    landStyle: v("--globe-land-style"),
    landAccent: v("--globe-land-accent"),
    landLine: v("--globe-line"),
    grid: v("--globe-grid"),
    markerStyle: v("--globe-marker-style"),
    markerUpcoming: v("--globe-marker-upcoming"),
    markerOngoing: v("--globe-marker-ongoing"),
    markerPast: v("--globe-marker-past"),
    markerPastFill: v("--globe-marker-past-fill"),
    markerOutline: v("--globe-marker-outline"),
    ink: v("--ink"),
    ink3: v("--ink-3"),
    surface: v("--surface"),
    surfaceRaised: v("--surface-raised"),
    accent: v("--accent"),
    fontBody: v("--font-body"),
    fontData: v("--font-data"),
  };
}

/**
 * Dashboard globe (ATLAS-1, ATLAS-6): bundled Natural Earth land on a canvas, one marker per
 * located trip, status by shape. The trip list is the complete alternative.
 */
export function Globe({
  trips,
  selectedId,
  focusKey,
  onSelect,
  className,
  hasStatus = false,
  initialTripId = null,
}: Props) {
  const wrap = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const callout = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const [hintGone, setHintGone] = useState(false);
  const initialHome = initialGlobeRotation(trips, initialTripId);
  const homeRef = useRef<[number, number]>(initialHome);
  const state = useRef<GlobeView & Motion & { lastAct: number; anim: number; intro: boolean; lastFrame: number }>({
    rot: [initialHome[0] + 90, clampLat(initialHome[1] + 14)],
    zoom: 0.8,
    target: 0.8,
    vel: [0, 0],
    lastFrame: 0,
    w: 0,
    h: 0,
    sx: 0,
    sy: 0,
    sw: 0,
    sh: 0,
    dpr: 1,
    pulse: 0,
    lastAct: 0,
    anim: 0,
    intro: true,
  });
  const data = useRef({ trips, selectedId, groups: groupsOf(trips) });
  const pins = useRef<Pin[]>([]);
  const cacheRef = useRef<GlobeCache | null>(null);
  const getCache = () => (cacheRef.current ??= createGlobeCache());
  const reduce = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const { theme } = useTheme();
  const colorsRef = useRef<GlobeColors | null>(null);
  const drawRef = useRef<() => void>(() => {});
  const scheduleThemeRedrawRef = useRef<() => void>(() => {});
  const wakeRef = useRef<() => void>(() => {});
  const onSelectRef = useRef(onSelect);

  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext("2d");
    if (!el || !ctx) {
      setFailed(true);
      return;
    }
    const s = state.current;
    colorsRef.current = readGlobeColors();
    const projection = geoOrthographic().clipAngle(90).precision(0.3);

    function layout() {
      const r = el!.getBoundingClientRect();
      s.dpr = Math.min(window.devicePixelRatio || 1, 2);
      s.w = r.width;
      s.h = r.height;
      const cw = Math.round(r.width * s.dpr);
      const ch = Math.round(r.height * s.dpr);
      if (el!.width !== cw) el!.width = cw;
      if (el!.height !== ch) el!.height = ch;
      // The globe is centred in the stage, which matches the globe container.
      const st = stage.current?.getBoundingClientRect();
      s.sx = st ? st.left - r.left : 0;
      s.sy = st ? st.top - r.top : 0;
      s.sw = st?.width || r.width;
      s.sh = st?.height || r.height;
      // Reserve the floating StatusCard's area on desktop (>= 1061 px) so labels & country names stay clear of it.
      const statusEl = wrap.current?.parentElement?.querySelector<HTMLElement>("[data-status-card]");
      if (statusEl && getComputedStyle(statusEl).position === "absolute") {
        const cr = statusEl.getBoundingClientRect();
        s.cardKeepOut = [cr.left - r.left - 8, cr.top - r.top - 8, cr.width + 16, cr.height + 16];
      } else {
        s.cardKeepOut = null;
      }
    }

    function draw() {
      const colors = colorsRef.current ?? (colorsRef.current = readGlobeColors());
      const out = drawGlobe(
        ctx!,
        projection,
        s,
        data.current.groups,
        data.current.selectedId,
        colors,
        reduce,
        getCache(),
      );
      pins.current = out;
      // Keep the callout next to the selected marker, inside the stage.
      const c = callout.current;
      const selPin = out.find((p) => p.g.trips.some((t) => t.id === data.current.selectedId));
      if (!c) return;
      if (!selPin) {
        c.style.visibility = "hidden";
        return;
      }
      c.style.visibility = "visible";
      const pw = c.offsetWidth;
      const ph = c.offsetHeight;
      let x = selPin.x + 24;
      if (x + pw > s.w - 8) x = selPin.x - pw - 24;
      c.style.left = `${Math.max(s.sx + 8, Math.min(s.w - pw - 8, x))}px`;
      c.style.top = `${Math.max(8, Math.min(s.h - ph - 8, selPin.y - ph / 2))}px`;
    }
    drawRef.current = draw;

    let frame = 0;
    let idleDrawn = false;
    const ensureLoop = () => {
      if (reduce || frame) return;
      idleDrawn = false;
      s.lastFrame = 0;
      frame = requestAnimationFrame(loop);
    };
    wakeRef.current = ensureLoop;

    const touch = () => {
      s.lastAct = performance.now();
      s.intro = false;
      setHintGone(true);
      ensureLoop();
    };
    // Track active pointers so single-finger drags turn the globe and two-finger pinches zoom it.
    const activePointers = new Map<number, { x: number; y: number }>();
    let drag: {
      pointerId: number;
      x: number;
      y: number;
      rot: [number, number];
      moved: boolean;
      lx: number;
      ly: number;
      lt: number;
      v: [number, number];
    } | null = null;
    let pinch: { dist0: number; zoom0: number } | null = null;

    const pointerDistance = () => {
      const pts = [...activePointers.values()];
      if (pts.length < 2) return 0;
      return Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y);
    };

    const onDown = (e: PointerEvent) => {
      touch();
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic pointerdown forwarded during a theme crossfade has no native pointer capture;
        // window pointermove/pointerup listeners still track the drag cleanly.
      }
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      s.vel = [0, 0];
      cancelAnimationFrame(s.anim);
      if (activePointers.size >= 2) {
        drag = null;
        const dist0 = pointerDistance();
        if (dist0 > 0) pinch = { dist0, zoom0: s.zoom };
        return;
      }
      pinch = null;
      drag = {
        pointerId: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        rot: [...s.rot] as [number, number],
        moved: false,
        lx: e.clientX,
        ly: e.clientY,
        lt: performance.now(),
        v: [0, 0],
      };
    };
    const onMove = (e: PointerEvent) => {
      if (activePointers.has(e.pointerId)) {
        activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }
      if (pinch && activePointers.size >= 2) {
        s.lastAct = performance.now();
        const dist = pointerDistance();
        if (dist > 0) {
          const next = clampZoom(pinch.zoom0 * (dist / pinch.dist0));
          s.zoom = s.target = next;
          s.vel = [0, 0];
          draw();
        }
        return;
      }
      if (!drag || drag.pointerId !== e.pointerId) return;
      s.lastAct = performance.now();
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
      const k = 60 / (Math.min(s.sw, s.sh) * 0.43 * s.zoom);
      s.rot = [drag.rot[0] + dx * k, clampLat(drag.rot[1] - dy * k)];
      const t = performance.now();
      const step = Math.max(1, t - drag.lt);
      const inst: [number, number] = [((e.clientX - drag.lx) * k) / step, (-(e.clientY - drag.ly) * k) / step];
      drag.v = [drag.v[0] * 0.5 + inst[0] * 0.5, drag.v[1] * 0.5 + inst[1] * 0.5];
      [drag.lx, drag.ly, drag.lt] = [e.clientX, e.clientY, t];
      draw();
    };
    const onUp = (e: PointerEvent) => {
      activePointers.delete(e.pointerId);
      if (pinch) {
        if (activePointers.size < 2) {
          pinch = null;
          // If one finger remains on the globe, resume dragging smoothly without firing a click.
          const rem = activePointers.entries().next().value as [number, { x: number; y: number }] | undefined;
          if (rem) {
            drag = {
              pointerId: rem[0],
              x: rem[1].x,
              y: rem[1].y,
              rot: [...s.rot] as [number, number],
              moved: true,
              lx: rem[1].x,
              ly: rem[1].y,
              lt: performance.now(),
              v: [0, 0],
            };
          }
        }
        return;
      }
      if (!drag || drag.pointerId !== e.pointerId) return;
      const click = !drag.moved;
      // A release while still moving keeps the globe turning; a pause before release doesn't.
      if (drag.moved && !reduce && performance.now() - drag.lt < 80) s.vel = drag.v;
      drag = null;
      if (!click) return;
      const r = el.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      let best: (typeof pins.current)[number] | null = null;
      let bd = 22;
      for (const p of pins.current) {
        const d = Math.hypot(p.x - x, p.y - y);
        if (d < bd) {
          bd = d;
          best = p;
        }
      }
      onSelectRef.current(best ? best.g.trips[0]!.id : null, true);
    };
    const onCancel = (e: PointerEvent) => {
      activePointers.delete(e.pointerId);
      if (activePointers.size < 2) pinch = null;
      if (drag && drag.pointerId === e.pointerId) drag = null;
    };
    const onWheel = (e: WheelEvent) => {
      touch();
      const dy = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
      const next = clampZoom(s.target * Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0018)));
      if (next === s.target) return; // let the page scroll at the limits
      e.preventDefault();
      s.target = next; // the frame loop glides toward it
      if (reduce) s.zoom = next;
      draw();
    };
    const onKey = (e: KeyboardEvent) => {
      const k = e.key;
      let used = true;
      if (k === "ArrowLeft") s.rot = [s.rot[0] + 10, s.rot[1]];
      else if (k === "ArrowRight") s.rot = [s.rot[0] - 10, s.rot[1]];
      else if (k === "ArrowUp") s.rot = [s.rot[0], Math.max(-80, s.rot[1] - 8)];
      else if (k === "ArrowDown") s.rot = [s.rot[0], Math.min(80, s.rot[1] + 8)];
      else if (k === "+" || k === "=") s.target = clampZoom(s.target * 1.2);
      else if (k === "-") s.target = clampZoom(s.target / 1.2);
      else if (k === "0") {
        s.rot = [...homeRef.current];
        s.vel = [0, 0];
        s.target = 1;
      } else used = false;
      if (used) {
        e.preventDefault();
        touch();
        if (reduce) s.zoom = s.target;
        draw();
      }
    };
    el.addEventListener("pointerdown", onDown);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("keydown", onKey);
    let pendingRedraw = 0;
    let pendingRedraw2 = 0;
    let deferNext = false;
    const cancelPendingRedraw = () => {
      deferNext = false;
      if (pendingRedraw) {
        cancelAnimationFrame(pendingRedraw);
        pendingRedraw = 0;
      }
      if (pendingRedraw2) {
        cancelAnimationFrame(pendingRedraw2);
        pendingRedraw2 = 0;
      }
    };
    const runLayoutAndDraw = () => {
      layout();
      colorsRef.current = readGlobeColors();
      draw();
    };
    const scheduleLayoutAndDraw = (deferFrame = false) => {
      if (deferFrame) deferNext = true;
      if (pendingRedraw || pendingRedraw2) return;
      pendingRedraw = requestAnimationFrame(() => {
        pendingRedraw = 0;
        const shouldDefer = deferNext && !reduce;
        deferNext = false;
        if (shouldDefer) {
          // Defer a theme-switch 2x base redraw past the View Transition's capture/upload frame
          // so the crossfade stays <= 50 ms even on cold theme switches.
          pendingRedraw2 = requestAnimationFrame(() => {
            pendingRedraw2 = 0;
            runLayoutAndDraw();
          });
        } else {
          runLayoutAndDraw();
        }
      });
    };
    scheduleThemeRedrawRef.current = () => scheduleLayoutAndDraw(true);

    const ro = new ResizeObserver(() => scheduleLayoutAndDraw(false));
    ro.observe(wrap.current!);
    if (stage.current) ro.observe(stage.current);
    const statusCardEl = wrap.current?.parentElement?.querySelector<HTMLElement>("[data-status-card]");
    if (statusCardEl) ro.observe(statusCardEl);
    layout();

    // Repaint country names once web fonts finish loading (important under reduced motion or after intro).
    let unmounted = false;
    if (document.fonts && document.fonts.status !== "loaded") {
      void document.fonts.ready.then(() => {
        if (unmounted) return;
        invalidateGlobeBaseCache(getCache());
        colorsRef.current = readGlobeColors();
        draw();
      });
    }

    // One short intro turn ending on the status card's trip (or default home), then a decorative
    // pulse that stops 10 s after the last interaction and stops its rAF loop until the next interaction.
    const start = performance.now();
    const home = homeRef.current;
    const introStart: [number, number] = [home[0] + 90, clampLat(home[1] + 14)];
    s.lastAct = start;
    if (reduce) {
      s.rot = [...home];
      s.zoom = s.target = 1;
      s.intro = false;
      draw();
    }
    function loop(now: number) {
      frame = 0;
      if (reduce) {
        s.lastFrame = 0;
        return;
      }
      if (document.hidden) {
        s.lastFrame = 0;
        frame = requestAnimationFrame(loop);
        return;
      }
      const dt = s.lastFrame ? Math.min(64, now - s.lastFrame) : 16;
      s.lastFrame = now;
      if (s.intro) {
        const k = Math.min(1, (now - start) / 1800);
        const e = 1 - Math.pow(1 - k, 3);
        const curHome = homeRef.current;
        s.rot = [introStart[0] + (curHome[0] - introStart[0]) * e, introStart[1] + (curHome[1] - introStart[1]) * e];
        s.zoom = s.target = 0.8 + 0.2 * e;
        if (k >= 1) s.intro = false;
        draw();
        frame = requestAnimationFrame(loop);
        return;
      }
      // Zoom glide and drag coast: draw every frame until they settle.
      if (glide(s, dt, !!(drag || pinch))) {
        s.lastAct = now;
        s.pulse = now;
        draw();
        frame = requestAnimationFrame(loop);
        return;
      }
      if (now - s.lastAct > 10000) {
        if (!idleDrawn) {
          idleDrawn = true;
          s.pulse = 0;
          draw();
        }
        // Stop scheduling animation frames while idle; ensureLoop() restarts on the next globe interaction.
        return;
      }
      idleDrawn = false;
      if (now - s.pulse >= 33) {
        s.pulse = now;
        draw();
      }
      frame = requestAnimationFrame(loop);
    }
    if (!reduce) frame = requestAnimationFrame(loop);
    return () => {
      unmounted = true;
      if (frame) cancelAnimationFrame(frame);
      cancelPendingRedraw();
      cancelAnimationFrame(s.anim);
      ro.disconnect();
      el.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("keydown", onKey);
    };
  }, [reduce]);

  // Keep the latest props for the canvas handlers, then redraw only when globe data changes.
  useEffect(() => {
    onSelectRef.current = onSelect;
  }, [onSelect]);
  useEffect(() => {
    homeRef.current = initialGlobeRotation(trips, initialTripId);
    data.current = { trips, selectedId, groups: groupsOf(trips) };
    drawRef.current();
  }, [trips, selectedId, initialTripId]);
  // Re-read role tokens and coalesce with any StatusCard resize into one rAF redraw whenever the
  // active theme changes (THEME-3), keeping theme-switch frames fast at full DPR.
  useEffect(() => {
    let cancelled = false;
    scheduleThemeRedrawRef.current();
    if (document.fonts && document.fonts.status !== "loaded") {
      void document.fonts.ready.then(() => {
        if (cancelled) return;
        invalidateGlobeBaseCache(getCache());
        scheduleThemeRedrawRef.current();
      });
    }
    return () => {
      cancelled = true;
    };
  }, [theme]);
  useEffect(() => {
    if (!focusKey || !selectedId) return;
    const t = trips.find((x) => x.id === selectedId);
    if (!t?.atlasLocation) return;
    const s = state.current;
    s.intro = false;
    s.vel = [0, 0];
    s.lastAct = performance.now();
    wakeRef.current();
    const target = rotationForPoint(t.atlasLocation.latitude, t.atlasLocation.longitude);
    if (reduce) {
      s.rot = target;
      drawRef.current();
      return;
    }
    const from = [...s.rot] as [number, number];
    const dLon = ((target[0] - from[0] + 540) % 360) - 180;
    const t0 = performance.now();
    cancelAnimationFrame(s.anim);
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / 700);
      const e = 1 - Math.pow(1 - k, 3);
      s.rot = [from[0] + dLon * e, from[1] + (target[1] - from[1]) * e];
      drawRef.current();
      if (k < 1) s.anim = requestAnimationFrame(step);
    };
    s.anim = requestAnimationFrame(step);
  }, [focusKey, selectedId, trips, reduce]);

  const selected = trips.find((t) => t.id === selectedId && t.atlasLocation);

  const zoomBy = (f: number) => {
    const s = state.current;
    s.intro = false;
    s.lastAct = performance.now();
    s.target = clampZoom(s.target * f); // the frame loop glides toward it
    if (reduce) s.zoom = s.target;
    wakeRef.current();
    drawRef.current();
  };

  return (
    <section
      className={cx(styles.globe, className)}
      aria-label="Globe"
      data-has-status={hasStatus || undefined}
      ref={wrap}
    >
      {failed ? (
        <div className={styles.fallback}>
          <b>The globe can&apos;t load here</b>
          <p className="note">Your trips are all in the list.</p>
        </div>
      ) : (
        <>
          <div className={styles.stage} ref={stage} aria-hidden="true" />
          <canvas
            ref={canvas}
            className={styles.canvas}
            tabIndex={0}
            role="img"
            aria-label="Globe with one marker per located trip. Drag to turn, scroll to zoom, or use the arrow keys and plus and minus. The trip list shows every trip."
          />
          <GlobeControls
            hintGone={hintGone}
            onZoomIn={() => zoomBy(1.25)}
            onZoomOut={() => zoomBy(0.8)}
            onReset={() => {
              state.current.rot = [...homeRef.current];
              state.current.vel = [0, 0];
              zoomBy(1 / state.current.target);
            }}
          />
          {selected ? (
            <GlobeCallout ref={callout} selected={selected} trips={trips} onSelect={(id) => onSelect(id, true)} />
          ) : null}
        </>
      )}
    </section>
  );
}
