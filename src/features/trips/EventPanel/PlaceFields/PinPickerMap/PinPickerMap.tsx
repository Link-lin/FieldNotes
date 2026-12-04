"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef } from "react";
import { Marker, type Map as MapLibreMap, type MapMouseEvent } from "maplibre-gl";
import { prefersReducedMotion } from "@/lib/dom";
import { useVectorMapStatus } from "@/lib/map-support";
import { mountMapLibreMap, useLatestRef } from "@/lib/use-maplibre";
import styles from "./PinPickerMap.module.css";

type Props = {
  pin: [number, number] | null;
  fallbackCenter: [number, number] | null;
  onPick: (lat: number, lon: number) => void;
  vectorTileUrl?: string;
  vectorGlyphsUrl?: string;
  disabled?: boolean;
  defaultZoom?: number;
  fallbackZoom?: number;
  ariaLabel?: string;
  hint?: string;
  unavailableNote?: string;
  pinLabelPrefix?: string;
};

const [MIN_ZOOM, MAX_ZOOM, MAX_LAT, STEP, STEP_LG] = [1.5, 17.5, 85, 0.0002, 0.001];
const clampLat = (lat: number) => Math.max(-MAX_LAT, Math.min(MAX_LAT, Math.round(lat * 1e5) / 1e5));
const normalizeLon = (lon: number) =>
  Math.round((lon < -180 || lon > 180 ? ((((lon + 180) % 360) + 360) % 360) - 180 : lon) * 1e5) / 1e5;

