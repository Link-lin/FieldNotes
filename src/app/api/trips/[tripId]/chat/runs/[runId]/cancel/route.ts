import { route } from "@/server/core/http/route";
import { cancelAiRun } from "@/server/modules/ai/run-manager";

/**
 * CHAT-9: explicitly cancels an active background AI planner run on a trip.
 * Only the run creator or a trip owner may cancel a Gmail-using run (`403` otherwise).
 */
export const POST = route<{ tripId: string; runId: string }>({}, ({ db, actor, params }) =>
  cancelAiRun(db, actor, params.tripId, params.runId),
);
