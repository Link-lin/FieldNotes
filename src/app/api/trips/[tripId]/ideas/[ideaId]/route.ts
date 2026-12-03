import { route } from "@/server/core/http/route";
import { deleteIdea, updateIdea } from "@/server/modules/ideas/ideas.service";
import { ideaPatchSchema } from "@/shared/schemas";

type P = { tripId: string; ideaId: string };

/** IDEA-2: edit a saved idea scoped to the trip. */
export const PATCH = route<P, typeof ideaPatchSchema>({ body: ideaPatchSchema }, ({ db, actor, params, body }) =>
  updateIdea(db, actor, params.tripId, params.ideaId, body),
);

/** IDEA-2: remove a saved idea scoped to the trip. */
export const DELETE = route<P>({}, ({ db, actor, params }) => deleteIdea(db, actor, params.tripId, params.ideaId));
