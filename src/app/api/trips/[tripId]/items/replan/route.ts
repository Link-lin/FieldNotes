import { route } from "@/server/core/http/route";
import { replanItems } from "@/server/modules/items/items.service";
import { replanSchema } from "@/shared/schemas";

/** PLAN-11: move, skip or finish events when the day isn't going to plan (or undo that). */
export const POST = route<{ tripId: string }, typeof replanSchema>(
  { body: replanSchema },
  ({ db, actor, params, body }) => replanItems(db, actor, params.tripId, body),
);
