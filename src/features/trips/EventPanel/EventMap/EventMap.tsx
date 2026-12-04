"use client";

import dynamic from "next/dynamic";
import { useState } from "react";
import type { PlanItemDTO } from "@/shared/dto";
import { embedTarget, googleEmbedUrl, googleSearchUrl } from "@/shared/map-links";
import { greatCircleArc, greatCircleSegments } from "@/shared/route-geometry";
import { ButtonLink } from "@/components/ui/Button/Button";
import { PinIcon } from "@/components/ui/Icon/icons";
import { useVectorMapStatus } from "@/lib/map-support";
import { unwrapLon } from "@/lib/use-maplibre";
import type { EventMapMarker } from "./VectorEventMap";
import styles from "./EventMap.module.css";

const LazyVectorEventMap = dynamic(() => import("./VectorEventMap").then((m) => m.VectorEventMap), {
  ssr: false,
  loading: () => <div className={styles.skeleton} aria-busy="true" aria-label="Loading map" />,
});

const Attribution = "Vector map · OpenFreeMap · © OpenStreetMap contributors";

function LoadingMapFrame() {
  return (
    <figure className={styles.map}>
      <div className={styles.frame}>
        <div className={styles.skeleton} aria-busy="true" aria-label="Loading map" />
      </div>
    </figure>
  );
}

function UnpinnedFallback({
  title,
  note,
  href,
  linkLabel,
}: {
  title: string;
  note: string;
  href?: string | null;
  linkLabel?: string;
}) {
  return (
    <div className={styles.unpinnedCard}>
      <p className={styles.placeLine}>
        <PinIcon /> {title}
      </p>
      <p className="note">{note}</p>
      {href ? (
        <div>
          <ButtonLink variant="quiet" external href={href}>
            {linkLabel} ↗
          </ButtonLink>
        </div>
      ) : null}
    </div>
  );
}

