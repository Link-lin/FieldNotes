import { route } from "@/server/core/http/route";
import { deleteChecklistItem, updateChecklistItem } from "@/server/modules/checklist/checklist.service";
import { checklistPatchSchema } from "@/shared/schemas";

type P = { tripId: string; itemId: string };

/** PREP-1, PREP-2: toggle packed or edit a checklist item scoped to the trip. */
export const PATCH = route<P, typeof checklistPatchSchema>(
  { body: checklistPatchSchema },
  ({ db, actor, params, body }) => updateChecklistItem(db, actor, params.tripId, params.itemId, body),
);

/** PREP-1, PREP-2: remove a checklist item scoped to the trip. */
export const DELETE = route<P>({}, ({ db, actor, params }) =>
  deleteChecklistItem(db, actor, params.tripId, params.itemId),
);
