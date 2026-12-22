import { route } from "@/server/core/http/route";
import { getOfflineManifest } from "@/server/modules/offline/offline.service";

/** TRIP-13: what this device should save; `?trip=` adds the ones it has opened. */
export const GET = route({}, ({ db, actor, req }) =>
  getOfflineManifest(db, actor, new URL(req.url).searchParams.getAll("trip")),
);
