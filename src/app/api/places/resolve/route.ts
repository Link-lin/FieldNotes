import { route } from "@/server/core/http/route";
import { findPlaceCandidates } from "@/server/modules/places/geocode.service";
import { placeLookupRequestSchema } from "@/shared/places";

/** Resolve a single place for an owner's or editor's event edit. */
export const POST = route({ editorAccount: true, body: placeLookupRequestSchema }, async ({ body }) =>
  findPlaceCandidates(body.location, body.destination),
);
