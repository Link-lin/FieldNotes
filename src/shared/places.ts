import { z } from "zod";

/** Request body for `POST /api/places/resolve`: find a place on the map for an event. */
export const placeLookupRequestSchema = z
  .object({
    location: z.string().trim().min(2).max(500),
    destination: z.string().trim().min(2).max(160),
  })
  .strict();

export type PlaceLookupCandidate = {
  label: string;
  latitude: number;
  longitude: number;
  confidence: number;
  kind: string;
};

export type PlaceLookupResult = {
  candidates: PlaceLookupCandidate[];
  suggestedIndex: number | null;
};
