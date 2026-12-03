import "server-only";
import { sql } from "kysely";
import type { Conn, Tx } from "@/server/core/db/client";
import type { TripExchangeRateRow } from "@/server/core/db/schema";

/** SQL for per-trip display-only exchange rates (BUDGET-10). No access checks here: services call auth/access first. */

export async function listExchangeRates(db: Conn, tripId: string): Promise<TripExchangeRateRow[]> {
  return db
    .selectFrom("trip_exchange_rates")
    .selectAll()
    .where("trip_id", "=", tripId)
    .orderBy("from_currency", "asc")
    .orderBy("to_currency", "asc")
    .execute();
}

export type ExchangeRateUpsertEntry = {
  fromCurrency: string;
  toCurrency: string;
  rate: string;
  source: "manual" | "reference";
  fetchedAt: Date | null;
};

export async function upsertExchangeRates(
  tx: Tx,
  tripId: string,
  entries: readonly ExchangeRateUpsertEntry[],
  now = new Date(),
): Promise<TripExchangeRateRow[]> {
  if (entries.length === 0) return [];
  return tx
    .insertInto("trip_exchange_rates")
    .values(
      entries.map((entry) => ({
        trip_id: tripId,
        from_currency: entry.fromCurrency,
        to_currency: entry.toCurrency,
        rate: entry.rate,
        source: entry.source,
        fetched_at: entry.fetchedAt,
        updated_at: now,
      })),
    )
    .onConflict((oc) =>
      oc.columns(["trip_id", "from_currency", "to_currency"]).doUpdateSet({
        rate: sql`excluded.rate`,
        source: sql`excluded.source`,
        fetched_at: sql`excluded.fetched_at`,
        updated_at: sql`excluded.updated_at`,
      }),
    )
    .returningAll()
    .execute();
}

export async function deleteExchangeRate(
  tx: Tx,
  tripId: string,
  fromCurrency: string,
  toCurrency?: string,
): Promise<number> {
  let query = tx
    .deleteFrom("trip_exchange_rates")
    .where("trip_id", "=", tripId)
    .where("from_currency", "=", fromCurrency);
  if (toCurrency !== undefined) {
    query = query.where("to_currency", "=", toCurrency);
  }
  const deleted = await query.returning("from_currency").execute();
  return deleted.length;
}

/**
 * Removes saved rates that no longer target `nextBudgetCurrency` (or invert it) when a trip's
 * budget currency changes or its budget is cleared.
 */
export async function pruneStaleExchangeRatesForBudget(
  tx: Tx,
  tripId: string,
  nextBudgetCurrency: string | null,
): Promise<number> {
  let query = tx.deleteFrom("trip_exchange_rates").where("trip_id", "=", tripId);
  if (nextBudgetCurrency !== null) {
    query = query.where((eb) =>
      eb.or([eb("to_currency", "!=", nextBudgetCurrency), eb("from_currency", "=", nextBudgetCurrency)]),
    );
  }
  const deleted = await query.returning("from_currency").execute();
  return deleted.length;
}
