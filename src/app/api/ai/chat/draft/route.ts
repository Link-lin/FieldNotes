import { route } from "@/server/core/http/route";
import { startOrStreamDraftChatTurn, subscribeToDraftAiRun } from "@/server/modules/ai/draft-run-manager";
import { sseResponse } from "@/server/modules/ai/sse";
import { draftChatRequestSchema } from "@/shared/ai-chat";

/** CHAT-1, CHAT-10: start a detached background draft AI turn for `/trips/new` and stream SSE events. */
export const POST = route<Record<string, never>, typeof draftChatRequestSchema>(
  { ownerAccount: true, body: draftChatRequestSchema },
  async ({ db, actor, body, req }) => {
    const { runId } = await startOrStreamDraftChatTurn(db, actor, body);
    return sseResponse((streamSignal) => subscribeToDraftAiRun(runId, streamSignal, actor.userId), req.signal);
  },
);
