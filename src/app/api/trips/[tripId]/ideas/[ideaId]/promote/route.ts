import { route } from "@/server/core/http/route";
import { later } from "@/server/core/later";
import { promoteIdea } from "@/server/modules/ideas/ideas.service";
import { ideaPromoteSchema, withDeviceId } from "@/shared/schemas";

const createBody = withDeviceId(ideaPromoteSchema);

type P = { tripId: string; ideaId: string };

/** IDEA-2: atomically promote a saved idea into a live itinerary item and trigger MAP-2 auto-pin. */
export const POST = route<P, typeof createBody>({ body: createBody, status: 201 }, ({ db, actor, params, body }) =>
  promoteIdea(db, actor, params.tripId, params.ideaId, body, undefined, later),
);
