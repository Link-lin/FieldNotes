import { route } from "@/server/core/http/route";
import { cancelDraftChatRun } from "@/server/modules/ai/draft-run-manager";

/** CHAT-10: explicitly cancels an active background `/trips/new` draft AI run (`204 No Content`). */
export const POST = route<{ runId: string }>({ ownerAccount: true }, async ({ db, actor, params }) => {
  await cancelDraftChatRun(db, actor, params.runId);
});
