import "server-only";
import type { Kysely } from "kysely";
import { requireTripEditor } from "@/server/auth/access";
import type { Actor } from "@/server/auth/actor";
import type { Conn } from "@/server/core/db/client";
import type { DB, TripExpenseRow } from "@/server/core/db/schema";
import { HttpError, invalid } from "@/server/core/http/errors";
import type { TripExpenseDTO } from "@/shared/dto";
import { trimAmount } from "@/shared/money";
import type { CreateExpenseInput, UpdateExpenseInput } from "@/shared/schemas";
import * as repo from "./expenses.repository";
import { bumpTripVersion } from "./trips.repository";

export const MAX_TRIP_EXPENSES = 500;

const iso = (v: Date | string) => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());

export function expenseDto(row: TripExpenseRow): TripExpenseDTO {
  return {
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
  };
}

/**
 * M13: verifies `paidByUserId` belongs to the trip's active members (owner or accepted collaborator).
 * Returns `null` when unassigned, or throws 422 (`invalid`) on `path` when invalid.
 */
export async function validatePaidByUserId(
  db: Conn,
  tripId: string,
  paidByUserId: string | null | undefined,
  path = "paidByUserId",
): Promise<string | null> {
  if (paidByUserId === null || paidByUserId === undefined) return null;
  const members = await repo.listActiveTripMembers(db, tripId);
  if (!members.some((m) => m.id === paidByUserId)) {
    throw invalid([{ path, code: "invalid", message: "Choose an active member of this trip." }]);
  }
  return paidByUserId;
}

/** M13: create a standalone trip expense (owner or editor), validating `paidByUserId` and bumping `trips.version`. */
export async function createTripExpense(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  input: CreateExpenseInput,
): Promise<TripExpenseDTO> {
  return db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    if ((await repo.countLiveExpenses(tx, trip.id)) >= MAX_TRIP_EXPENSES) {
      throw new HttpError(409, "expense_cap", `A trip can have at most ${MAX_TRIP_EXPENSES} expenses.`);
    }
    const paidByUserId = await validatePaidByUserId(tx, trip.id, input.paidByUserId, "paidByUserId");
    const row = await repo.insertExpense(tx, trip.id, {
      title: input.title,
      category: input.category,
      amount: trimAmount(input.amount),
      currency: input.currency,
      expense_date: input.expenseDate,
      paid_by_user_id: paidByUserId,
      notes: input.notes ?? null,
    });
    await bumpTripVersion(tx, trip.id);
    return expenseDto(row);
  });
}

/** M13: update a standalone trip expense (owner or editor), validating `paidByUserId` and bumping `trips.version`. */
export async function updateTripExpense(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  expenseId: string,
  input: UpdateExpenseInput,
): Promise<TripExpenseDTO> {
  return db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    const current = await repo.loadExpenseForUpdate(tx, trip.id, expenseId);
    const paidByUserId =
      input.paidByUserId !== undefined
        ? input.paidByUserId !== null && input.paidByUserId !== current.paid_by_user_id
          ? await validatePaidByUserId(tx, trip.id, input.paidByUserId, "paidByUserId")
          : input.paidByUserId
        : undefined;
    const row = await repo.updateExpenseRow(tx, current.id, {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.category !== undefined ? { category: input.category } : {}),
      ...(input.amount !== undefined ? { amount: trimAmount(input.amount) } : {}),
      ...(input.currency !== undefined ? { currency: input.currency } : {}),
      ...(input.expenseDate !== undefined ? { expense_date: input.expenseDate } : {}),
      ...(paidByUserId !== undefined ? { paid_by_user_id: paidByUserId } : {}),
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
    });
    await bumpTripVersion(tx, trip.id);
    return expenseDto(row);
  });
}

/** M13: soft-delete a standalone trip expense (owner or editor) and bump `trips.version`. */
export async function deleteTripExpense(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  expenseId: string,
): Promise<void> {
  await db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    const current = await repo.loadExpenseForUpdate(tx, trip.id, expenseId);
    await repo.softDeleteExpense(tx, current.id);
    await bumpTripVersion(tx, trip.id);
  });
}
