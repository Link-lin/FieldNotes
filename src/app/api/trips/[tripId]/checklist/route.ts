import { route } from "@/server/core/http/route";
import { createChecklistItems } from "@/server/modules/checklist/checklist.service";
import { checklistCreateSchema } from "@/shared/schemas";

type P = { tripId: string };

/** PREP-1, PREP-2: add one or a batch (up to 40) of packing/pre-trip checklist items. */
export const POST = route<P, typeof checklistCreateSchema>(
  { body: checklistCreateSchema, status: 201 },
  ({ db, actor, params, body }) => createChecklistItems(db, actor, params.tripId, body),
);
