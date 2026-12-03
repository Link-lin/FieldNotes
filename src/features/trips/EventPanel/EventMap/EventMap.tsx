"use client";

import dynamic from "next/dynamic";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { PlanItemDTO } from "@/shared/dto";
import { embedTarget, googleEmbedUrl, googleSearchUrl } from "@/shared/map-links";
import { greatCircleArc, greatCircleSegments } from "@/shared/route-geometry";
import { ButtonLink } from "@/components/ui/Button/Button";
import { PinIcon } from "@/components/ui/Icon/icons";
import { useClientValue } from "@/lib/client-value";
import { canUseWebGL, getOnlineSnapshot, subscribeOnline } from "@/lib/map-support";
import type { EventMapMarker } from "./VectorEventMap";
import styles from "./EventMap.module.css";

const LazyVectorEventMap = dynamic(() => import("./VectorEventMap").then((m) => m.VectorEventMap), {
  ssr: false,
  loading: () => <div className={styles.skeleton} aria-busy="true" aria-label="Loading map" />,
});

function LoadingMapFrame() {
  return (
    <figure className={styles.map}>
      <div className={styles.frame}>
        <div className={styles.skeleton} aria-busy="true" aria-label="Loading map" />
      </div>
    </figure>
  );
}

type Props = {
  item: PlanItemDTO;
  destination: string;
  mapsKey: string | null;
  vectorTileUrl?: string;
  vectorGlyphsUrl?: string;
};

function unwrapLon(lon: number, refLon: number): number {
  let d = lon - refLon;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return refLon + d;
}

/**
 * MAP-8: theme-matched vector mini-map for pinned events and flights (with bundled airport
 * great-circle arcs, zero Google key required), plus Google Embed fallback for unpinned
 * location-only events when configured and clean offline fallbacks.
 */
