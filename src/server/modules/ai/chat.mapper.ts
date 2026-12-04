import "server-only";
import { z } from "zod";
import type { TripChatMessageRow, TripProposalRow } from "@/server/core/db/schema";
import {
  chatMessageMetadataSchema,
  hasVerifiedBookingEvidence,
  proposalOpSchema,
  type ChatMessageMetadata,
  type ProposalOp,
  type TripChatMessageDTO,
  type TripProposalDTO,
} from "@/shared/ai-chat";

const iso = (v: Date | string) => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());

const proposalOpsSchema = z.array(proposalOpSchema);

export function parseProposalOps(raw: unknown): ProposalOp[] {
  const parsed = proposalOpsSchema.safeParse(raw);
  return parsed.success ? parsed.data : [];
}

/** GMAIL-5: returns true when any op in a proposal carries Gmail email attribution/metadata. */
export function proposalHasEmailEvidence(ops: readonly ProposalOp[]): boolean {
  return ops.some((op) => (op.kind === "add_item" || op.kind === "update_item") && op.emailEvidence !== undefined);
}

/** GMAIL-5, BOOK-7: returns true when any op carries private Gmail or uploaded booking evidence. */
export function proposalHasVerifiedEvidence(ops: readonly ProposalOp[]): boolean {
  return ops.some((op) => (op.kind === "add_item" || op.kind === "update_item") && hasVerifiedBookingEvidence(op));
}

/** GMAIL-5, BOOK-7: pending email- or upload-backed proposals are private to the creator. */
export function canAccessProposalRow(row: TripProposalRow, userId: string): boolean {
  const ops = parseProposalOps(row.ops_json);
  if (!proposalHasVerifiedEvidence(ops)) return true;
  return row.created_by_user_id === userId;
}

export function chatMessageDto(row: TripChatMessageRow): TripChatMessageDTO {
  let metadata: ChatMessageMetadata | null = null;
  if (row.metadata_json !== null && row.metadata_json !== undefined) {
    const parsed = chatMessageMetadataSchema.safeParse(row.metadata_json);
    if (parsed.success) metadata = parsed.data;
  }
  return {
    id: row.id,
    role: row.role,
    content: row.content,
    metadata,
    createdAt: iso(row.created_at),
  };
}

export function proposalDto(row: TripProposalRow): TripProposalDTO {
  return {
    id: row.id,
    tripId: row.trip_id,
    messageId: row.message_id,
    status: row.status,
    summary: row.summary,
    ops: parseProposalOps(row.ops_json),
    createdAt: iso(row.created_at),
    resolvedAt: row.resolved_at ? iso(row.resolved_at) : null,
  };
}
