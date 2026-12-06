import { route } from "@/server/core/http/route";
import { later } from "@/server/core/later";
import { clearTripChat, getTripChatState } from "@/server/modules/ai/chat.service";
import { startBackgroundTripChatTurn, subscribeToAiRun } from "@/server/modules/ai/run-manager";
import { sseResponse } from "@/server/modules/ai/sse";
import { tripChatPostSchema } from "@/shared/ai-chat";

/** CHAT-2, CHAT-6, CHAT-9: load trip chat messages (latest 100), pending proposals, activeRun, and aiConfigured flag. */
export const GET = route<{ tripId: string }>({}, ({ db, actor, params }) => getTripChatState(db, actor, params.tripId));

/** CHAT-2, CHAT-4, CHAT-9: start a detached background AI turn and stream SSE events to the caller. */
export const POST = route<{ tripId: string }, typeof tripChatPostSchema>(
  { body: tripChatPostSchema },
  async ({ db, actor, params, body, req }) => {
    const { runId } = await startBackgroundTripChatTurn(
      db,
      actor,
      params.tripId,
      body.message,
      later,
      undefined,
      body.bookingAttachment,
      body.uiContext,
    );
    return sseResponse((streamSignal) => subscribeToAiRun(runId, streamSignal, actor.userId), req.signal);
  },
);

/** CHAT-6, CHAT-9: cancel any active background run, clear trip chat history, and discard pending proposals. */
export const DELETE = route<{ tripId: string }>({}, ({ db, actor, params }) => clearTripChat(db, actor, params.tripId));
