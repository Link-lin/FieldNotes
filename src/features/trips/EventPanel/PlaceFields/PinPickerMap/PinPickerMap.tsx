"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  Map as MapLibreMap,
  Marker,
  setWorkerUrl,
  type ErrorEvent,
  type MapMouseEvent,
  type MapSourceDataEvent,
} from "maplibre-gl";
import { useClientValue } from "@/lib/client-value";
import { canUseWebGL, getOnlineSnapshot, readActiveTheme, subscribeOnline } from "@/lib/map-support";
import { prefersReducedMotion } from "@/features/trips/TripPage/day-motion";
import {
  buildThemeMapStyle,
  vectorMapTransformRequest,
} from "@/features/trips/TripPage/MapPanel/VectorDayMap/mapStyles";
import styles from "./PinPickerMap.module.css";

type Props = {
  /** `[lat, lon]` currently set on the draft, or null if not pinned yet. */
  pin: [number, number] | null;
  /** `[lat, lon]` fallback center from the trip's globe point or day stops. */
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

const MIN_ZOOM = 1.5;
const MAX_ZOOM = 17.5;
const MAX_MERCATOR_LAT = 85;
const NUDGE_STEP = 0.0002;
const NUDGE_STEP_LARGE = 0.001;

function clampLat(lat: number): number {
  return Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, Math.round(lat * 1e5) / 1e5));
}

function normalizeLon(lon: number): number {
  if (lon < -180 || lon > 180) {
    lon = ((((lon + 180) % 360) + 360) % 360) - 180;
  }
  return Math.round(lon * 1e5) / 1e5;
}

