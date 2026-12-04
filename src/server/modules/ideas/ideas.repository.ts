import "server-only";
import { expressionBuilder, sql, type Updateable } from "kysely";
import type { Conn, Tx } from "@/server/core/db/client";
import type { DB, TripIdeaRow, TripIdeasTable } from "@/server/core/db/schema";
import { normalizeEmail, ownerEmails } from "@/server/core/env";
import { notFound } from "@/server/core/http/errors";
import { isUuid } from "@/server/core/http/request";
import type { IdeaType } from "@/shared/dto";
import { emailKey } from "@/shared/email";

export type TripIdeaWithStarsRow = TripIdeaRow & { star_count: number; starred_by_me: boolean };

async function allowlistedCreatorIdForTrip(db: Conn, tripId: string): Promise<string | null> {
  if (!isUuid(tripId)) return null;
  const row = await db
    .selectFrom("trips")
    .leftJoin("User", "User.id", "trips.owner_user_id")
    .select(["trips.owner_user_id", "User.email"])
    .where("trips.id", "=", tripId)
    .executeTakeFirst();
  return row?.email && ownerEmails().has(emailKey(normalizeEmail(row.email))) ? row.owner_user_id : null;
}

function activeStarVoterSql(tripId: string, creatorId: string | null) {
  const eb = expressionBuilder<DB, "trip_idea_stars">();
  const acceptedEditor = eb.exists(
    eb
      .selectFrom("trip_viewers")
      .select("trip_viewers.id")
      .where("trip_viewers.trip_id", "=", tripId)
      .whereRef("trip_viewers.viewer_user_id", "=", "trip_idea_stars.user_id")
      .where("trip_viewers.status", "=", "accepted")
      .where("trip_viewers.role", "in", ["owner", "editor"]),
  );
  return creatorId ? eb.or([eb("trip_idea_stars.user_id", "=", creatorId), acceptedEditor]) : acceptedEditor;
}

export async function listIdeas(db: Conn, tripId: string, viewerUserId?: string): Promise<TripIdeaWithStarsRow[]> {
  if (!isUuid(tripId)) return [];
  const starVoter = activeStarVoterSql(tripId, await allowlistedCreatorIdForTrip(db, tripId));
  const rows = await db
    .selectFrom("trip_ideas")
    .selectAll("trip_ideas")
    .select((eb) => [
      eb
        .selectFrom("trip_idea_stars")
        .select((s) => s.fn.countAll<string>().as("c"))
        .whereRef("trip_idea_stars.idea_id", "=", "trip_ideas.id")
        .where(starVoter)
        .as("raw_star_count"),
      viewerUserId
        ? eb
            .exists(
              eb
                .selectFrom("trip_idea_stars")
                .select("trip_idea_stars.idea_id")
                .whereRef("trip_idea_stars.idea_id", "=", "trip_ideas.id")
                .where("trip_idea_stars.user_id", "=", viewerUserId)
                .where(starVoter),
            )
            .as("raw_starred_by_me")
        : sql<boolean>`false`.as("raw_starred_by_me"),
    ])
    .where("trip_id", "=", tripId)
    .orderBy("created_at", "asc")
    .execute();
  return rows.map(({ raw_star_count, raw_starred_by_me, ...rest }) => ({
    ...rest,
    star_count: Number(raw_star_count ?? 0),
    starred_by_me: Boolean(raw_starred_by_me),
  }));
}

export async function countIdeas(db: Conn, tripId: string) {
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

export async function insertIdeas(tx: Tx, tripId: string, items: readonly NewIdeaValues[]): Promise<TripIdeaRow[]> {
  if (!items.length) return [];
  const rows = items.map((v) => ({ ...v, trip_id: tripId, links: JSON.stringify(v.links) }));
  return tx.insertInto("trip_ideas").values(rows).returningAll().execute();
}

export const insertIdea = async (tx: Tx, tripId: string, values: NewIdeaValues) =>
  (await insertIdeas(tx, tripId, [values]))[0]!;

export const loadOptionalIdeaForUpdate = (tx: Tx, tripId: string, ideaId: string) =>
  isUuid(ideaId)
    ? tx
        .selectFrom("trip_ideas")
        .selectAll()
        .where("id", "=", ideaId)
        .where("trip_id", "=", tripId)
        .forUpdate()
        .executeTakeFirst()
    : Promise.resolve(undefined);

export async function loadIdeaForUpdate(tx: Tx, tripId: string, ideaId: string): Promise<TripIdeaRow> {
  const row = await loadOptionalIdeaForUpdate(tx, tripId, ideaId);
  if (!row) throw notFound();
  return row;
}

type IdeaPatch = Pick<
  Updateable<TripIdeasTable>,
  "type" | "title" | "location" | "notes" | "links" | "estimated_amount" | "estimated_currency"
>;
export const updateIdeaRow = (tx: Tx, tripId: string, ideaId: string, patch: IdeaPatch) =>
  isUuid(ideaId)
    ? tx
        .updateTable("trip_ideas")
        .set({ ...patch, updated_at: sql`now()` })
        .where("id", "=", ideaId)
        .where("trip_id", "=", tripId)
        .returningAll()
        .executeTakeFirst()
    : Promise.resolve(undefined);

export const deleteIdeaRow = async (tx: Tx, tripId: string, ideaId: string) =>
  isUuid(ideaId)
    ? Boolean(
        await tx
          .deleteFrom("trip_ideas")
          .where("id", "=", ideaId)
          .where("trip_id", "=", tripId)
          .returning("id")
          .executeTakeFirst(),
      )
    : false;

export async function getIdeaStarStats(db: Conn, tripId: string, ideaId: string, viewerUserId: string) {
  const starVoter = activeStarVoterSql(tripId, await allowlistedCreatorIdForTrip(db, tripId));
  const row = await db
    .selectFrom("trip_idea_stars")
    .select((eb) => [
      eb.fn.countAll<string>().as("star_count"),
      sql<boolean>`coalesce(bool_or(user_id = ${viewerUserId}), false)`.as("starred_by_me"),
    ])
    .where("idea_id", "=", ideaId)
    .where(starVoter)
    .executeTakeFirst();
  return { star_count: Number(row?.star_count ?? 0), starred_by_me: Boolean(row?.starred_by_me) };
}

export const insertIdeaStar = async (tx: Tx, ideaId: string, userId: string) =>
  Boolean(
    await tx
      .insertInto("trip_idea_stars")
      .values({ idea_id: ideaId, user_id: userId })
      .onConflict((oc) => oc.columns(["idea_id", "user_id"]).doNothing())
      .returning("idea_id")
      .executeTakeFirst(),
  );

export const deleteIdeaStar = async (tx: Tx, ideaId: string, userId: string) =>
  Boolean(
    await tx
      .deleteFrom("trip_idea_stars")
      .where("idea_id", "=", ideaId)
      .where("user_id", "=", userId)
      .returning("idea_id")
      .executeTakeFirst(),
  );
