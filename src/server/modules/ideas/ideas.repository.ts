import "server-only";
import { sql, type Updateable } from "kysely";
import type { Conn, Tx } from "@/server/core/db/client";
import type { TripIdeaRow, TripIdeasTable } from "@/server/core/db/schema";
import { notFound } from "@/server/core/http/errors";
import { isUuid } from "@/server/core/http/request";
import type { IdeaType } from "@/shared/dto";

/** SQL for per-trip candidate shortlist ideas (IDEA-1, IDEA-2). Services enforce access checks first. */

export async function listIdeas(db: Conn, tripId: string): Promise<TripIdeaRow[]> {
  return db.selectFrom("trip_ideas").selectAll().where("trip_id", "=", tripId).orderBy("created_at", "asc").execute();
}

export async function countIdeas(db: Conn, tripId: string): Promise<number> {
  const row = await db
    .selectFrom("trip_ideas")
    .select((eb) => eb.fn.countAll<number>().as("n"))
    .where("trip_id", "=", tripId)
    .executeTakeFirst();
  return Number(row?.n ?? 0);
}

export type NewIdeaValues = {
  type: IdeaType;
  title: string;
  location: string | null;
  notes: string | null;
  links: Array<{ label: string; url: string }>;
  estimated_amount: string | null;
  estimated_currency: string | null;
  source: "manual" | "ai";
};

export async function insertIdea(tx: Tx, tripId: string, values: NewIdeaValues): Promise<TripIdeaRow> {
  return tx
    .insertInto("trip_ideas")
    .values({
      trip_id: tripId,
      type: values.type,
      title: values.title,
      location: values.location,
      notes: values.notes,
      links: JSON.stringify(values.links),
      estimated_amount: values.estimated_amount,
      estimated_currency: values.estimated_currency,
      source: values.source,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function insertIdeas(tx: Tx, tripId: string, items: readonly NewIdeaValues[]): Promise<TripIdeaRow[]> {
  if (items.length === 0) return [];
  return tx
    .insertInto("trip_ideas")
    .values(
      items.map((values) => ({
        trip_id: tripId,
        type: values.type,
        title: values.title,
        location: values.location,
        notes: values.notes,
        links: JSON.stringify(values.links),
        estimated_amount: values.estimated_amount,
        estimated_currency: values.estimated_currency,
        source: values.source,
      })),
    )
    .returningAll()
    .execute();
}

export async function loadOptionalIdeaForUpdate(
  tx: Tx,
  tripId: string,
  ideaId: string,
): Promise<TripIdeaRow | undefined> {
  if (!isUuid(ideaId)) return undefined;
  return tx
    .selectFrom("trip_ideas")
    .selectAll()
    .where("id", "=", ideaId)
    .where("trip_id", "=", tripId)
    .forUpdate()
    .executeTakeFirst();
}

export async function loadIdeaForUpdate(tx: Tx, tripId: string, ideaId: string): Promise<TripIdeaRow> {
  const row = await loadOptionalIdeaForUpdate(tx, tripId, ideaId);
  if (!row) throw notFound();
  return row;
}

export async function updateIdeaRow(
  tx: Tx,
  tripId: string,
  ideaId: string,
  patch: Pick<
    Updateable<TripIdeasTable>,
    "type" | "title" | "location" | "notes" | "links" | "estimated_amount" | "estimated_currency"
  >,
): Promise<TripIdeaRow | undefined> {
  if (!isUuid(ideaId)) return undefined;
  return tx
    .updateTable("trip_ideas")
    .set({ ...patch, updated_at: sql`now()` })
    .where("id", "=", ideaId)
    .where("trip_id", "=", tripId)
    .returningAll()
    .executeTakeFirst();
}

export async function deleteIdeaRow(tx: Tx, tripId: string, ideaId: string): Promise<boolean> {
  if (!isUuid(ideaId)) return false;
  const deleted = await tx
    .deleteFrom("trip_ideas")
    .where("id", "=", ideaId)
    .where("trip_id", "=", tripId)
    .returning("id")
    .executeTakeFirst();
  return Boolean(deleted);
}
