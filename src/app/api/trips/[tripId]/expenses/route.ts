import { route } from "@/server/core/http/route";
import { createTripExpense } from "@/server/modules/trips/expenses.service";
import { createExpenseSchema } from "@/shared/schemas";

type P = { tripId: string };

/** M13: create a standalone trip expense (owner or editor). */
export const POST = route<P, typeof createExpenseSchema>(
  { body: createExpenseSchema, status: 201 },
  ({ db, actor, params, body }) => createTripExpense(db, actor, params.tripId, body),
);
