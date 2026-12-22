import { sql, type Kysely } from "kysely";

/**
 * PLAN-13: what was listed for a place, under a hash of its name and pin, so no row names a place, a trip or a person.
 * A null `hours` is an answer too: not found, or nothing listed.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table place_hours (
      fingerprint text primary key,
      hours text,
      osm_url text,
      country_code text,
      state text,
      checked_at timestamptz not null default now()
    );
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table if exists place_hours;`.execute(db);
}
