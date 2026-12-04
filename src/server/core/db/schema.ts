import type { ColumnType, Generated, Selectable } from "kysely";
import type { ChecklistCategory, ExpenseCategory, IdeaType, ReminderLeadDays } from "@/shared/dto";
import type { Theme } from "@/shared/theme";

/** NUMERIC columns are read as exact decimal strings (pg default parser). */
type Numeric = ColumnType<string, string, string>;
/** DATE and TIMESTAMP (without zone) are read as strings; see db.ts type parsers. */
type DateText = ColumnType<string, string, string>;
type Stamp = ColumnType<Date, Date | string | undefined, Date | string>;

export interface UserTable {
  id: Generated<string>;
  name: string | null;
  /** Null for an account that signed in with WeChat only. */
  email: string | null;
  emailVerified: Date | null;
  image: string | null;
  /** THEME-1: the account's appearance choice; defaults to Instrument. */
  theme: Generated<Theme>;
  /** BOOK-5: opt-in per-account booking-due email reminders (off by default). */
  booking_reminders_enabled: Generated<boolean>;
  /** BOOK-5: how many days before booking_due_date to send an upcoming reminder (1, 3, or 7). */
  reminder_lead_days: Generated<ReminderLeadDays>;
}

export interface AccountTable {
  id: Generated<string>;
  userId: string;
  type: string;
  provider: string;
  providerAccountId: string;
  refresh_token: string | null;
  access_token: string | null;
  expires_at: number | null;
  token_type: string | null;
  scope: string | null;
  id_token: string | null;
  session_state: string | null;
}

export interface SessionTable {
  id: Generated<string>;
  userId: string;
  sessionToken: string;
  expires: Date;
}

export interface VerificationTokenTable {
  identifier: string;
  token: string;
  expires: Date;
}

export interface TripsTable {
  id: Generated<string>;
  /** The creator. Always set when a trip is inserted; null once their account is deleted and the trip stays with other owners. */
  owner_user_id: ColumnType<string | null, string, string | null>;
  title: string;
  destination: string;
  atlas_latitude: Numeric | null;
  atlas_longitude: Numeric | null;
  atlas_source: "catalog" | "owner" | null;
  start_date: DateText;
  end_date: DateText;
  time_zone: string;
  budget_amount: Numeric | null;
  budget_currency: string | null;
  /** DASH-8: the stored full cover image's SHA-256 (hex) and its size in pixels; all three set or all null. */
  cover_hash: string | null;
  cover_width: number | null;
  cover_height: number | null;
  version: Generated<number>;
  created_at: Stamp;
  updated_at: Stamp;
}

/** DASH-8: a trip's cover at two sizes, written only with the `trips.cover_*` columns. */
export interface TripCoversTable {
  trip_id: string;
  full_jpeg: Buffer;
  small_jpeg: Buffer;
  created_at: Generated<Date>;
}

/** PLAN-7: per-day optional headline and reminder note on a trip. */
export interface TripDayNotesTable {
  trip_id: string;
  local_date: DateText;
  title: string | null;
  note: string | null;
  updated_at: Stamp;
}

/** BUDGET-10: per-trip display-only exchange rates (`1 from_currency = rate to_currency`). */
export interface TripExchangeRatesTable {
  trip_id: string;
  from_currency: string;
  to_currency: string;
  rate: Numeric;
  source: "manual" | "reference";
  fetched_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  updated_at: Stamp;
}

/** PREP-1: per-trip packing and pre-trip checklist items. */
export interface TripChecklistItemsTable {
  id: Generated<string>;
  trip_id: string;
  category: Generated<ChecklistCategory>;
  label: string;
  note: string | null;
  packed: Generated<boolean>;
  source: Generated<"manual" | "ai">;
  sort_order: Generated<number>;
  created_at: Stamp;
  updated_at: Stamp;
}

/** IDEA-1: candidate non-flight shortlist separate from live itinerary items. */
export interface TripIdeasTable {
  id: Generated<string>;
  trip_id: string;
  type: IdeaType;
  title: string;
  location: string | null;
  notes: string | null;
  links: ColumnType<Array<{ label: string; url: string }>, string, string>;
  estimated_amount: Numeric | null;
  estimated_currency: string | null;
  source: Generated<"manual" | "ai">;
  created_at: Stamp;
  updated_at: Stamp;
}

/** IDEA-4: collaborative per-user stars on candidate trip ideas. */
export interface TripIdeaStarsTable {
  idea_id: string;
  user_id: string;
  created_at: Stamp;
}

