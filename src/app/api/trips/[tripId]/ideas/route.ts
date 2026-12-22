import { route } from "@/server/core/http/route";
import { createIdea } from "@/server/modules/ideas/ideas.service";
import { ideaCreateSchema, withDeviceId } from "@/shared/schemas";

const createBody = withDeviceId(ideaCreateSchema);

type P = { tripId: string };

/** IDEA-1, IDEA-2: add a candidate non-flight idea to the trip shortlist. */
export const POST = route<P, typeof createBody>({ body: createBody, status: 201 }, ({ db, actor, params, body }) =>
  createIdea(db, actor, params.tripId, body),
);
