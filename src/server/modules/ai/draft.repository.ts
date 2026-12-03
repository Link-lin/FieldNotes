import "server-only";
import { sql } from "kysely";
import type { Conn, Tx } from "@/server/core/db/client";
import type { DraftAiRunRow, UserTripDraftRow } from "@/server/core/db/schema";
import { persistedNewTripDraftSchema, type PersistedNewTripDraft } from "@/shared/ai-chat";

/** SQL for `/trips/new` persisted drafts and draft AI runs. Services enforce `ownerAccount` first. */

export function parsePersistedDraft(raw: unknown): PersistedNewTripDraft | null {
  const parsed = persistedNewTripDraftSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function hasMeaningfulDraftContent(draft: PersistedNewTripDraft | null): boolean {
  if (!draft) return false;
  return Boolean(
    draft.title.trim() ||
    draft.destination.trim() ||
    draft.startDate ||
    draft.endDate ||
    draft.zoneTouched ||
    draft.budgetAmount.trim() ||
    draft.proposedDetails !== null ||
    draft.draftItems.length > 0 ||
    draft.messages.length > 0,
  );
}

export async function findUserTripDraft(db: Conn, userId: string): Promise<UserTripDraftRow | undefined> {
  return db.selectFrom("user_trip_drafts").selectAll().where("user_id", "=", userId).executeTakeFirst();
}

export async function findUserTripDraftForUpdate(tx: Tx, userId: string): Promise<UserTripDraftRow | undefined> {
  return tx.selectFrom("user_trip_drafts").selectAll().where("user_id", "=", userId).forUpdate().executeTakeFirst();
}

export async function upsertUserTripDraft(
  db: Conn,
  input: {
    userId: string;
    state: PersistedNewTripDraft;
    gmailUsed?: boolean;
    now?: Date;
  },
): Promise<UserTripDraftRow> {
  const stamp = input.now ?? new Date();
  const gmailUsed = Boolean(input.gmailUsed);
  return db
    .insertInto("user_trip_drafts")
    .values({
      user_id: input.userId,
      state_json: JSON.stringify(input.state),
      gmail_used: gmailUsed,
      updated_at: stamp,
    })
    .onConflict((oc) =>
      oc.column("user_id").doUpdateSet({
        state_json: JSON.stringify(input.state),
        gmail_used: sql`user_trip_drafts.gmail_used or ${gmailUsed}`,
        updated_at: stamp,
      }),
    )
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function deleteUserTripDraft(db: Conn, userId: string): Promise<boolean> {
  const deleted = await db.deleteFrom("user_trip_drafts").where("user_id", "=", userId).returning("user_id").execute();
  return deleted.length > 0;
}

export async function findRunningDraftAiRun(db: Conn, userId: string): Promise<DraftAiRunRow | undefined> {
  return db
    .selectFrom("draft_ai_runs")
    .selectAll()
    .where("user_id", "=", userId)
    .where("status", "=", "running")
    .executeTakeFirst();
}
