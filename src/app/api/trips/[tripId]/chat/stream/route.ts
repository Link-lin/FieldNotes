import { route } from "@/server/core/http/route";
import { getStreamableRunForTrip, subscribeToAiRun } from "@/server/modules/ai/run-manager";
import { sseResponse } from "@/server/modules/ai/sse";

/**
 * CHAT-9: reconnect SSE stream for an active (or recently finished within 15s) background AI run.
 * Enforces `requireTripEditor` (viewers 403) and Gmail creator isolation (403).
 * Returns 204 No Content (`Cache-Control: private, no-store`) when no active run exists.
 */
export const GET = route<{ tripId: string }>({}, async ({ db, actor, params, req }) => {
  const url = new URL(req.url);
  const requestedRunId = url.searchParams.get("runId");
  const run = await getStreamableRunForTrip(db, actor, params.tripId, requestedRunId);
  if (!run) return undefined;
  return sseResponse((streamSignal) => subscribeToAiRun(run.id, streamSignal, actor.userId), req.signal);
});