/** MAP-8: vector mini-map for pinned events/flights, Google Embed fallback, and offline fallbacks. */
export function EventMap({
  item,
  destination,
  mapsKey,
  vectorTileUrl,
  vectorGlyphsUrl,
}: {
  item: PlanItemDTO;
  destination: string;
  mapsKey: string | null;
  vectorTileUrl?: string;
  vectorGlyphsUrl?: string;
}) {
  const { mounted, canVector, onTileFailed } = useVectorMapStatus();
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);

  const renderVector = (
    center: [number, number],
    zoom: number,
    markers: EventMapMarker[],
    ariaLabel: string,
    caption: string,
    extra?: {
      bounds?: [[number, number], [number, number]];
      flightArcSegments?: Array<Array<[number, number]>>;
      flightArrowSegment?: [[number, number], [number, number]];
    },
  ) => (
    <figure className={styles.map}>
      <div className={styles.frame}>
        <LazyVectorEventMap
          center={center}
          zoom={zoom}
          bounds={extra?.bounds}
          markers={markers}
          flightArcSegments={extra?.flightArcSegments}
          flightArrowSegment={extra?.flightArrowSegment}
          ariaLabel={ariaLabel}
          vectorTileUrl={vectorTileUrl}
          vectorGlyphsUrl={vectorGlyphsUrl}
          onTileFailed={onTileFailed}
        />
      </div>
      <figcaption className="note">{caption}</figcaption>
    </figure>
  );

  if (item.type === "flight" && item.flightDetails) {
    const [dep, arr] = [item.flightDetails.departure, item.flightDetails.arrival];
    const [depCoord, arrCoord] = [dep.coordinates ?? null, arr.coordinates ?? null];

    if (depCoord && arrCoord) {
      if (!mounted) return <LoadingMapFrame />;
      const [fromLatLon, toLatLon]: [[number, number], [number, number]] = [
        [depCoord.latitude, depCoord.longitude],
        [arrCoord.latitude, arrCoord.longitude],
      ];
      const segments = greatCircleSegments(fromLatLon, toLatLon, 40);
      const pts = segments.flat();
      const lons = pts.map(([lon]) => unwrapLon(lon, depCoord.longitude));
      const lats = pts.map(([, lat]) => lat);
      const bounds: [[number, number], [number, number]] = [
        [Math.min(...lons), Math.min(...lats)],
        [Math.max(...lons), Math.max(...lats)],
      ];
      const fullArc = greatCircleArc(fromLatLon, toLatLon, 40);
      const midIdx = Math.max(0, Math.min(fullArc.length - 2, Math.floor(fullArc.length / 2) - 1));
      if (canVector) {
        return renderVector(
          [(bounds[0][0] + bounds[1][0]) / 2, (bounds[0][1] + bounds[1][1]) / 2],
          3,
          [
            {
              lat: depCoord.latitude,
              lon: depCoord.longitude,
              label: dep.airportCode ?? "Departure",
              badge: dep.airportCode ?? "DEP",
              kind: "airport",
            },
            {
              lat: arrCoord.latitude,
              lon: arrCoord.longitude,
              label: arr.airportCode ?? "Arrival",
              badge: arr.airportCode ?? "ARR",
              kind: "airport",
            },
          ],
          `Flight route map from ${dep.airportCode ?? "departure"} to ${arr.airportCode ?? "arrival"}`,
          `${Attribution} · Great-circle flight arc (${dep.airportCode} → ${arr.airportCode})`,
          { bounds, flightArcSegments: segments, flightArrowSegment: [fullArc[midIdx]!, fullArc[midIdx + 1]!] },
        );
      }
      return (
        <figure className={styles.map}>
          <div
            className={styles.offlineFlight}
            role="img"
            aria-label={`Flight arc ${dep.airportCode} to ${arr.airportCode}`}
          >
            <span className={styles.airportPill}>{dep.airportCode ?? "DEP"}</span>
            <svg className={styles.arcSvg} viewBox="0 0 180 54" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
              <path d="M 10 42 Q 90 6 170 42" className={styles.arcLine} />
              <path d="M 96 19 L 85 15 L 88 20 L 85 25 Z" className={styles.arcPlane} />
            </svg>
            <span className={styles.airportPill}>{arr.airportCode ?? "ARR"}</span>
          </div>
          <figcaption className="note">
            Offline flight arc · bundled airport data ({dep.airportCode} → {arr.airportCode}). Interactive map returns
            when back online.
          </figcaption>
        </figure>
      );
    }

    const oneCoord = depCoord ?? arrCoord;
    const oneCode = depCoord ? dep.airportCode : arr.airportCode;
    if (oneCoord) {
      if (!mounted) return <LoadingMapFrame />;
      if (canVector) {
        return renderVector(
          [oneCoord.longitude, oneCoord.latitude],
          11,
          [
            {
              lat: oneCoord.latitude,
              lon: oneCoord.longitude,
              label: oneCode ?? item.title,
              badge: oneCode ?? "AIR",
              kind: "airport",
            },
          ],
          `Map centered on ${oneCode ?? "airport"}`,
          Attribution,
        );
      }
      return (
        <UnpinnedFallback
          title={oneCode ?? "Airport"}
          note="Airport location loaded from bundled data · interactive map returns when back online."
        />
      );
    }
  }

  if (item.coordinates) {
    if (!mounted) return <LoadingMapFrame />;
    const { latitude, longitude } = item.coordinates;
    if (canVector) {
      return renderVector(
        [longitude, latitude],
        15,
        [{ lat: latitude, lon: longitude, label: item.location ?? item.title, kind: "pin" }],
        `Map showing ${item.location ?? item.title}`,
        Attribution,
      );
    }
    return (
      <UnpinnedFallback
        title={item.location ?? item.title}
        note="Pinned on map · interactive map returns when back online."
        href={item.mapUrl ?? (item.location ? googleSearchUrl(item.location) : null)}
        linkLabel={`Open in ${item.mapProvider ?? "Google Maps"}`}
      />
    );
  }

  const target = embedTarget(item, destination);
  if (!target) {
    return (
      <div className={styles.empty}>
        <p>No place on this event yet.</p>
        <p className="note">Add a place name or a map link to see it on a map.</p>
      </div>
    );
  }

  if (!mapsKey) {
    const externalHref =
      target.mode === "place"
        ? googleSearchUrl(target.q)
        : googleSearchUrl(`${target.origin} to ${target.destination}`);
    return (
      <UnpinnedFallback
        title={item.location ?? (target.mode === "place" ? target.q : `${target.origin} → ${target.destination}`)}
        note="Not pinned on the map yet. Edit Place & map below to drop or search for a pin."
        href={externalHref}
        linkLabel="Open in Google Maps"
      />
    );
  }

  const embedSrc = googleEmbedUrl(mapsKey, target);
  const loaded = loadedSrc === embedSrc;
  const label =
    target.mode === "directions" ? `${target.origin} to ${target.destination}` : (item.location ?? target.q);
  return (
    <figure className={styles.map} data-loaded={loaded || undefined}>
      <div className={styles.frame}>
        <iframe
          key={embedSrc}
          title={`Google map: ${label}`}
          src={embedSrc}
          referrerPolicy="origin"
          sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
          allowFullScreen
          onLoad={() => setLoadedSrc(embedSrc)}
        />
        <span className={styles.loading} aria-hidden="true">
          Loading map…
        </span>
      </div>
      <figcaption className="note">Map by Google. Opening an event sends its place to Google.</figcaption>
    </figure>
  );
}
