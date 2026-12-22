import type { LatLon } from "./dto";

/** TRIP-13: what a device fetches to be ready for having no internet. */
/** The header a waiting change names its author in: it is only ever saved as that person. */
export const QUEUED_BY = "x-queued-by";
export type OfflineTrip = { id: string; title: string; startDate: string; points: LatLon[]; covers: string[] };
export type OfflineManifest = {
  /** The build that serves these pages, and every file it may ask for. */
  build: string;
  assets: string[];
  /** Where the map comes from, when this installation says (else the app's defaults). */
  map: { tileUrl?: string; glyphsUrl?: string };
  trips: OfflineTrip[];
  dashboardCovers: string[];
};