/**
 * Interactive MapLibre pin picker inside `PlaceFields`: click anywhere on the map, drag the marker,
 * or focus the marker and nudge with Arrow keys (`Shift` for larger steps) to adjust coordinates.
 */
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
  const online = useSyncExternalStore(subscribeOnline, getOnlineSnapshot, () => true);
  const mounted = useClientValue(() => true, false);
  const webglReady = useClientValue(canUseWebGL, false);
  const [tileFailed, setTileFailed] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const markerRef = useRef<Marker | null>(null);
  const markerElRef = useRef<HTMLButtonElement | null>(null);
  const hasLoadedTileRef = useRef(false);
  const draggingRef = useRef(false);

  const pinRef = useRef(pin);
  const onPickRef = useRef(onPick);
  const disabledRef = useRef(disabled);
  const fallbackRef = useRef(fallbackCenter);
  const defaultZoomRef = useRef(defaultZoom);
  const fallbackZoomRef = useRef(fallbackZoom);
  const pinLabelPrefixRef = useRef(pinLabelPrefix);
  useEffect(() => {
    pinRef.current = pin;
    onPickRef.current = onPick;
    disabledRef.current = disabled;
    fallbackRef.current = fallbackCenter;
    defaultZoomRef.current = defaultZoom;
    fallbackZoomRef.current = fallbackZoom;
    pinLabelPrefixRef.current = pinLabelPrefix;
  }, [pin, onPick, disabled, fallbackCenter, defaultZoom, fallbackZoom, pinLabelPrefix]);

  useEffect(() => {
    const recover = () => setTileFailed(false);
    window.addEventListener("online", recover);
    return () => window.removeEventListener("online", recover);
  }, []);

  const canRender = mounted && online && webglReady && !tileFailed;

  const ensureMarker = (map: MapLibreMap, coords: [number, number]) => {
    const label = `${pinLabelPrefixRef.current} at ${coords[0].toFixed(5)}, ${coords[1].toFixed(5)}. Drag or use arrow keys to adjust.`;
    if (markerRef.current) {
      if (!draggingRef.current) {
        markerRef.current.setLngLat([coords[1], coords[0]]);
      }
      markerRef.current.setDraggable(!disabledRef.current);
      if (markerElRef.current) {
        markerElRef.current.setAttribute("aria-label", label);
        markerElRef.current.disabled = disabledRef.current;
      }
      return;
    }

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = styles.markerBtn ?? "";
    btn.setAttribute("data-pin-picker-marker", "true");
    btn.setAttribute("aria-label", label);
    btn.disabled = disabledRef.current;

    const dot = document.createElement("span");
    dot.className = styles.markerDot ?? "";
    dot.setAttribute("aria-hidden", "true");
    btn.appendChild(dot);

    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
    });
    btn.addEventListener("keydown", (ev) => {
      if (disabledRef.current || !pinRef.current) return;
      const step = ev.shiftKey ? NUDGE_STEP_LARGE : NUDGE_STEP;
      let [lat, lon] = pinRef.current;
      if (ev.key === "ArrowUp") lat += step;
      else if (ev.key === "ArrowDown") lat -= step;
      else if (ev.key === "ArrowRight") lon += step;
      else if (ev.key === "ArrowLeft") lon -= step;
      else return;

      ev.preventDefault();
      ev.stopPropagation();
      onPickRef.current(clampLat(lat), normalizeLon(lon));
    });

    const marker = new Marker({ element: btn, draggable: !disabledRef.current })
      .setLngLat([coords[1], coords[0]])
      .addTo(map);
    marker.on("dragstart", () => {
      draggingRef.current = true;
    });
    marker.on("dragend", () => {
      draggingRef.current = false;
      const lngLat = marker.getLngLat();
      onPickRef.current(clampLat(lngLat.lat), normalizeLon(lngLat.lng));
    });

    markerElRef.current = btn;
    markerRef.current = marker;
  };

  useEffect(() => {
    if (!canRender) return;
    const el = containerRef.current;
    if (!el) return;

    hasLoadedTileRef.current = false;
    setWorkerUrl(new URL("maplibre-gl/dist/maplibre-gl-worker.mjs", import.meta.url).toString());
    const styleOptions = { tileJsonUrl: vectorTileUrl, glyphsUrl: vectorGlyphsUrl };
    const startPin = pinRef.current;
    const startFallback = fallbackRef.current;
    const startCenter: [number, number] = startPin
      ? [startPin[1], startPin[0]]
      : startFallback
        ? [startFallback[1], startFallback[0]]
        : [0, 20];
    const startZoom = startPin ? defaultZoomRef.current : startFallback ? fallbackZoomRef.current : 2;

    const map = new MapLibreMap({
      container: el,
      style: buildThemeMapStyle(readActiveTheme(), styleOptions),
      transformRequest: vectorMapTransformRequest,
      center: startCenter,
      zoom: startZoom,
      attributionControl: false,
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM,
    });
    mapRef.current = map;

    if (startPin) {
      ensureMarker(map, startPin);
    }

    map.on("click", (e: MapMouseEvent) => {
      if (disabledRef.current) return;
      onPickRef.current(clampLat(e.lngLat.lat), normalizeLon(e.lngLat.lng));
    });
    map.on("sourcedata", (e: MapSourceDataEvent) => {
      if (e.sourceId === "openmaptiles" && e.isSourceLoaded) {
        hasLoadedTileRef.current = true;
      }
    });
    map.on("error", (e: ErrorEvent & { sourceId?: string }) => {
      const sourceId = e.sourceId;
      if (!hasLoadedTileRef.current && (!sourceId || sourceId === "openmaptiles")) {
        setTileFailed(true);
      }
    });

    const ro = new ResizeObserver(() => map.resize());
    ro.observe(el);

    const observer = new MutationObserver(() => {
      map.setStyle(buildThemeMapStyle(readActiveTheme(), styleOptions));
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

    return () => {
      observer.disconnect();
      ro.disconnect();
      markerRef.current?.remove();
      markerRef.current = null;
      markerElRef.current = null;
      mapRef.current = null;
      map.remove();
    };
  }, [canRender, vectorTileUrl, vectorGlyphsUrl]);

  // Sync marker position and gently center when coordinates change outside dragging.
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
  }, [pin, disabled, defaultZoom]);

  if (!mounted) {
    return <div className={styles.stage} aria-busy="true" aria-label="Loading map picker" />;
  }

  if (!canRender) {
    return (
      <p className="note" role="status">
        {unavailableNote ??
          "Interactive map picker is unavailable offline or without WebGL. Paste a map link or coordinates above."}
      </p>
    );
  }

  return (
    <div className={styles.wrap} data-pin-picker-map>
      <div className={styles.stage} role="group" aria-label={ariaLabel}>
        <div ref={containerRef} className={styles.canvas} />
        <div className={styles.controls}>
          <span className={styles.zoom}>
            <button
              type="button"
              aria-label="Zoom in on pin picker"
              onClick={(e) => {
                e.stopPropagation();
                mapRef.current?.zoomIn({ duration: prefersReducedMotion() ? 0 : 200 });
              }}
            >
              +
            </button>
            <button
              type="button"
              aria-label="Zoom out on pin picker"
              onClick={(e) => {
                e.stopPropagation();
                mapRef.current?.zoomOut({ duration: prefersReducedMotion() ? 0 : 200 });
              }}
            >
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
