import { sql, type Kysely } from "kysely";

/**
 * GMAIL-1, GMAIL-2: per-user read-only Gmail OAuth connection storing AES-256-GCM encrypted
 * access and refresh tokens. Cascade-deletes when the user account is deleted (ACCESS-10).
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table user_gmail_connections (
      user_id uuid primary key references "User"(id) on delete cascade,
      gmail_email text not null check (char_length(gmail_email) between 3 and 320),
      access_token_enc text not null,
      refresh_token_enc text not null,
      access_expires_at timestamptz not null,
      status text not null default 'active' check (status in ('active', 'expired')),
      connected_at timestamptz not null default now(),
      last_used_at timestamptz
    );
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    drop table if exists user_gmail_connections;
  `.execute(db);
}
