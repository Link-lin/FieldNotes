import { route } from "@/server/core/http/route";
import { deleteTripExpense, updateTripExpense } from "@/server/modules/trips/expenses.service";
import { updateExpenseSchema } from "@/shared/schemas";

type P = { tripId: string; expenseId: string };

/** M13: update a standalone trip expense (owner or editor). */
export const PATCH = route<P, typeof updateExpenseSchema>(
  { body: updateExpenseSchema },
  ({ db, actor, params, body }) => updateTripExpense(db, actor, params.tripId, params.expenseId, body),
);

/** M13: soft-delete a standalone trip expense (owner or editor). */
export const DELETE = route<P>({}, ({ db, actor, params }) =>
  deleteTripExpense(db, actor, params.tripId, params.expenseId),
);
