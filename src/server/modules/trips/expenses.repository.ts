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
const displayName = () => sql<string>`coalesce(nullif(trim("User".name), ''), 'Member')`.as("name");

/** M13: returns ONLY the trip's allowlisted creator and accepted collaborators joined to `"User"`. */
export async function listActiveTripMembers(db: Conn, tripId: string): Promise<TripMemberSummaryDTO[]> {
  if (!isUuid(tripId)) return [];
  const [creatorRow, memberRows] = await Promise.all([
    db
      .selectFrom("trips")
      .innerJoin("User", "User.id", "trips.owner_user_id")
      .select(["User.id as id", "User.email as email", displayName()])
      .where("trips.id", "=", tripId)
      .where("trips.owner_user_id", "is not", null)
      .executeTakeFirst(),
    db
      .selectFrom("trip_viewers")
      .innerJoin("User", "User.id", "trip_viewers.viewer_user_id")
      .select(["User.id as id", displayName(), "trip_viewers.role as role"])
      .where("trip_viewers.trip_id", "=", tripId)
      .where("trip_viewers.status", "=", "accepted")
      .where("trip_viewers.accepted_at", "is not", null)
      .where("trip_viewers.revoked_at", "is", null)
      .where("trip_viewers.viewer_user_id", "is not", null)
      .execute(),
  ]);

  const byId = new Map<string, { member: TripMemberSummaryDTO; isCreator: boolean }>();
  if (creatorRow?.email && ownerEmails().has(emailKey(normalizeEmail(creatorRow.email))))
    byId.set(creatorRow.id, { member: { id: creatorRow.id, name: creatorRow.name, role: "owner" }, isCreator: true });
  for (const row of memberRows) {
    const existing = byId.get(row.id);
    if (!existing || ROLE_RANK[row.role] > ROLE_RANK[existing.member.role])
      byId.set(row.id, {
        member: { id: row.id, name: row.name, role: row.role },
        isCreator: existing?.isCreator ?? false,
      });
  }
  return [...byId.values()]
    .sort(
      (a, b) =>
        (a.isCreator !== b.isCreator ? (a.isCreator ? -1 : 1) : 0) ||
        ROLE_RANK[b.member.role] - ROLE_RANK[a.member.role] ||
        a.member.name.localeCompare(b.member.name) ||
        a.member.id.localeCompare(b.member.id),
    )
    .map((e) => e.member);
}

export async function countLiveExpenses(db: Conn, tripId: string): Promise<number> {
  const row = await db
    .selectFrom("trip_expenses")
    .select((eb) => eb.fn.countAll<number>().as("n"))
    .where("trip_id", "=", tripId)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  return Number(row?.n ?? 0);
}

export const listLiveExpenses = (db: Conn, tripId: string): Promise<TripExpenseRow[]> =>
  db
    .selectFrom("trip_expenses")
    .selectAll()
    .where("trip_id", "=", tripId)
    .where("deleted_at", "is", null)
    .orderBy("expense_date", "desc")
    .orderBy("created_at", "desc")
    .execute();

/** An expense of the trip, deleted or not. */
export const findExpense = (db: Conn, tripId: string, expenseId: string) =>
  db
    .selectFrom("trip_expenses")
    .selectAll()
    .where("id", "=", expenseId)
    .where("trip_id", "=", tripId)
    .executeTakeFirst();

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

export const insertExpense = (tx: Tx, tripId: string, values: InsertExpenseValues): Promise<TripExpenseRow> =>
  tx
    .insertInto("trip_expenses")
    .values({ ...values, trip_id: tripId })
    .returningAll()
    .executeTakeFirstOrThrow();

export const updateExpenseRow = (
  tx: Tx,
  expenseId: string,
  values: Partial<InsertExpenseValues>,
): Promise<TripExpenseRow> =>
  tx
    .updateTable("trip_expenses")
    .set({ ...values, updated_at: sql`now()` })
    .where("id", "=", expenseId)
    .returningAll()
    .executeTakeFirstOrThrow();

export async function softDeleteExpense(tx: Tx, expenseId: string): Promise<void> {
  await tx
    .updateTable("trip_expenses")
    .set({ deleted_at: sql`now()`, updated_at: sql`now()` })
    .where("id", "=", expenseId)
    .execute();
}
