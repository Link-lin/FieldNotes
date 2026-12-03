import "server-only";
import { expressionBuilder, sql, type Updateable } from "kysely";
import type { Conn, Tx } from "@/server/core/db/client";
import type { DB, TripIdeaRow, TripIdeasTable } from "@/server/core/db/schema";
import { normalizeEmail, ownerEmails } from "@/server/core/env";
import { notFound } from "@/server/core/http/errors";
import { isUuid } from "@/server/core/http/request";
import type { IdeaType } from "@/shared/dto";
import { emailKey } from "@/shared/email";

/** SQL for per-trip candidate shortlist ideas (IDEA-1, IDEA-2, IDEA-4). Services enforce access checks first. */

export type TripIdeaWithStarsRow = TripIdeaRow & {
  star_count: number;
  starred_by_me: boolean;
};

/**
 * Resolve the trip's creator user ID iff they are currently on the owner allowlist.
 * Mirrors `tripAccess` in `src/server/auth/access.ts` so revoked/non-allowlisted creators
 * and downgraded/revoked editors do not inflate `starCount`.
 */
async function allowlistedCreatorIdForTrip(db: Conn, tripId: string): Promise<string | null> {
  if (!isUuid(tripId)) return null;
  const row = await db
    .selectFrom("trips")
    .leftJoin("User", "User.id", "trips.owner_user_id")
    .select(["trips.owner_user_id", "User.email"])
    .where("trips.id", "=", tripId)
    .executeTakeFirst();
  if (!row?.email) return null;
  return ownerEmails().has(emailKey(normalizeEmail(row.email))) ? row.owner_user_id : null;
}

function activeStarVoterSql(tripId: string, creatorId: string | null) {
  const eb = expressionBuilder<DB, "trip_idea_stars">();
  const acceptedEditorGrant = eb.exists(
    eb
      .selectFrom("trip_viewers")
      .select("trip_viewers.id")
      .where("trip_viewers.trip_id", "=", tripId)
      .whereRef("trip_viewers.viewer_user_id", "=", "trip_idea_stars.user_id")
      .where("trip_viewers.status", "=", "accepted")
      .where("trip_viewers.role", "in", ["owner", "editor"]),
  );
  if (!creatorId) return acceptedEditorGrant;
  return eb.or([eb("trip_idea_stars.user_id", "=", creatorId), acceptedEditorGrant]);
}

export async function listIdeas(db: Conn, tripId: string, viewerUserId?: string): Promise<TripIdeaWithStarsRow[]> {
  if (!isUuid(tripId)) return [];
  const creatorId = await allowlistedCreatorIdForTrip(db, tripId);
  const starVoter = activeStarVoterSql(tripId, creatorId);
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

export async function getIdeaStarStats(
  db: Conn,
  tripId: string,
  ideaId: string,
  viewerUserId: string,
): Promise<{ star_count: number; starred_by_me: boolean }> {
  const creatorId = await allowlistedCreatorIdForTrip(db, tripId);
  const row = await db
    .selectFrom("trip_idea_stars")
    .select((eb) => [
      eb.fn.countAll<string>().as("star_count"),
      sql<boolean>`coalesce(bool_or(user_id = ${viewerUserId}), false)`.as("starred_by_me"),
    ])
    .where("idea_id", "=", ideaId)
    .where(activeStarVoterSql(tripId, creatorId))
    .executeTakeFirst();
  return {
    star_count: Number(row?.star_count ?? 0),
    starred_by_me: Boolean(row?.starred_by_me),
  };
}

export async function insertIdeaStar(tx: Tx, ideaId: string, userId: string): Promise<boolean> {
  const inserted = await tx
    .insertInto("trip_idea_stars")
    .values({ idea_id: ideaId, user_id: userId })
    .onConflict((oc) => oc.columns(["idea_id", "user_id"]).doNothing())
    .returning("idea_id")
    .executeTakeFirst();
  return Boolean(inserted);
}

export async function deleteIdeaStar(tx: Tx, ideaId: string, userId: string): Promise<boolean> {
  const deleted = await tx
    .deleteFrom("trip_idea_stars")
    .where("idea_id", "=", ideaId)
    .where("user_id", "=", userId)
    .returning("idea_id")
    .executeTakeFirst();
  return Boolean(deleted);
}
