import { sql, type Kysely } from "kysely";

/**
 * M13: standalone trip expenses (`trip_expenses`) and collaborator payment attribution
 * (`paid_by_user_id` on `plan_items` and `trip_expenses`).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table plan_items
      add column paid_by_user_id uuid null references "User"(id) on delete set null,
      add constraint plan_items_paid_by_requires_paid check (paid_by_user_id is null or paid_amount is not null);
  `.execute(db);

  await sql`
    create table trip_expenses (
      id uuid primary key default gen_random_uuid(),
      trip_id uuid not null references trips(id) on delete cascade,
      title text not null check (length(trim(title)) between 1 and 160),
      category text not null check (category in ('transport', 'food', 'lodging', 'activity', 'shopping', 'other')),
      amount numeric(14, 2) not null check (amount >= 0),
      currency text not null check (currency ~ '^[A-Z]{3}$'),
      expense_date text not null check (expense_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
      paid_by_user_id uuid null references "User"(id) on delete set null,
      notes text null check (notes is null or length(notes) <= 500),
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      deleted_at timestamptz null
    );
  `.execute(db);

  await sql`
    create index trip_expenses_trip_live_idx
      on trip_expenses (trip_id, expense_date desc)
      where deleted_at is null;
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    drop index if exists trip_expenses_trip_live_idx;
  `.execute(db);

  await sql`
    drop table if exists trip_expenses;
  `.execute(db);

  await sql`
    alter table plan_items
      drop constraint if exists plan_items_paid_by_requires_paid,
      drop column if exists paid_by_user_id;
  `.execute(db);
}
