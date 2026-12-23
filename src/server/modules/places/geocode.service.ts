import "server-only";
import { HttpError } from "@/server/core/http/errors";
import { createIntervalGate } from "@/server/core/lru";
import type { PlaceLookupResult } from "@/shared/places";
import { placeMatches, placeQueries, type GeocodeRow } from "./geocode.rules";

/** Whether a Geoapify key is set, so places can be looked up at all. */
export const placeLookupConfigured = (): boolean => !!process.env.GEOAPIFY_API_KEY?.trim();

/** Lookups nobody asked for go one at a time, under the provider's rate. */
export const automaticLookupGate = createIntervalGate(250);

/** One request to Geoapify, as parsed JSON. The url carries the key, so it is never logged or thrown. */
export async function askGeoapify(url: URL, signal: AbortSignal): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, { signal, cache: "no-store" });
  } catch {
    throw new HttpError(502, "place_lookup_failed", "Place lookup did not respond. Try again or paste a map link.");
  }
  if (!response.ok)
    throw new HttpError(502, "place_lookup_failed", "Place lookup is unavailable. Try again or paste a map link.");
  try {
    return await response.json();
  } catch {
    throw new HttpError(
      502,
      "place_lookup_failed",
      "Place lookup returned an invalid response. Try again or paste a map link.",
    );
  }
}

/**
 * A bounded lookup, asked for by an owner or editor or run for an event's new place name (MAP-2). Only the place and
 * destination leave the app. `pace` is awaited before each request, so automatic lookups stay under the provider's rate.
 */
export async function findPlaceCandidates(
  location: string,
  destination: string,
  options: { pace?: () => Promise<void> } = {},
): Promise<PlaceLookupResult> {
  const key = process.env.GEOAPIFY_API_KEY?.trim();
  if (!key)
    throw new HttpError(
      503,
      "place_lookup_unavailable",
      "Place lookup is not configured. Add a Geoapify API key, or paste a map link.",
    );
  const signal = AbortSignal.timeout(15000);
  for (const query of placeQueries(location, destination)) {
    const url = new URL("https://api.geoapify.com/v1/geocode/search");
    url.searchParams.set("text", query);
    url.searchParams.set("format", "json");
    url.searchParams.set("limit", "5");
    url.searchParams.set("bias", "countrycode:none");
    url.searchParams.set("apiKey", key);
    await options.pace?.();
    const data = await askGeoapify(url, signal);
    const rows =
      data && typeof data === "object" && "results" in data && Array.isArray(data.results)
        ? data.results.filter((row): row is GeocodeRow => !!row && typeof row === "object")
        : [];
    const result = placeMatches(rows, location, destination);
    if (result.candidates.length) return result;
  }
  return { candidates: [], suggestedIndex: null };
}