export function EventMap({ item, destination, mapsKey, vectorTileUrl, vectorGlyphsUrl }: Props) {
  const online = useSyncExternalStore(subscribeOnline, getOnlineSnapshot, () => true);
  const mounted = useClientValue(() => true, false);
  const webglReady = useClientValue(canUseWebGL, false);
  const [tileFailed, setTileFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const recover = () => setTileFailed(false);
    window.addEventListener("online", recover);
    return () => window.removeEventListener("online", recover);
  }, []);

  const canVector = online && webglReady && !tileFailed;

  // 1. Flight with bundled departure and/or arrival airport coordinates.
  if (item.type === "flight" && item.flightDetails) {
    const dep = item.flightDetails.departure;
    const arr = item.flightDetails.arrival;
    const depCoord = dep.coordinates ?? null;
    const arrCoord = arr.coordinates ?? null;

    if (depCoord && arrCoord) {
      const fromLatLon: [number, number] = [depCoord.latitude, depCoord.longitude];
      const toLatLon: [number, number] = [arrCoord.latitude, arrCoord.longitude];
      const segments = greatCircleSegments(fromLatLon, toLatLon, 40);
      const refLon = depCoord.longitude;

      const allUnwrappedLons: number[] = [];
      const allLats: number[] = [];
      for (const seg of segments) {
        for (const [lon, lat] of seg) {
          allUnwrappedLons.push(unwrapLon(lon, refLon));
          allLats.push(lat);
        }
      }
      const bounds: [[number, number], [number, number]] = [
        [Math.min(...allUnwrappedLons), Math.min(...allLats)],
        [Math.max(...allUnwrappedLons), Math.max(...allLats)],
      ];
      const centerLon = (bounds[0][0] + bounds[1][0]) / 2;
      const centerLat = (bounds[0][1] + bounds[1][1]) / 2;

      const fullArc = greatCircleArc(fromLatLon, toLatLon, 40);
      const midIdx = Math.max(0, Math.min(fullArc.length - 2, Math.floor(fullArc.length / 2) - 1));
      const arrowSeg: [[number, number], [number, number]] = [fullArc[midIdx]!, fullArc[midIdx + 1]!];

      const markers: EventMapMarker[] = [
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
      ];

      if (!mounted) {
        return <LoadingMapFrame />;
      }

      if (canVector) {
        return (
          <figure className={styles.map}>
            <div className={styles.frame}>
              <LazyVectorEventMap
                center={[centerLon, centerLat]}
                zoom={3}
                bounds={bounds}
                markers={markers}
                flightArcSegments={segments}
                flightArrowSegment={arrowSeg}
                ariaLabel={`Flight route map from ${dep.airportCode ?? "departure"} to ${arr.airportCode ?? "arrival"}`}
                vectorTileUrl={vectorTileUrl}
                vectorGlyphsUrl={vectorGlyphsUrl}
                onTileFailed={() => setTileFailed(true)}
              />
            </div>
            <figcaption className="note">
              Vector map · OpenFreeMap · © OpenStreetMap contributors · Great-circle flight arc ({dep.airportCode} →{" "}
              {arr.airportCode})
            </figcaption>
          </figure>
        );
      }

      // Offline / non-WebGL flight arc fallback.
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
      if (!mounted) {
        return <LoadingMapFrame />;
      }
      if (canVector) {
        return (
          <figure className={styles.map}>
            <div className={styles.frame}>
              <LazyVectorEventMap
                center={[oneCoord.longitude, oneCoord.latitude]}
                zoom={11}
                markers={[
                  {
                    lat: oneCoord.latitude,
                    lon: oneCoord.longitude,
                    label: oneCode ?? item.title,
                    badge: oneCode ?? "AIR",
                    kind: "airport",
                  },
                ]}
                ariaLabel={`Map centered on ${oneCode ?? "airport"}`}
                vectorTileUrl={vectorTileUrl}
                vectorGlyphsUrl={vectorGlyphsUrl}
                onTileFailed={() => setTileFailed(true)}
              />
            </div>
            <figcaption className="note">Vector map · OpenFreeMap · © OpenStreetMap contributors</figcaption>
          </figure>
        );
      }
      return (
        <div className={styles.unpinnedCard}>
          <p className={styles.placeLine}>
            <PinIcon /> {oneCode ?? "Airport"}
          </p>
          <p className="note">Airport location loaded from bundled data · interactive map returns when back online.</p>
        </div>
      );
    }
  }

  // 2. Pinned non-flight event (`item.coordinates` present).
  if (item.coordinates) {
    if (!mounted) {
      return <LoadingMapFrame />;
    }
    const { latitude, longitude } = item.coordinates;
    if (canVector) {
      return (
        <figure className={styles.map}>
          <div className={styles.frame}>
            <LazyVectorEventMap
              center={[longitude, latitude]}
              zoom={15}
              markers={[{ lat: latitude, lon: longitude, label: item.location ?? item.title, kind: "pin" }]}
              ariaLabel={`Map showing ${item.location ?? item.title}`}
              vectorTileUrl={vectorTileUrl}
              vectorGlyphsUrl={vectorGlyphsUrl}
              onTileFailed={() => setTileFailed(true)}
            />
          </div>
          <figcaption className="note">Vector map · OpenFreeMap · © OpenStreetMap contributors</figcaption>
        </figure>
      );
    }
    const href = item.mapUrl ?? (item.location ? googleSearchUrl(item.location) : null);
    return (
      <div className={styles.unpinnedCard}>
        <p className={styles.placeLine}>
          <PinIcon /> {item.location ?? item.title}
        </p>
        <p className="note">Pinned on map · interactive map returns when back online.</p>
        {href ? (
          <div>
            <ButtonLink variant="quiet" external href={href}>
              Open in {item.mapProvider ?? "Google Maps"} ↗
            </ButtonLink>
          </div>
        ) : null}
      </div>
    );
  }

  // 3. Unpinned event with location text only (or incomplete flight with airport code).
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
      <div className={styles.unpinnedCard}>
        <p className={styles.placeLine}>
          <PinIcon />{" "}
          {item.location ?? (target.mode === "place" ? target.q : `${target.origin} → ${target.destination}`)}
        </p>
        <p className="note">Not pinned on the map yet. Edit Place &amp; map below to drop or search for a pin.</p>
        <div>
          <ButtonLink variant="quiet" external href={externalHref}>
            Open in Google Maps ↗
          </ButtonLink>
        </div>
      </div>
    );
  }

  const label =
    target.mode === "directions" ? `${target.origin} to ${target.destination}` : (item.location ?? target.q);
  return (
    <figure className={styles.map} data-loaded={loaded || undefined}>
      <div className={styles.frame}>
        <iframe
          title={`Google map: ${label}`}
          src={googleEmbedUrl(mapsKey, target)}
          referrerPolicy="origin"
          sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
          allowFullScreen
          onLoad={() => setLoaded(true)}
        />
        <span className={styles.loading} aria-hidden="true">
          Loading map…
        </span>
      </div>
      <figcaption className="note">Map by Google. Opening an event sends its place to Google.</figcaption>
    </figure>
  );
}
