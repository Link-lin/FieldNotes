import { sql, type Kysely } from "kysely";

/**
 * THEME-1 to THEME-3: each account chooses Paper, Instrument or Archipelago, defaulting to Instrument.
 * The Auth.js adapter neither reads nor writes this column.
 *
 * Rollback drops the column (and its check constraint), losing only the theme choice.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table "User"
      add column theme text not null default 'instrument'
      constraint user_theme_valid check (theme in ('paper', 'instrument', 'archipelago'))
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table "User" drop column if exists theme`.execute(db);
}
