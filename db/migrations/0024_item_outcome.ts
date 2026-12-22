import { sql, type Kysely } from "kysely";

/** PLAN-11: what happened to an event on the road, `done` or `skipped`; null while it is still part of the plan. */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table plan_items
      add column outcome text null check (outcome in ('done', 'skipped'));
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table plan_items drop column if exists outcome;`.execute(db);
}
