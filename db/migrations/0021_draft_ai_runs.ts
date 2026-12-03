import { sql, type Kysely } from "kysely";

/**
 * CHAT-10: server-persisted `/trips/new` draft workspace and detached draft AI planner runs.
 * Stores per-user draft state and non-sensitive run lifecycle metadata (never raw emails or prompts).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table user_trip_drafts (
      user_id uuid primary key references "User"(id) on delete cascade,
      state_json jsonb not null,
      gmail_used boolean not null default false,
      updated_at timestamptz not null default now()
    );
  `.execute(db);

  await sql`
    create table draft_ai_runs (
      id uuid primary key default gen_random_uuid(),
      user_id uuid not null references "User"(id) on delete cascade,
      status text not null check (status in ('running', 'completed', 'failed', 'cancelled')),
      current_step text null,
      current_detail text null,
      gmail_used boolean not null default false,
      error_message text null,
      started_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      finished_at timestamptz null
    );
  `.execute(db);

  await sql`
    create unique index draft_ai_runs_one_running_per_user
      on draft_ai_runs (user_id)
      where status = 'running';
  `.execute(db);

  await sql`
    create index draft_ai_runs_user_started_idx
      on draft_ai_runs (user_id, started_at desc);
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table if exists draft_ai_runs;`.execute(db);
  await sql`drop table if exists user_trip_drafts;`.execute(db);
}
