import "server-only";
import { sql } from "kysely";
import type { Conn, Tx } from "@/server/core/db/client";
import type { TripDayNoteRow } from "@/server/core/db/schema";

/** SQL for per-day trip titles and notes (PLAN-7). No access checks here: services call auth/access first. */

export async function listDayNotes(db: Conn, tripId: string): Promise<TripDayNoteRow[]> {
  return db
    .selectFrom("trip_day_notes")
    .selectAll()
    .where("trip_id", "=", tripId)
    .orderBy("local_date", "asc")
    .execute();
}

export async function upsertDayNoteRow(
  tx: Tx,
  tripId: string,
  localDate: string,
  title: string | null,
  note: string | null,
): Promise<TripDayNoteRow> {
  return tx
    .insertInto("trip_day_notes")
    .values({ trip_id: tripId, local_date: localDate, title, note, updated_at: sql`now()` })
    .onConflict((oc) => oc.columns(["trip_id", "local_date"]).doUpdateSet({ title, note, updated_at: sql`now()` }))
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function deleteDayNoteRow(tx: Tx, tripId: string, localDate: string): Promise<void> {
  await tx.deleteFrom("trip_day_notes").where("trip_id", "=", tripId).where("local_date", "=", localDate).execute();
}
