import { route } from "@/server/core/http/route";
import { reconnectDraftChatStream, subscribeToDraftAiRun } from "@/server/modules/ai/draft-run-manager";
import { sseResponse } from "@/server/modules/ai/sse";

/**
 * CHAT-10: reconnect SSE stream for an active (or recently finished within 15s) `/trips/new` draft AI run.
 * Returns 404 when a requested `runId` does not exist or belongs to another user,
 * and 204 No Content when no active run exists (`Cache-Control: private, no-store`).
 */
export const GET = route({ ownerAccount: true }, async ({ db, actor, req }) => {
  const url = new URL(req.url);
  const requestedRunId = url.searchParams.get("runId");
  const run = await reconnectDraftChatStream(db, actor, requestedRunId);
  if (!run) return undefined;
  return sseResponse((streamSignal) => subscribeToDraftAiRun(run.id, streamSignal, actor.userId), req.signal);
});
