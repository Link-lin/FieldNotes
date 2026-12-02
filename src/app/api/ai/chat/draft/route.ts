import { route } from "@/server/core/http/route";
import { streamDraftChatTurn } from "@/server/modules/ai/chat.service";
import { sseResponse } from "@/server/modules/ai/sse";
import { draftChatRequestSchema } from "@/shared/ai-chat";

/** CHAT-1: stateless SSE chat turn for /trips/new before any trip exists in PostgreSQL (allowlisted owners only). */
export const POST = route<Record<string, never>, typeof draftChatRequestSchema>(
  { ownerAccount: true, body: draftChatRequestSchema },
  async ({ db, actor, body, req }) => {
    const stream = await streamDraftChatTurn(db, actor, body, req.signal);
    return sseResponse(stream, req.signal);
  },
);
