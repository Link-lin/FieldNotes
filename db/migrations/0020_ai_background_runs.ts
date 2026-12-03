import { sql, type Kysely } from "kysely";

/**
 * CHAT-9: detached server-side AI planner background runs per trip.
 * Stores non-sensitive run lifecycle metadata only (never prompts, email bodies, or subjects).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table trip_ai_runs (
      id uuid primary key default gen_random_uuid(),
      trip_id uuid not null references trips(id) on delete cascade,
      user_id uuid null references "User"(id) on delete set null,
      user_message_id uuid null references trip_chat_messages(id) on delete set null,
      assistant_message_id uuid null references trip_chat_messages(id) on delete set null,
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
    create unique index trip_ai_runs_one_running_per_trip
      on trip_ai_runs (trip_id)
      where status = 'running';
  `.execute(db);

  await sql`
    create index trip_ai_runs_trip_started_idx
      on trip_ai_runs (trip_id, started_at desc);
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table if exists trip_ai_runs;`.execute(db);
}
