import { sql, type Kysely } from "kysely";

/**
 * TRIP-13: the ids that devices gave to what they created, so a create sent twice makes one thing, even after that
 * thing was changed, deleted or, for an idea, turned into something else.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table device_ids (
      id uuid primary key,
      trip_id uuid not null references trips(id) on delete cascade,
      kind text not null check (kind in ('event', 'idea', 'expense')),
      created_at timestamptz not null default now()
    );
    create index device_ids_trip on device_ids(trip_id);
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table if exists device_ids;`.execute(db);
}
