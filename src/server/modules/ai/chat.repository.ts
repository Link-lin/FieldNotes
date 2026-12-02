import "server-only";
import { sql } from "kysely";
import type { Conn, Tx } from "@/server/core/db/client";
import type { ChatRole, ProposalStatus, TripChatMessageRow, TripProposalRow } from "@/server/core/db/schema";
import { notFound } from "@/server/core/http/errors";
import { isUuid } from "@/server/core/http/request";
import type { ChatMessageInput, ChatMessageMetadata, ProposalOp } from "@/shared/ai-chat";

/** SQL for AI chat messages and staged trip proposals. No access checks here: services call auth/access first. */

export const MAX_STORED_MESSAGE_CHARS = 20_000;

function clampContent(content: string): string {
  return content.length <= MAX_STORED_MESSAGE_CHARS ? content : `${content.slice(0, MAX_STORED_MESSAGE_CHARS - 1)}…`;
}

/** Latest `limit` messages for a trip, returned in chronological order (`created_at ASC, id ASC`). */
export async function recentMessages(db: Conn, tripId: string, limit = 100): Promise<TripChatMessageRow[]> {
  const rows = await db
    .selectFrom("trip_chat_messages")
    .selectAll()
    .where("trip_id", "=", tripId)
    .orderBy("created_at", "desc")
    .orderBy("id", "desc")
    .limit(limit)
    .execute();
  rows.reverse();
  return rows;
}

export async function insertMessage(
  db: Conn,
  input: {
    tripId: string;
    userId: string | null;
    role: ChatRole;
    content: string;
    metadata?: ChatMessageMetadata | null;
    createdAt?: Date;
  },
): Promise<TripChatMessageRow> {
  return db
    .insertInto("trip_chat_messages")
    .values({
      trip_id: input.tripId,
      user_id: input.userId,
      role: input.role,
      content: clampContent(input.content),
      metadata_json: input.metadata ? JSON.stringify(input.metadata) : null,
      ...(input.createdAt ? { created_at: input.createdAt } : {}),
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

/** Inserts initial draft conversation messages inside `createTrip`, staggered by 1 ms to preserve exact order. */
export async function insertInitialMessages(
  tx: Tx,
  tripId: string,
  userId: string,
  messages: ChatMessageInput[],
  baseTime: Date,
): Promise<void> {
  if (!messages.length) return;
  const baseMs = baseTime.getTime();
  await tx
    .insertInto("trip_chat_messages")
    .values(
      messages.map((m, index) => ({
        trip_id: tripId,
        user_id: m.role === "user" ? userId : null,
        role: m.role,
        content: clampContent(m.content),
        metadata_json: null,
        created_at: new Date(baseMs + index),
      })),
    )
    .execute();
}

export async function pendingProposals(db: Conn, tripId: string): Promise<TripProposalRow[]> {
  return db
    .selectFrom("trip_proposals")
    .selectAll()
    .where("trip_id", "=", tripId)
    .where("status", "=", "pending")
    .orderBy("created_at", "asc")
    .orderBy("id", "asc")
    .execute();
}

export async function loadProposalForUpdate(tx: Tx, tripId: string, proposalId: string): Promise<TripProposalRow> {
  if (!isUuid(proposalId)) throw notFound();
  const row = await tx
    .selectFrom("trip_proposals")
    .selectAll()
    .where("id", "=", proposalId)
    .where("trip_id", "=", tripId)
    .forUpdate()
    .executeTakeFirst();
  if (!row) throw notFound();
  return row;
}

export async function insertProposal(
  db: Conn,
  input: {
    tripId: string;
    createdByUserId: string;
    messageId: string | null;
    summary: string;
    ops: ProposalOp[];
  },
): Promise<TripProposalRow> {
  return db
    .insertInto("trip_proposals")
    .values({
      trip_id: input.tripId,
      created_by_user_id: input.createdByUserId,
      message_id: input.messageId,
      status: "pending",
      summary: input.summary.slice(0, 300),
      ops_json: JSON.stringify(input.ops),
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function linkProposalsToMessage(db: Conn, proposalIds: string[], messageId: string): Promise<void> {
  if (!proposalIds.length) return;
  await db.updateTable("trip_proposals").set({ message_id: messageId }).where("id", "in", proposalIds).execute();
}

export async function updateProposal(
  tx: Tx,
  proposalId: string,
  input: { ops: ProposalOp[]; status: ProposalStatus; resolvedAt: Date | null },
): Promise<TripProposalRow> {
  return tx
    .updateTable("trip_proposals")
    .set({
      ops_json: JSON.stringify(input.ops),
      status: input.status,
      resolved_at: input.resolvedAt,
    })
    .where("id", "=", proposalId)
    .returningAll()
    .executeTakeFirstOrThrow();
}

/** Clears chat messages for a trip and discards any pending proposals cleanly. */
export async function clearTripChatRows(tx: Tx, tripId: string): Promise<void> {
  const pending = await tx
    .selectFrom("trip_proposals")
    .select(["id", "ops_json"])
    .where("trip_id", "=", tripId)
    .where("status", "=", "pending")
    .forUpdate()
    .execute();

  for (const row of pending) {
    const rawOps = Array.isArray(row.ops_json) ? row.ops_json : [];
    const nextOps = rawOps.map((op) =>
      op && typeof op === "object" && (op as { status?: unknown }).status === "pending"
        ? { ...(op as Record<string, unknown>), status: "dismissed" }
        : op,
    );
    await tx
      .updateTable("trip_proposals")
      .set({
        status: "discarded",
        ops_json: JSON.stringify(nextOps),
        resolved_at: sql<Date>`now()`,
      })
      .where("id", "=", row.id)
      .execute();
  }

  await tx.deleteFrom("trip_chat_messages").where("trip_id", "=", tripId).execute();
}
