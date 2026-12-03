import { sql, type Kysely } from "kysely";

/**
 * BUDGET-10: per-trip display-only exchange rates (`1 from_currency = rate to_currency`).
 * Cascade-deletes when the parent trip is deleted (DASH-5).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table trip_exchange_rates (
      trip_id uuid not null references trips(id) on delete cascade,
      from_currency text not null,
      to_currency text not null,
      rate numeric(20, 10) not null check (rate > 0),
      source text not null check (source in ('manual', 'reference')),
      fetched_at timestamptz null,
      updated_at timestamptz not null default now(),
      primary key (trip_id, from_currency, to_currency),
      constraint trip_exchange_rates_distinct_currencies check (from_currency <> to_currency)
    );
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    drop table if exists trip_exchange_rates;
  `.execute(db);
}