/** Interactive MapLibre pin picker inside `PlaceFields`: click, drag marker, or Arrow/Shift+Arrow nudge. */
export function PinPickerMap({
  pin,
  fallbackCenter,
  onPick,
  vectorTileUrl,
  vectorGlyphsUrl,
  disabled = false,
  defaultZoom = 14,
  fallbackZoom = 13,
  ariaLabel = "Interactive pin placement map",
  hint,
  unavailableNote,
  pinLabelPrefix = "Event pin",
}: Props) {
  const { mounted, canVector, onTileFailed } = useVectorMapStatus();
  const canRender = mounted && canVector;

  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markerRef = useRef<Marker | null>(null);
  const markerElRef = useRef<HTMLButtonElement | null>(null);
  const draggingRef = useRef(false);

  const r = {
    pin: useLatestRef(pin),
    onPick: useLatestRef(onPick),
    disabled: useLatestRef(disabled),
    fallback: useLatestRef(fallbackCenter),
    defaultZoom: useLatestRef(defaultZoom),
    fallbackZoom: useLatestRef(fallbackZoom),
    prefix: useLatestRef(pinLabelPrefix),
  };

  const ensureMarker = (map: MapLibreMap, coords: [number, number]) => {
    const label = `${r.prefix.current} at ${coords[0].toFixed(5)}, ${coords[1].toFixed(5)}. Drag or use arrow keys to adjust.`;
    if (markerRef.current) {
      if (!draggingRef.current) markerRef.current.setLngLat([coords[1], coords[0]]);
      markerRef.current.setDraggable(!r.disabled.current);
      if (markerElRef.current) {
        markerElRef.current.setAttribute("aria-label", label);
        markerElRef.current.disabled = r.disabled.current;
      }
      return;
    }

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = styles.markerBtn ?? "";
    btn.setAttribute("data-pin-picker-marker", "true");
    btn.setAttribute("aria-label", label);
    btn.disabled = r.disabled.current;
    const dot = document.createElement("span");
    dot.className = styles.markerDot ?? "";
    dot.setAttribute("aria-hidden", "true");
    btn.appendChild(dot);

    btn.addEventListener("click", (ev) => ev.stopPropagation());
    btn.addEventListener("keydown", (ev) => {
      if (r.disabled.current || !r.pin.current) return;
      const step = ev.shiftKey ? STEP_LG : STEP;
      const delta: Record<string, [number, number]> = {
        ArrowUp: [step, 0],
        ArrowDown: [-step, 0],
        ArrowRight: [0, step],
        ArrowLeft: [0, -step],
      };
      const d = delta[ev.key];
      if (!d) return;
      ev.preventDefault();
      ev.stopPropagation();
      r.onPick.current(clampLat(r.pin.current[0] + d[0]), normalizeLon(r.pin.current[1] + d[1]));
    });

    const marker = new Marker({ element: btn, draggable: !r.disabled.current })
      .setLngLat([coords[1], coords[0]])
      .addTo(map);
    marker.on("dragstart", () => {
      draggingRef.current = true;
    });
    marker.on("dragend", () => {
      draggingRef.current = false;
      const lngLat = marker.getLngLat();
      r.onPick.current(clampLat(lngLat.lat), normalizeLon(lngLat.lng));
    });

    markerElRef.current = btn;
    markerRef.current = marker;
  };

  useEffect(() => {
    if (!canRender || !containerRef.current) return;
    const [startPin, startFb] = [r.pin.current, r.fallback.current];
    return mountMapLibreMap({
      container: containerRef.current,
      vectorTileUrl,
      vectorGlyphsUrl,
      center: startPin ? [startPin[1], startPin[0]] : startFb ? [startFb[1], startFb[0]] : [0, 20],
      zoom: startPin ? r.defaultZoom.current : startFb ? r.fallbackZoom.current : 2,
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM,
      onTileFailed,
      onMount: (map) => {
        mapRef.current = map;
        if (startPin) ensureMarker(map, startPin);
        map.on("click", (e: MapMouseEvent) => {
          if (!r.disabled.current) r.onPick.current(clampLat(e.lngLat.lat), normalizeLon(e.lngLat.lng));
        });
        return () => {
          markerRef.current?.remove();
          markerRef.current = null;
          markerElRef.current = null;
          mapRef.current = null;
        };
      },
    }).cleanup;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canRender, vectorTileUrl, vectorGlyphsUrl, onTileFailed]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!pin) {
      markerRef.current?.remove();
      markerRef.current = null;
      markerElRef.current = null;
      return;
    }
    ensureMarker(map, pin);
    if (!draggingRef.current) {
      const c = map.getCenter();
      if (Math.abs(c.lat - pin[0]) > 0.02 || Math.abs(c.lng - pin[1]) > 0.02) {
        map.easeTo({
          center: [pin[1], pin[0]],
          zoom: Math.max(map.getZoom(), defaultZoom),
          duration: prefersReducedMotion() ? 0 : 350,
        });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pin, disabled, defaultZoom]);

  if (!mounted) return <div className={styles.stage} aria-busy="true" aria-label="Loading map picker" />;
  if (!canRender) {
    return (
      <p className="note" role="status">
        {unavailableNote ??
          "Interactive map picker is unavailable offline or without WebGL. Paste a map link or coordinates above."}
      </p>
    );
  }

  const onZoom = (e: React.MouseEvent, inward: boolean) => {
    e.stopPropagation();
    const opts = { duration: prefersReducedMotion() ? 0 : 200 };
    if (inward) mapRef.current?.zoomIn(opts);
    else mapRef.current?.zoomOut(opts);
  };

  return (
    <div className={styles.wrap} data-pin-picker-map>
      <div className={styles.stage} role="group" aria-label={ariaLabel}>
        <div ref={containerRef} className={styles.canvas} />
        <div className={styles.controls}>
          <span className={styles.zoom}>
            <button type="button" aria-label="Zoom in on pin picker" onClick={(e) => onZoom(e, true)}>
              +
            </button>
            <button type="button" aria-label="Zoom out on pin picker" onClick={(e) => onZoom(e, false)}>
              −
            </button>
          </span>
        </div>
      </div>
      <p className="note">
        {hint ?? (
          <>
            Click anywhere on the map or drag the pin to adjust
            {pin ? " (focus the pin and use Arrow keys for fine steps)" : ""}.
          </>
        )}
      </p>
    </div>
  );
}
