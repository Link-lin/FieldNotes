import { route } from "@/server/core/http/route";
import { toggleIdeaStar } from "@/server/modules/ideas/ideas.service";
import { ideaStarSchema } from "@/shared/schemas";

type P = { tripId: string; ideaId: string };

/** IDEA-4: toggle or set a trip editor/owner's star on a saved idea. */
export const POST = route<P, typeof ideaStarSchema>(
  { body: ideaStarSchema, optionalBody: true },
  ({ db, actor, params, body }) => toggleIdeaStar(db, actor, params.tripId, params.ideaId, body.starred),
);
