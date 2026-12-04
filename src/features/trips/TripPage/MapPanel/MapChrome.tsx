"use client";

import { useEffect, type MouseEvent, type ReactNode, type RefObject } from "react";
import { haversineKm } from "@/shared/map-links";
import { BedIcon } from "@/components/ui/Icon/icons";
import { cx } from "@/lib/cx";
import { StopNumber } from "@/features/trips/StopNumber/StopNumber";
import type { Stop } from "@/features/trips/trip-days";
import { compass, edgePointers } from "./DayMap/framing";
import { km } from "./StopList/StopList";
import { clampEdgePointerPosition, type ClusteredPin } from "./VectorDayMap/pin-layout";
import styles from "./MapChrome.module.css";

const NICE_SCALE = [10, 20, 50, 100, 200, 500, 1e3, 2e3, 5e3, 1e4, 2e4, 5e4, 1e5, 2e5, 5e5, 1e6, 2e6, 5e6];
const short = (s: string, n = 16) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const farKm = (v: number) => (v >= 1000 ? `${Math.round(v).toLocaleString("en-US")} km` : km(v));

export type MapEdgePointer = {
  angle: number;
  group: Stop[];
  first: Stop;
  text: string;
  dist: string;
  half: number;
  left: number;
  top: number;
};

export function pickScaleLength(mpx: number): number {
  let pick = NICE_SCALE[0]!;
  for (const n of NICE_SCALE) if (n / mpx <= 90) pick = n;
  return pick;
}

export function buildAwayPointers(
  away: readonly { s: Stop; x: number; y: number }[],
  nearStops: readonly { s: Stop }[],
  mapW: number,
  mapH: number,
  avoidControls = false,
): MapEdgePointer[] {
  const nearestKm = (s: Stop) => Math.min(...nearStops.map((q) => haversineKm([q.s.lat, q.s.lon], [s.lat, s.lon])));
  return edgePointers(
    away.map((q, index) => ({ index, x: q.x, y: q.y })),
    mapW,
    mapH,
  ).map((ptr) => {
    const group = ptr.members.map((m) => away[m]!.s).sort((a, b) => a.n - b.n);
    const first = group[0]!;
    const text =
      group.length > 1
        ? `${group.map((s) => s.n).join("·")} · ${group.length} stops`
        : `${first.n} · ${first.airport ?? short(first.name, 16)}`;
    const dist = farKm(Math.min(...group.map(nearestKm)));
    const half = ((text.length + dist.length + 3) * 6.4 + 30) / 2;
    const pos = avoidControls
      ? clampEdgePointerPosition(ptr.x, ptr.y, half, mapW, mapH)
      : {
          left: Math.max(half + 4, Math.min(mapW - half - 4, ptr.x)),
          top: Math.max(16, Math.min(mapH - 16, ptr.y)),
        };
    return { ...ptr, group, first, text, dist, half, ...pos };
  });
}