export type ReminderKind = "upcoming" | "due_today" | "overdue";

/** BOOK-6: idempotency log for sent booking-due email reminders. */
export interface BookingReminderLogTable {
  id: Generated<string>;
  user_id: string;
  item_id: string;
  due_date: DateText;
  kind: ReminderKind;
  sent_at: Stamp;
}

export interface TripViewersTable {
  id: Generated<string>;
  trip_id: string;
  /** The address an email invitation was made for; null for an invitation by link. */
  invitee_email_normalized: string | null;
  /** What the owner called someone invited by link; null for an email invitation. Exactly one of the two is set. */
  label: string | null;
  viewer_user_id: string | null;
  /** What the person may do once accepted; viewer unless the owner chose otherwise. */
  role: Generated<"viewer" | "editor" | "owner">;
  status: "pending" | "accepted" | "revoked";
  invitation_token_hash: Buffer | null;
  expires_at: Date | null;
  accepted_at: Date | null;
  revoked_at: Date | null;
  created_at: Stamp;
  updated_at: Stamp;
}

export interface ImportReceiptsTable {
  id: Generated<string>;
  owner_user_id: string;
  idempotency_key: string;
  payload_hash: Buffer | null;
  trip_id: string | null;
  created_at: Stamp;
}

export interface UsageCountsTable {
  day: DateText;
  name: string;
  count: number; // bigint, parsed to a number by the client
}

export type ChatRole = "user" | "assistant";
export type ProposalStatus = "pending" | "applied" | "discarded";
export type AiRunStatus = "running" | "completed" | "failed" | "cancelled";
export type GmailConnectionStatus = "active" | "expired";

/** GMAIL-1, GMAIL-2: per-user encrypted read-only Gmail OAuth credentials. */
export interface UserGmailConnectionsTable {
  user_id: string;
  gmail_email: string;
  access_token_enc: string;
  refresh_token_enc: string;
  access_expires_at: ColumnType<Date, Date | string, Date | string>;
  status: Generated<GmailConnectionStatus>;
  connected_at: Stamp;
  last_used_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
}

/** CHAT-6: persisted in-app AI planner conversation per trip. */
export interface TripChatMessagesTable {
  id: Generated<string>;
  trip_id: string;
  user_id: string | null;
  role: ChatRole;
  content: string;
  metadata_json: ColumnType<unknown | null, string | null | undefined, string | null>;
  created_at: Stamp;
}

/** CHAT-4, CHAT-6: staged AI plan changes rendered on the trip page until applied or discarded. */
export interface TripProposalsTable {
  id: Generated<string>;
  trip_id: string;
  created_by_user_id: string | null;
  message_id: string | null;
  status: Generated<ProposalStatus>;
  summary: string;
  ops_json: ColumnType<unknown, string, string>;
  created_at: Stamp;
  resolved_at: Date | null;
}

/** CHAT-9: detached server-side AI planner background run metadata per trip. */
export interface TripAiRunsTable {
  id: Generated<string>;
  trip_id: string;
  user_id: string | null;
  user_message_id: string | null;
  assistant_message_id: string | null;
  status: AiRunStatus;
  current_step: string | null;
  current_detail: string | null;
  gmail_used: Generated<boolean>;
  error_message: string | null;
  started_at: Stamp;
  updated_at: Stamp;
  finished_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
}

/** CHAT-10: per-user persisted `/trips/new` unsaved trip draft state. */
export interface UserTripDraftsTable {
  user_id: string;
  state_json: ColumnType<unknown, string, string>;
  gmail_used: Generated<boolean>;
  updated_at: Stamp;
}

/** CHAT-10: detached server-side AI planner background runs for `/trips/new` drafts. */
export interface DraftAiRunsTable {
  id: Generated<string>;
  user_id: string;
  status: AiRunStatus;
  current_step: string | null;
  current_detail: string | null;
  gmail_used: Generated<boolean>;
  error_message: string | null;
  started_at: Stamp;
  updated_at: Stamp;
  finished_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
}

export type ItemType = "flight" | "lodging" | "transport" | "meal" | "activity" | "other";
export type BookingStatus = "not_required" | "needs_booking" | "booked";
export type Choice = "earlier" | "later";

