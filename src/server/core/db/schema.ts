import type { ColumnType, Generated, Selectable } from "kysely";
import type { ChecklistCategory, ExpenseCategory, IdeaType, ItemOutcome, ReminderLeadDays } from "@/shared/dto";
import type { Theme } from "@/shared/theme";

type Numeric = ColumnType<string, string, string>;
type DateText = ColumnType<string, string, string>;
type Stamp = ColumnType<Date, Date | string | undefined, Date | string>;
type OptStamp = ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
type JsonCol<T = unknown> = ColumnType<T, string, string>;
type LinksCol = JsonCol<Array<{ label: string; url: string }>>;

export interface UserTable {
  id: Generated<string>;
  name: string | null;
  email: string | null;
  emailVerified: Date | null;
  image: string | null;
  theme: Generated<Theme>;
  booking_reminders_enabled: Generated<boolean>;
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
  cover_hash: string | null;
  cover_width: number | null;
  cover_height: number | null;
  version: Generated<number>;
  created_at: Stamp;
  updated_at: Stamp;
}

export interface TripCoversTable {
  trip_id: string;
  full_jpeg: Buffer;
  small_jpeg: Buffer;
  created_at: Generated<Date>;
}

export interface TripDayNotesTable {
  trip_id: string;
  local_date: DateText;
  title: string | null;
  note: string | null;
  updated_at: Stamp;
}

export interface TripExchangeRatesTable {
  trip_id: string;
  from_currency: string;
  to_currency: string;
  rate: Numeric;
  source: "manual" | "reference";
  fetched_at: OptStamp;
  updated_at: Stamp;
}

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

export interface TripIdeasTable {
  id: Generated<string>;
  trip_id: string;
  type: IdeaType;
  title: string;
  location: string | null;
  notes: string | null;
  links: LinksCol;
  estimated_amount: Numeric | null;
  estimated_currency: string | null;
  source: Generated<"manual" | "ai">;
  created_at: Stamp;
  updated_at: Stamp;
}

export interface TripIdeaStarsTable {
  idea_id: string;
  user_id: string;
  created_at: Stamp;
}

export type ReminderKind = "upcoming" | "due_today" | "overdue";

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
  invitee_email_normalized: string | null;
  label: string | null;
  viewer_user_id: string | null;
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
  count: number;
}

export type ChatRole = "user" | "assistant";
export type ProposalStatus = "pending" | "applied" | "discarded";
export type AiRunStatus = "running" | "completed" | "failed" | "cancelled";
export type GmailConnectionStatus = "active" | "expired";

export interface UserGmailConnectionsTable {
  user_id: string;
  gmail_email: string;
  access_token_enc: string;
  refresh_token_enc: string;
  access_expires_at: ColumnType<Date, Date | string, Date | string>;
  status: Generated<GmailConnectionStatus>;
  connected_at: Stamp;
  last_used_at: OptStamp;
}

export interface TripChatMessagesTable {
  id: Generated<string>;
  trip_id: string;
  user_id: string | null;
  role: ChatRole;
  content: string;
  metadata_json: ColumnType<unknown | null, string | null | undefined, string | null>;
  created_at: Stamp;
}

export interface TripProposalsTable {
  id: Generated<string>;
  trip_id: string;
  created_by_user_id: string | null;
  message_id: string | null;
  status: Generated<ProposalStatus>;
  summary: string;
  ops_json: JsonCol;
  created_at: Stamp;
  resolved_at: Date | null;
}

interface AiRunBaseCols {
  id: Generated<string>;
  status: AiRunStatus;
  current_step: string | null;
  current_detail: string | null;
  gmail_used: Generated<boolean>;
  error_message: string | null;
  started_at: Stamp;
  updated_at: Stamp;
  finished_at: OptStamp;
}

export interface TripAiRunsTable extends AiRunBaseCols {
  trip_id: string;
  user_id: string | null;
  user_message_id: string | null;
  assistant_message_id: string | null;
}

export interface DraftAiRunsTable extends AiRunBaseCols {
  user_id: string;
}

export interface UserTripDraftsTable {
  user_id: string;
  state_json: JsonCol;
  gmail_used: Generated<boolean>;
  updated_at: Stamp;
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
  links: LinksCol;
  map_url: string | null;
  latitude: Numeric | null;
  longitude: Numeric | null;
  pin_source: "lookup" | null;
  source: "ai" | "manual";
  reviewed_at: Date | null;
  outcome: ItemOutcome | null;
  person_edited_at: Date | null;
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
  paid_amount: Numeric | null;
  paid_currency: string | null;
  paid_date: DateText | null;
  paid_by_user_id: string | null;
  confirmation_ref: string | null;
  deleted_at: Date | null;
  version: Generated<number>;
  created_at: Stamp;
  updated_at: Stamp;
}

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

export interface DeviceIdsTable {
  id: string;
  trip_id: string;
  kind: "event" | "idea" | "expense";
  created_at: Generated<Date>;
}

export interface PlaceHoursTable {
  fingerprint: string;
  hours: string | null;
  osm_url: string | null;
  country_code: string | null;
  state: string | null;
  checked_at: Stamp;
}

export interface DB {
  place_hours: PlaceHoursTable;
  device_ids: DeviceIdsTable;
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
