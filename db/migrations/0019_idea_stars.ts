import { sql, type Kysely } from "kysely";

/**
 * Milestone 6 (IDEA-4):
 * - `trip_idea_stars`: collaborative per-user stars on candidate trip ideas (`primary key (idea_id, user_id)`).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table trip_idea_stars (
      idea_id uuid not null references trip_ideas(id) on delete cascade,
      user_id uuid not null references "User"(id) on delete cascade,
      created_at timestamptz not null default now(),
      primary key (idea_id, user_id)
    );
  `.execute(db);

  await sql`
    create index trip_idea_stars_user_id_idx
      on trip_idea_stars (user_id);
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table if exists trip_idea_stars;`.execute(db);
}
