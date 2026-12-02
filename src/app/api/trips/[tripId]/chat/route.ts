import { route } from "@/server/core/http/route";
import { later } from "@/server/core/later";
import { clearTripChat, getTripChatState, streamTripChatTurn } from "@/server/modules/ai/chat.service";
import { sseResponse } from "@/server/modules/ai/sse";
import { tripChatPostSchema } from "@/shared/ai-chat";

/** CHAT-2, CHAT-6: load trip chat messages (latest 100), pending proposals, and aiConfigured flag. */
export const GET = route<{ tripId: string }>({}, ({ db, actor, params }) => getTripChatState(db, actor, params.tripId));

/** CHAT-2, CHAT-4: send a chat turn for an existing trip and stream SSE events. */
export const POST = route<{ tripId: string }, typeof tripChatPostSchema>(
  { body: tripChatPostSchema },
  async ({ db, actor, params, body, req }) => {
    const stream = await streamTripChatTurn(db, actor, params.tripId, body.message, req.signal, later);
    return sseResponse(stream, req.signal);
  },
);

/** CHAT-6: clear trip chat history and discard pending proposals. */
export const DELETE = route<{ tripId: string }>({}, ({ db, actor, params }) => clearTripChat(db, actor, params.tripId));
