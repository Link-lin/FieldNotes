import { route } from "@/server/core/http/route";
import { later } from "@/server/core/later";
import { applyProposal } from "@/server/modules/ai/proposal.service";
import { applyProposalRequestSchema } from "@/shared/ai-chat";

/** CHAT-4, CHAT-5: apply all pending ops or one opId of a staged AI proposal atomically. */
export const POST = route<{ tripId: string; proposalId: string }, typeof applyProposalRequestSchema>(
  { body: applyProposalRequestSchema },
  ({ db, actor, params, body }) => applyProposal(db, actor, params.tripId, params.proposalId, body, undefined, later),
);
