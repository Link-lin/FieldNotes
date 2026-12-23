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

/** A place name as the words it is matched by: no accents, ʻokina or punctuation. */
export const placeWords = (value: string): string[] =>
  value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[ʻʼ‘’']/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
