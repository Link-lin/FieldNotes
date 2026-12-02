import { sql, type Kysely } from "kysely";

/**
 * CHAT-4, CHAT-6: persisted in-app AI planner chat history and staged proposals per trip,
 * replacing the removed external MCP AI connector's OAuth tables (migration 0008).
 *
 * Rollback drops the chat and proposal tables and recreates the four legacy OAuth tables.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table trip_chat_messages (
      id uuid primary key default gen_random_uuid(),
      trip_id uuid not null references trips(id) on delete cascade,
      user_id uuid references "User"(id) on delete set null,
      role text not null check (role in ('user', 'assistant')),
      content text not null check (char_length(content) <= 20000),
      metadata_json jsonb,
      created_at timestamptz not null default now()
    );
    create index trip_chat_messages_trip_idx on trip_chat_messages (trip_id, created_at, id);

    create table trip_proposals (
      id uuid primary key default gen_random_uuid(),
      trip_id uuid not null references trips(id) on delete cascade,
      created_by_user_id uuid references "User"(id) on delete set null,
      message_id uuid references trip_chat_messages(id) on delete set null,
      status text not null default 'pending' check (status in ('pending', 'applied', 'discarded')),
      summary text not null check (char_length(summary) <= 300),
      ops_json jsonb not null,
      created_at timestamptz not null default now(),
      resolved_at timestamptz
    );
    create index trip_proposals_trip_status_idx on trip_proposals (trip_id, status, created_at);

    drop table if exists oauth_tokens;
    drop table if exists oauth_codes;
    drop table if exists oauth_grants;
    drop table if exists oauth_clients;
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    drop table if exists trip_proposals;
    drop table if exists trip_chat_messages;

    create table oauth_clients (
      id uuid primary key default gen_random_uuid(),
      name text not null check (char_length(name) between 1 and 100),
      redirect_uris text[] not null check (cardinality(redirect_uris) between 1 and 5),
      created_at timestamptz not null default now()
    );

    create table oauth_grants (
      id uuid primary key default gen_random_uuid(),
      user_id uuid not null references "User"(id) on delete cascade,
      client_id uuid not null references oauth_clients(id) on delete cascade,
      scope text not null check (scope in ('trips:read', 'trips:read trips:write')),
      resource text not null,
      created_at timestamptz not null default now(),
      last_used_at timestamptz,
      expires_at timestamptz not null,
      revoked_at timestamptz
    );
    create index oauth_grants_user_idx on oauth_grants (user_id) where revoked_at is null;
    create index oauth_grants_client_idx on oauth_grants (client_id);

    create table oauth_codes (
      code_hash bytea primary key,
      grant_id uuid not null references oauth_grants(id) on delete cascade,
      redirect_uri text not null,
      code_challenge text not null,
      expires_at timestamptz not null,
      used_at timestamptz
    );
    create index oauth_codes_grant_idx on oauth_codes (grant_id);

    create table oauth_tokens (
      token_hash bytea primary key,
      grant_id uuid not null references oauth_grants(id) on delete cascade,
      kind text not null check (kind in ('access', 'refresh')),
      scope text not null check (scope in ('trips:read', 'trips:read trips:write')),
      expires_at timestamptz not null,
      used_at timestamptz
    );
    create index oauth_tokens_grant_idx on oauth_tokens (grant_id);
  `.execute(db);
}
