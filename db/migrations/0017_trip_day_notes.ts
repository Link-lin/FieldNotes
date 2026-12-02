import { sql, type Kysely } from "kysely";

/**
 * PLAN-7: per-day optional headline and reminder note on a trip.
 * Cascade-deletes when the parent trip is deleted (DASH-5).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table trip_day_notes (
      trip_id uuid not null references trips(id) on delete cascade,
      local_date date not null,
      title text check (title is null or char_length(title) between 1 and 120),
      note text check (note is null or char_length(note) between 1 and 2000),
      updated_at timestamptz not null default now(),
      primary key (trip_id, local_date)
    );
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    drop table if exists trip_day_notes;
  `.execute(db);
}
