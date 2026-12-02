import { route } from "@/server/core/http/route";
import { dismissProposal } from "@/server/modules/ai/proposal.service";
import { dismissProposalRequestSchema } from "@/shared/ai-chat";

/** CHAT-4: dismiss one opId or discard all pending ops of a staged AI proposal. */
export const POST = route<{ tripId: string; proposalId: string }, typeof dismissProposalRequestSchema>(
  { body: dismissProposalRequestSchema },
  ({ db, actor, params, body }) => dismissProposal(db, actor, params.tripId, params.proposalId, body),
);
