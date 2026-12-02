import { route } from "@/server/core/http/route";
import { upsertDayNote } from "@/server/modules/trips/trips.service";
import { dayNoteInputSchema } from "@/shared/schemas";

type P = { tripId: string; date: string };

/** PLAN-7: create, update, or clear a day's optional title and note. */
export const PUT = route<P, typeof dayNoteInputSchema>({ body: dayNoteInputSchema }, ({ db, actor, params, body }) =>
  upsertDayNote(db, actor, params.tripId, params.date, body),
);