export interface PlanItemsTable {
  id: Generated<string>;
  trip_id: string;
  type: ItemType;
  title: string;
  location: string | null;
  notes: string | null;
  links: ColumnType<Array<{ label: string; url: string }>, string, string>;
  map_url: string | null;
  latitude: Numeric | null;
  longitude: Numeric | null;
  /** "lookup" when the map link came from an automatic lookup of the place name (MAP-2); null for a link a person saved. */
  pin_source: "lookup" | null;
  source: "ai" | "manual";
  /** When a person marked this AI draft reviewed (IMPORT-7); null while it is an unverified draft, and for manual items. */
  reviewed_at: Date | null;
  /** When a person first changed this AI item (a pilot measure); null until then, for manual items and copies, and never set by a chat. */
  person_edited_at: Date | null;
  /** Made with Duplicate (PLAN-3): a person's copy, which the pilot's AI item counts leave out. */
  is_copy: Generated<boolean>;
  local_date: DateText | null;
  local_time: string | null;
  time_zone: string | null;
  time_disambiguation: Choice | null;
  duration_minutes: number | null;
  planned_departure_date: DateText | null;
  airline: string | null;
  flight_number: string | null;
  departure_airport_code: string | null;
  departure_local_datetime: DateText | null;
  departure_time_zone: string | null;
  departure_disambiguation: Choice | null;
  arrival_airport_code: string | null;
  arrival_local_datetime: DateText | null;
  arrival_time_zone: string | null;
  arrival_disambiguation: Choice | null;
  booking_status: BookingStatus;
  booking_due_date: DateText | null;
  planned_amount: Numeric | null;
  planned_currency: string | null;
  price_label: "estimate" | "quote" | null;
  price_source: "ai" | "owner" | null;
  /** BUDGET-8: optional actual paid amount, ISO currency, and payment date. */
  paid_amount: Numeric | null;
  paid_currency: string | null;
  paid_date: DateText | null;
  /** M13: optional active trip member who paid for this item. */
  paid_by_user_id: string | null;
  /** BUDGET-8 / GMAIL-6: short copyable booking confirmation code/reference (<= 80 chars). */
  confirmation_ref: string | null;
  deleted_at: Date | null;
  version: Generated<number>;
  created_at: Stamp;
  updated_at: Stamp;
}

/** M13: standalone trip-level expenses not tied to an itinerary stop. */
export interface TripExpensesTable {
  id: Generated<string>;
  trip_id: string;
  title: string;
  category: ExpenseCategory;
  amount: Numeric;
  currency: string;
  expense_date: DateText;
  paid_by_user_id: string | null;
  notes: string | null;
  created_at: Stamp;
  updated_at: Stamp;
  deleted_at: Date | null;
}

export interface DB {
  User: UserTable;
  Account: AccountTable;
  Session: SessionTable;
  VerificationToken: VerificationTokenTable;
  trips: TripsTable;
  trip_covers: TripCoversTable;
  trip_day_notes: TripDayNotesTable;
  trip_exchange_rates: TripExchangeRatesTable;
  trip_checklist_items: TripChecklistItemsTable;
  trip_ideas: TripIdeasTable;
  trip_idea_stars: TripIdeaStarsTable;
  booking_reminder_log: BookingReminderLogTable;
  trip_viewers: TripViewersTable;
  import_receipts: ImportReceiptsTable;
  plan_items: PlanItemsTable;
  trip_expenses: TripExpensesTable;
  usage_counts: UsageCountsTable;
  trip_chat_messages: TripChatMessagesTable;
  trip_proposals: TripProposalsTable;
  trip_ai_runs: TripAiRunsTable;
  user_trip_drafts: UserTripDraftsTable;
  draft_ai_runs: DraftAiRunsTable;
  user_gmail_connections: UserGmailConnectionsTable;
}

export type TripRow = Selectable<TripsTable>;
export type TripDayNoteRow = Selectable<TripDayNotesTable>;
export type TripExchangeRateRow = Selectable<TripExchangeRatesTable>;
export type TripChecklistItemRow = Selectable<TripChecklistItemsTable>;
export type TripIdeaRow = Selectable<TripIdeasTable>;
export type TripIdeaStarRow = Selectable<TripIdeaStarsTable>;
export type BookingReminderLogRow = Selectable<BookingReminderLogTable>;
export type PlanItemRow = Selectable<PlanItemsTable>;
export type TripExpenseRow = Selectable<TripExpensesTable>;
export type TripChatMessageRow = Selectable<TripChatMessagesTable>;
export type TripProposalRow = Selectable<TripProposalsTable>;
export type TripAiRunRow = Selectable<TripAiRunsTable>;
export type UserTripDraftRow = Selectable<UserTripDraftsTable>;
export type DraftAiRunRow = Selectable<DraftAiRunsTable>;
export type UserGmailConnectionRow = Selectable<UserGmailConnectionsTable>;
