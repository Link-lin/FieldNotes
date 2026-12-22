import "server-only";
import type { Kysely } from "kysely";
import { requireTripEditor } from "@/server/auth/access";
import type { Actor } from "@/server/auth/actor";
import type { Conn, Tx } from "@/server/core/db/client";
import type { DB, TripExpenseRow } from "@/server/core/db/schema";
import { HttpError, invalid } from "@/server/core/http/errors";
import type { TripExpenseDTO } from "@/shared/dto";
import { trimAmount } from "@/shared/money";
import type { CreateExpenseInput, UpdateExpenseInput } from "@/shared/schemas";
import { alreadySaved, claimDeviceId } from "./device-ids";
import * as repo from "./expenses.repository";
import { bumpTripVersion } from "./trips.repository";

export const MAX_TRIP_EXPENSES = 500;
const iso = (v: Date | string) => new Date(v).toISOString();

export const expenseDto = (row: TripExpenseRow): TripExpenseDTO => ({
  id: row.id,
  title: row.title,
  category: row.category,
  amount: trimAmount(row.amount),
  currency: row.currency,
  expenseDate: row.expense_date,
  paidByUserId: row.paid_by_user_id,
  notes: row.notes,
  createdAt: iso(row.created_at),
  updatedAt: iso(row.updated_at),
});

/** M13: verifies `paidByUserId` belongs to the trip's active members (owner or accepted collaborator). */
export async function validatePaidByUserId(
  db: Conn,
  tripId: string,
  paidByUserId: string | null | undefined,
  path = "paidByUserId",
): Promise<string | null> {
  if (paidByUserId == null) return null;
  if (!(await repo.listActiveTripMembers(db, tripId)).some((m) => m.id === paidByUserId))
    throw invalid([{ path, code: "invalid", message: "Choose an active member of this trip." }]);
  return paidByUserId;
}

const withExpenseTx = <T>(db: Kysely<DB>, actor: Actor, tripId: string, fn: (tx: Tx, id: string) => Promise<T>) =>
  db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    const res = await fn(tx, trip.id);
    await bumpTripVersion(tx, trip.id);
    return res;
  });

export const createTripExpense = (
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  input: CreateExpenseInput & { id?: string },
): Promise<TripExpenseDTO> =>
  withExpenseTx(db, actor, tripId, async (tx, id) => {
    if (input.id && (await claimDeviceId(tx, id, "expense", input.id))) {
      const sent = await repo.findExpense(tx, id, input.id);
      if (!sent) throw alreadySaved();
      return expenseDto(sent);
    }
    if ((await repo.countLiveExpenses(tx, id)) >= MAX_TRIP_EXPENSES)
      throw new HttpError(409, "expense_cap", `A trip can have at most ${MAX_TRIP_EXPENSES} expenses.`);
    return expenseDto(
      await repo.insertExpense(tx, id, {
        ...(input.id && { id: input.id }),
        title: input.title,
        category: input.category,
        amount: trimAmount(input.amount),
        currency: input.currency,
        expense_date: input.expenseDate,
        paid_by_user_id: await validatePaidByUserId(tx, id, input.paidByUserId, "paidByUserId"),
        notes: input.notes ?? null,
      }),
    );
  });

export const updateTripExpense = (
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  expenseId: string,
  input: UpdateExpenseInput,
): Promise<TripExpenseDTO> =>
  withExpenseTx(db, actor, tripId, async (tx, id) => {
    const current = await repo.loadExpenseForUpdate(tx, id, expenseId);
    const paidByUserId =
      input.paidByUserId != null && input.paidByUserId !== current.paid_by_user_id
        ? await validatePaidByUserId(tx, id, input.paidByUserId, "paidByUserId")
        : input.paidByUserId;
    return expenseDto(
      await repo.updateExpenseRow(tx, current.id, {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.category !== undefined ? { category: input.category } : {}),
        ...(input.amount !== undefined ? { amount: trimAmount(input.amount) } : {}),
        ...(input.currency !== undefined ? { currency: input.currency } : {}),
        ...(input.expenseDate !== undefined ? { expense_date: input.expenseDate } : {}),
        ...(paidByUserId !== undefined ? { paid_by_user_id: paidByUserId } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
      }),
    );
  });

export const deleteTripExpense = (db: Kysely<DB>, actor: Actor, tripId: string, expenseId: string): Promise<void> =>
  withExpenseTx(db, actor, tripId, async (tx, id) => {
    const current = await repo.loadExpenseForUpdate(tx, id, expenseId);
    await repo.softDeleteExpense(tx, current.id);
  });
