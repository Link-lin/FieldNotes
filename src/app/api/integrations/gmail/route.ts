import { route } from "@/server/core/http/route";
import { disconnectGmail } from "@/server/modules/gmail/gmail.service";

/** GMAIL-1, GMAIL-2: revokes stored Gmail credentials best-effort and deletes the user's connection row. */
export const DELETE = route({}, async ({ actor, db }) => {
  await disconnectGmail(db, actor.userId);
});
