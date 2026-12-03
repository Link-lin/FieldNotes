import { sql, type Kysely } from "kysely";

/**
 * Milestone 3 (PREP-1..3, IDEA-1..2, BOOK-5..6, BUDGET-8..9, GMAIL-6):
 * - `trip_checklist_items`: per-trip packing and pre-trip checklist
 * - `trip_ideas`: candidate non-flight shortlist separate from live itinerary
 * - `plan_items`: optional recorded paid spend (`paid_amount`, `paid_currency`, `paid_date`) and `confirmation_ref`
 * - `"User"`: opt-in booking reminder toggle and lead-time preference
 * - `booking_reminder_log`: per-(user, item, due_date, kind) idempotency log
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table trip_checklist_items (
      id uuid primary key default gen_random_uuid(),
      trip_id uuid not null references trips(id) on delete cascade,
      category text not null default 'other'
        check (category in ('documents','clothing','tech','health','gear','pre_trip','other')),
      label text not null check (char_length(label) between 1 and 200),
      note text null check (note is null or char_length(note) between 1 and 500),
      packed boolean not null default false,
      source text not null default 'manual' check (source in ('manual','ai')),
      sort_order integer not null default 0,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );
  `.execute(db);

  await sql`
    create index trip_checklist_items_trip_order_idx
      on trip_checklist_items (trip_id, category, sort_order, created_at);
  `.execute(db);

  await sql`
    create table trip_ideas (
      id uuid primary key default gen_random_uuid(),
      trip_id uuid not null references trips(id) on delete cascade,
      type text not null check (type in ('lodging','transport','meal','activity','other')),
      title text not null check (char_length(title) between 1 and 200),
      location text null check (location is null or char_length(location) between 1 and 500),
      notes text null check (notes is null or char_length(notes) between 1 and 5000),
      links jsonb not null default '[]'::jsonb,
      estimated_amount numeric(14,2) null,
      estimated_currency char(3) null,
      source text not null default 'manual' check (source in ('manual','ai')),
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      constraint trip_ideas_estimated_price_paired
        check ((estimated_amount is null) = (estimated_currency is null)),
      constraint trip_ideas_estimated_amount_nonneg
        check (estimated_amount is null or estimated_amount >= 0)
    );
  `.execute(db);

  await sql`
    create index trip_ideas_trip_created_idx
      on trip_ideas (trip_id, created_at);
  `.execute(db);

  await sql`
    alter table plan_items
      add column paid_amount numeric(14,2) null,
      add column paid_currency char(3) null,
      add column paid_date date null,
      add column confirmation_ref text null,
      add constraint plan_items_paid_fields_paired
        check (((paid_amount is null) = (paid_currency is null)) and ((paid_amount is null) = (paid_date is null))),
      add constraint plan_items_paid_amount_nonneg
        check (paid_amount is null or paid_amount >= 0),
      add constraint plan_items_confirmation_ref_len
        check (confirmation_ref is null or char_length(confirmation_ref) between 1 and 80);
  `.execute(db);

  await sql`
    alter table "User"
      add column booking_reminders_enabled boolean not null default false,
      add column reminder_lead_days integer not null default 3
        constraint user_reminder_lead_days_check check (reminder_lead_days in (1, 3, 7));
  `.execute(db);

  await sql`
    create table booking_reminder_log (
      id uuid primary key default gen_random_uuid(),
      user_id uuid not null references "User"(id) on delete cascade,
      item_id uuid not null references plan_items(id) on delete cascade,
      due_date date not null,
      kind text not null check (kind in ('upcoming','due_today','overdue')),
      sent_at timestamptz not null default now()
    );
  `.execute(db);

  await sql`
    create unique index booking_reminder_log_unique_idx
      on booking_reminder_log (user_id, item_id, due_date, kind);
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop table if exists booking_reminder_log;`.execute(db);

  await sql`
    alter table "User"
      drop constraint if exists user_reminder_lead_days_check,
      drop column if exists reminder_lead_days,
      drop column if exists booking_reminders_enabled;
  `.execute(db);

  await sql`
    alter table plan_items
      drop constraint if exists plan_items_confirmation_ref_len,
      drop constraint if exists plan_items_paid_amount_nonneg,
      drop constraint if exists plan_items_paid_fields_paired,
      drop column if exists confirmation_ref,
      drop column if exists paid_date,
      drop column if exists paid_currency,
      drop column if exists paid_amount;
  `.execute(db);

  await sql`drop table if exists trip_ideas;`.execute(db);
  await sql`drop table if exists trip_checklist_items;`.execute(db);
}
