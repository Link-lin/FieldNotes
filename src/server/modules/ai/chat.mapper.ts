import "server-only";
import { z } from "zod";
import type { TripChatMessageRow, TripProposalRow } from "@/server/core/db/schema";
import {
  chatMessageMetadataSchema,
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
