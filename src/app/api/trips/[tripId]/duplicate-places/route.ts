import { route } from "@/server/core/http/route";
import { duplicateTripPlaces } from "@/server/modules/trips/trips.service";
import { duplicatePlacesInputSchema } from "@/shared/schemas";

type P = { tripId: string };

/** DASH-9: duplicate non-flight places from a readable trip into a clean new trip (allowlisted owners only). */
export const POST = route<P, typeof duplicatePlacesInputSchema>(
  { ownerAccount: true, body: duplicatePlacesInputSchema, status: 201 },
  ({ db, actor, params, body }) => duplicateTripPlaces(db, actor, params.tripId, body),
);