export function useDismissOpenCluster(
  openLead: string | null,
  listRef: RefObject<HTMLDivElement | null>,
  setOpenLead: (id: string | null) => void,
) {
  useEffect(() => {
    if (!openLead) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (!listRef.current?.contains(t) && !t?.closest?.(`[data-pin="${CSS.escape(openLead)}"]`)) setOpenLead(null);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [openLead, listRef, setOpenLead]);
}

export function MapEmptyState({ className }: { className?: string }) {
  return (
    <div className={cx(styles.empty, className)}>
      <b>No places on this map yet</b>
      <span>
        Events appear here once they have a pin: from a map link, a place found by name, or a flight&apos;s arrival
        airport.
      </span>
    </div>
  );
}

export function pinMeta(d: ClusteredPin) {
  const lead = d.together[0]!;
  const isStay = d.group.length === 1 && Boolean(lead.stayAnchor);
  return {
    lead,
    isStay,
    alsoIds:
      d.group.length > 1
        ? d.together
            .slice(1)
            .map((s) => s.id)
            .join(" ")
        : undefined,
    label:
      d.group.length > 1
        ? `Stops ${d.group.join(", ")}, at nearly the same place`
        : isStay
          ? `Staying at ${lead.name}`
          : `Stop ${lead.n}: ${lead.name}`,
  };
}

export function ClusterPopover({
  open,
  left,
  top,
  heading,
  ariaNote = "at nearly the same place",
  headerAction,
  listRef,
  onCloseList,
  onClearOpen,
  onPin,
}: {
  open: ClusteredPin;
  left: number;
  top: number;
  heading: string;
  ariaNote?: string;
  headerAction?: ReactNode;
  listRef: RefObject<HTMLDivElement | null>;
  onCloseList: (refocus: boolean) => void;
  onClearOpen: () => void;
  onPin: (id: string) => void;
}) {
  return (
    <div
      ref={listRef}
      className={styles.stops}
      role="dialog"
      aria-label={`Stops ${open.group.join(", ")}, ${ariaNote}`}
      style={{ left, top }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onCloseList(true);
        }
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onClearOpen();
      }}
    >
      {headerAction ? (
        <div className={styles.stopsHeader}>
          <p className={styles.stopsHead}>{heading}</p>
          {headerAction}
        </div>
      ) : (
        <p className={styles.stopsHead}>{heading}</p>
      )}
      <ul>
        {open.together.map((s) => (
          <li key={s.id}>
            <button
              type="button"
              data-stay-anchor={s.stayAnchor ? "true" : undefined}
              aria-label={s.stayAnchor ? `Staying at ${s.name}` : undefined}
              onClick={() => {
                onCloseList(true);
                onPin(s.id);
              }}
            >
              {s.stayAnchor ? (
                <span className={styles.stayBadge} aria-hidden="true">
                  <BedIcon />
                </span>
              ) : (
                <StopNumber n={s.n} need={s.need} />
              )}
              <span>{s.name}</span>
              <span className={styles.stopsDay}>{s.stayAnchor ? "Staying here" : s.dayLabel}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function AwayPointers({
  pointers,
  onPin,
}: {
  pointers: readonly MapEdgePointer[];
  onPin: (id: string) => void;
}) {
  return (
    <>
      {pointers.map((ptr) => (
        <button
          key={ptr.first.id}
          type="button"
          className={styles.away}
          data-hl={ptr.first.id}
          data-hl-also={
            ptr.group.length > 1
              ? ptr.group
                  .slice(1)
                  .map((s) => s.id)
                  .join(" ")
              : undefined
          }
          style={{ left: ptr.left, top: ptr.top }}
          aria-label={`${ptr.group.length > 1 ? `Stops ${ptr.group.map((s) => s.n).join(", ")}` : `Stop ${ptr.first.n}: ${ptr.first.name}`}, ${ptr.dist} to the ${compass(ptr.angle)}, beyond this map`}
          onClick={() => onPin(ptr.first.id)}
        >
          <span
            className={styles.awayArrow}
            style={{ transform: `rotate(${Math.round(ptr.angle)}deg)` }}
            aria-hidden="true"
          >
            →
          </span>
          <span>{ptr.text}</span>
          <span className={styles.awayKm}>{ptr.dist}</span>
        </button>
      ))}
    </>
  );
}

export function MapControls({
  compact = false,
  disableZoomIn = false,
  disableZoomOut = false,
  zoomInLabel = "Zoom in on the map",
  zoomOutLabel = "Zoom out on the map",
  onZoomIn,
  onZoomOut,
  scaleMeters,
  mpx,
  showReset = false,
  onReset,
}: {
  compact?: boolean;
  disableZoomIn?: boolean;
  disableZoomOut?: boolean;
  zoomInLabel?: string;
  zoomOutLabel?: string;
  onZoomIn: (e: MouseEvent) => void;
  onZoomOut: (e: MouseEvent) => void;
  scaleMeters?: number;
  mpx?: number;
  showReset?: boolean;
  onReset?: () => void;
}) {
  return (
    <div className={cx(styles.controls, compact && styles.controlsCompact)}>
      <span className={styles.zoom}>
        <button type="button" aria-label={zoomInLabel} disabled={disableZoomIn} onClick={onZoomIn}>
          +
        </button>
        <button type="button" aria-label={zoomOutLabel} disabled={disableZoomOut} onClick={onZoomOut}>
          −
        </button>
      </span>
      {scaleMeters != null && mpx != null ? (
        <>
          <span className={styles.scale}>
            <i style={{ width: Math.max(8, scaleMeters / mpx) }} />
            <span className="mono">{scaleMeters >= 1000 ? `${scaleMeters / 1000} km` : `${scaleMeters} m`}</span>
          </span>
          <svg className={styles.north} viewBox="0 0 22 40" aria-hidden="true">
            <path
              d="M11 30V6M5 13l6-8 6 8"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <text x="11" y="40" textAnchor="middle" fontFamily="var(--font-data)" fontSize="10" fill="currentColor">
              N
            </text>
          </svg>
        </>
      ) : null}
      {showReset && onReset ? (
        <button className={cx("mono", styles.reset)} type="button" onClick={onReset}>
          Reset view
        </button>
      ) : null}
    </div>
  );
}
