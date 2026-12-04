import "server-only";
import { sql } from "kysely";
import type { Conn, Tx } from "@/server/core/db/client";
import type { TripExpenseRow } from "@/server/core/db/schema";
import { normalizeEmail, ownerEmails } from "@/server/core/env";
import { notFound } from "@/server/core/http/errors";
import { isUuid } from "@/server/core/http/request";
import type { ExpenseCategory, Role, TripMemberSummaryDTO } from "@/shared/dto";
import { emailKey } from "@/shared/email";

const ROLE_RANK: Record<Role, number> = { viewer: 0, editor: 1, owner: 2 };

/**
 * M13: returns ONLY the trip's allowlisted creator (`owner_user_id`, if non-null and in `TRIP_OWNER_EMAILS`)
 * and accepted collaborators (`accepted_at IS NOT NULL AND revoked_at IS NULL`) joined to `"User"`.
 * Never exposes raw email addresses, pending invitations, link labels, or revoked users.
 */
export async function listActiveTripMembers(db: Conn, tripId: string): Promise<TripMemberSummaryDTO[]> {
  if (!isUuid(tripId)) return [];

  const [creatorRow, memberRows] = await Promise.all([
    db
      .selectFrom("trips")
      .innerJoin("User", "User.id", "trips.owner_user_id")
      .select([
        "User.id as id",
        "User.email as email",
        sql<string>`coalesce(nullif(trim("User".name), ''), 'Member')`.as("name"),
      ])
      .where("trips.id", "=", tripId)
      .where("trips.owner_user_id", "is not", null)
      .executeTakeFirst(),
    db
      .selectFrom("trip_viewers")
      .innerJoin("User", "User.id", "trip_viewers.viewer_user_id")
      .select([
        "User.id as id",
        sql<string>`coalesce(nullif(trim("User".name), ''), 'Member')`.as("name"),
        "trip_viewers.role as role",
      ])
      .where("trip_viewers.trip_id", "=", tripId)
      .where("trip_viewers.status", "=", "accepted")
      .where("trip_viewers.accepted_at", "is not", null)
      .where("trip_viewers.revoked_at", "is", null)
      .where("trip_viewers.viewer_user_id", "is not", null)
      .execute(),
  ]);

  const byId = new Map<string, { member: TripMemberSummaryDTO; isCreator: boolean }>();
  if (creatorRow?.email && ownerEmails().has(emailKey(normalizeEmail(creatorRow.email)))) {
    byId.set(creatorRow.id, {
      member: { id: creatorRow.id, name: creatorRow.name, role: "owner" },
      isCreator: true,
    });
  }
  for (const row of memberRows) {
    const existing = byId.get(row.id);
    if (!existing || ROLE_RANK[row.role] > ROLE_RANK[existing.member.role]) {
      byId.set(row.id, {
        member: { id: row.id, name: row.name, role: row.role },
        isCreator: existing?.isCreator ?? false,
      });
    }
  }

  return [...byId.values()]
    .sort((a, b) => {
      if (a.isCreator !== b.isCreator) return a.isCreator ? -1 : 1;
      const rankDiff = ROLE_RANK[b.member.role] - ROLE_RANK[a.member.role];
      if (rankDiff !== 0) return rankDiff;
      return a.member.name.localeCompare(b.member.name) || a.member.id.localeCompare(b.member.id);
    })
    .map((entry) => entry.member);
}

/** M13: count of live standalone expenses for a trip. */
export async function countLiveExpenses(db: Conn, tripId: string): Promise<number> {
  const row = await db
    .selectFrom("trip_expenses")
    .select((eb) => eb.fn.countAll<number>().as("n"))
    .where("trip_id", "=", tripId)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  return Number(row?.n ?? 0);
}

/** M13: live standalone expenses for a trip, ordered newest expense date first. */
export async function listLiveExpenses(db: Conn, tripId: string): Promise<TripExpenseRow[]> {
  return db
    .selectFrom("trip_expenses")
    .selectAll()
    .where("trip_id", "=", tripId)
    .where("deleted_at", "is", null)
    .orderBy("expense_date", "desc")
    .orderBy("created_at", "desc")
    .execute();
}

/** Locks and returns one live standalone expense of the trip; 404 when missing or soft-deleted. */
export async function loadExpenseForUpdate(tx: Tx, tripId: string, expenseId: string): Promise<TripExpenseRow> {
  if (!isUuid(expenseId)) throw notFound();
  const row = await tx
    .selectFrom("trip_expenses")
    .selectAll()
    .where("id", "=", expenseId)
    .where("trip_id", "=", tripId)
    .where("deleted_at", "is", null)
    .forUpdate()
    .executeTakeFirst();
  if (!row) throw notFound();
  return row;
}

export type InsertExpenseValues = {
  title: string;
  category: ExpenseCategory;
  amount: string;
  currency: string;
  expense_date: string;
  paid_by_user_id: string | null;
  notes: string | null;
};

export async function insertExpense(tx: Tx, tripId: string, values: InsertExpenseValues): Promise<TripExpenseRow> {
  return tx
    .insertInto("trip_expenses")
    .values({ ...values, trip_id: tripId })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function updateExpenseRow(
  tx: Tx,
  expenseId: string,
  values: Partial<InsertExpenseValues>,
): Promise<TripExpenseRow> {
  return tx
    .updateTable("trip_expenses")
    .set({ ...values, updated_at: sql`now()` })
    .where("id", "=", expenseId)
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function softDeleteExpense(tx: Tx, expenseId: string): Promise<void> {
  await tx
    .updateTable("trip_expenses")
    .set({ deleted_at: sql`now()`, updated_at: sql`now()` })
    .where("id", "=", expenseId)
    .execute();
}
