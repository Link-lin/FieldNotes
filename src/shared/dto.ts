import type { ActiveAiRunDTO, TripProposalDTO } from "./ai-chat";
import type { TripStatus, DueState, Disambiguation } from "./time";

export type Role = "owner" | "editor" | "viewer";
export type ItemType = "flight" | "lodging" | "transport" | "meal" | "activity" | "other";
export type BookingStatus = "not_required" | "needs_booking" | "booked";
export type MoneyDTO = { amount: string; currency: string };
export type LatLon = { latitude: number; longitude: number };

/** PREP-1: structured packing & pre-trip checklist categories. */
export const CHECKLIST_CATEGORIES = ["documents", "clothing", "tech", "health", "gear", "pre_trip", "other"] as const;
export type ChecklistCategory = (typeof CHECKLIST_CATEGORIES)[number];

export type ChecklistItemDTO = {
  id: string;
  category: ChecklistCategory;
  label: string;
  note: string | null;
  packed: boolean;
  source: "manual" | "ai";
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
};

/** IDEA-1: non-flight candidate item types for the Ideas shortlist. */
export const IDEA_TYPES = ["lodging", "transport", "meal", "activity", "other"] as const;
export type IdeaType = (typeof IDEA_TYPES)[number];

export type TripIdeaDTO = {
  id: string;
  type: IdeaType;
  title: string;
  location: string | null;
  notes: string | null;
  links: Array<{ label: string; url: string }>;
  estimatedPrice: MoneyDTO | null;
  source: "manual" | "ai";
  starCount: number;
  starredByMe: boolean;
  createdAt: string;
  updatedAt: string;
};

export type IdeaStarResultDTO = {
  ideaId: string;
  starCount: number;
  starredByMe: boolean;
};

/** M13: standalone trip expense categories and collaborator payment attribution. */
export const EXPENSE_CATEGORIES = ["transport", "food", "lodging", "activity", "shopping", "other"] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export type TripMemberSummaryDTO = {
  id: string;
  name: string;
  role: Role;
};

/** BUDGET-8: recorded actual payment on an itinerary item. */
export type PaidPriceDTO = {
  amount: string;
  currency: string;
  paidDate: string;
  paidByUserId?: string | null;
};

export type TripExpenseDTO = {
  id: string;
  title: string;
  category: ExpenseCategory;
  amount: string;
  currency: string;
  expenseDate: string;
  paidByUserId: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
};

export type PaidByMemberTotalDTO = {
  userId: string | null;
  name: string;
  totals: Array<{ currency: string; total: string; count: number }>;
  convertedTotal: string | null;
  convertedCurrency: string | null;
  missingCurrencies: string[];
};

/** BUDGET-8: exact per-currency recorded paid total for a trip or year. */
export type PaidTotalDTO = {
  currency: string;
  total: string;
  paidCount: number;
};

/** BUDGET-9: dashboard recorded trip spending grouped by payment year and currency. */
export type YearlySpendingDTO = {
  year: string;
  totals: PaidTotalDTO[];
};

/** BOOK-5: opt-in per-account booking reminder lead-time options (days before due date). */
export const REMINDER_LEAD_DAYS = [1, 3, 7] as const;
export type ReminderLeadDays = (typeof REMINDER_LEAD_DAYS)[number];

/** BOOK-5: per-account booking reminder preferences returned by /api/account/preferences. */
export type AccountPreferencesDTO = {
  bookingRemindersEnabled: boolean;
  reminderLeadDays: ReminderLeadDays;
  emailAvailable: boolean;
  mailConfigured: boolean;
};

export type TripSummaryDTO = {
  id: string;
  title: string;
  destination: string;
  startDate: string;
  endDate: string; // inclusive
  timeZone: string;
  status: TripStatus;
  daysToStart: number | null; // upcoming only, in the trip time zone
  dayIndex: number | null; // ongoing only, 1-based
  daysSinceEnd: number | null; // past only, in the trip time zone
  dayCount: number;
  role: Role; // what you may do on this trip
  primaryOwner: boolean; // you created it (a co-owner has the owner role without this)
  ownerName: string | null; // who created it, for everyone else ("shared by")
  creatorGone: boolean; // the creator deleted their account, so the trip belongs to its owners
  atlasLocation: (LatLon & { source: "catalog" | "owner" }) | null;
  cover: TripCoverDTO | null;
  /** CHAT-9: true only for trips where caller can edit and a live AI planner run is active. */
  aiRunning?: boolean;
};

/** DASH-8: a trip's cover: its version, the addresses of its small and full images, and the full one's size in pixels. */
export type TripCoverDTO = { version: string; full: string; small: string; width: number; height: number };

export type BookingTaskDTO = {
  tripId: string;
  tripTitle: string;
  itemId: string;
  itemTitle: string;
  dueDate: string | null;
  state: DueState | "no_due_date";
};

export type DashboardStatusEventDTO = {
  id: string;
  title: string;
  /** Local clock time in the event/departure zone (plus city name if it differs from the trip zone). */
  time: string | null;
  sortInstant: string | null;
};

/** DASH-7 / TRIP-5: the ongoing trip (or else the next upcoming trip) shown in the dashboard status card. */
export type DashboardStatusDTO =
  | {
      kind: "ongoing";
      tripId: string;
      title: string;
      dayIndex: number;
      dayCount: number;
      /** Today's YYYY-MM-DD in this trip's own time zone, used for the "Open today" day link. */
      today: string;
      /** Today's dated events in timeline order so the browser can skip ones that have already started. */
      todayEvents: DashboardStatusEventDTO[];
    }
  | {
      kind: "upcoming";
      tripId: string;
      title: string;
      daysToStart: number;
      flightRoute: string | null;
    };

export type ActiveNewTripDraftSummaryDTO = {
  title: string | null;
  destination: string | null;
  itemCount: number;
  messageCount: number;
  aiRunning: boolean;
  updatedAt: string;
};

export type DashboardDTO = {
  canCreateTrips: boolean;
  /** Currencies the owner used most recently (budgets and prices), newest first; empty for viewers. */
  recentCurrencies: string[];
  trips: TripSummaryDTO[];
  ownerBookingTasks: BookingTaskDTO[];
  /** Ongoing or next upcoming trip for the dashboard status card (null when neither exists). */
  statusTrip: DashboardStatusDTO | null;
  /** BUDGET-9: recorded paid totals by payment year and currency across trips the user owns. */
  recordedSpending: YearlySpendingDTO[];
  /** CHAT-10: owner's server-persisted unsaved `/trips/new` draft summary (when non-empty or AI running). */
  activeNewTripDraft?: ActiveNewTripDraftSummaryDTO | null;
  /** Live updates (TRIP-11): what `/api/dashboard/revision` reports while nothing on the dashboard has changed. */
  revision: string;
};

export type FlightEndpointDTO = {
  airportCode: string | null;
  localDateTime: string | null; // YYYY-MM-DDTHH:mm, no offset
  timeZone: string | null;
  timeDisambiguation: Disambiguation | null;
  coordinates?: LatLon | null;
};

export type PlanItemDTO = {
  id: string;
  version: number;
  type: ItemType;
  title: string;
  source: "ai" | "manual";
  /** When a person marked this AI draft reviewed; an AI item without it is an unverified draft (IMPORT-7). */
  reviewedAt: string | null;
  location: string | null;
  notes: string | null;
  links: Array<{ label: string; url: string }>;
  mapUrl: string | null;
  mapProvider: string | null;
  /** `lookup`: found automatically from the place name (MAP-2); `map_link`: from a link a person saved or chose. */
  coordinates: (LatLon & { source: "map_link" | "lookup" | "airport" }) | null;
  bookingStatus: BookingStatus;
  bookingDueDate: string | null;
  bookingDueState: DueState | null;
  plannedPrice: (MoneyDTO & { label: "estimate" | "quote"; source: "ai" | "owner" }) | null;
  /** BUDGET-8: optional actual paid amount, currency, and payment date. */
  paidPrice: PaidPriceDTO | null;
  /** BUDGET-8 / GMAIL-6: short copyable confirmation number/code (<= 80 chars). */
  confirmationRef: string | null;
  localDate: string | null;
  localTime: string | null;
  timeZone: string | null;
  timeDisambiguation: Disambiguation | null;
  durationMinutes: number | null;
  timelineDate: string | null;
  sortInstant: string | null;
  flightDetails: {
    plannedDepartureDate: string | null;
    airline: string | null;
    flightNumber: string | null;
    departure: FlightEndpointDTO;
    arrival: FlightEndpointDTO;
  } | null;
  createdAt: string;
  updatedAt: string;
};

export type PlannedTotalDTO = {
  currency: string;
  total: string;
  unverifiedCount: number;
  priceCount: number;
  byType: Array<{ type: ItemType; amount: string }>;
};

export type BudgetComparisonDTO = {
  currency: string;
  budget: string;
  planned: string;
  remaining: string;
  over: boolean;
};

/** BUDGET-10: per-trip display-only exchange rate (`1 fromCurrency = rate toCurrency`). */
export type TripExchangeRateDTO = {
  fromCurrency: string;
  toCurrency: string;
  rate: string;
  source: "manual" | "reference";
  fetchedAt: string | null;
  updatedAt: string;
};

/** BUDGET-10: display-only converted budget comparison across trip currencies in the budget currency. */
export type ConvertedBudgetComparisonDTO = {
  currency: string;
  budget: string;
  convertedPlanned: string;
  convertedPaid: string;
  remaining: string;
  over: boolean;
  unverifiedCount: number;
  convertedCurrencies: string[];
  missingCurrencies: string[];
};

/** PLAN-7: optional per-day headline and reminder note. */
export type TripDayNoteDTO = { title: string | null; note: string | null };

export type TripDetailDTO = {
  trip: TripSummaryDTO & { version: number; budget: MoneyDTO | null; today: string };
  items: PlanItemDTO[];
  dayNotes: Record<string, TripDayNoteDTO>;
  checklist: ChecklistItemDTO[];
  ideas: TripIdeaDTO[];
  plannedTotals: PlannedTotalDTO[];
  paidTotals: PaidTotalDTO[];
  budgetComparison: BudgetComparisonDTO | null;
  exchangeRates: TripExchangeRateDTO[];
  convertedBudgetComparison: ConvertedBudgetComparisonDTO | null;
  /** As in DashboardDTO; empty for viewers. */
  recentCurrencies: string[];
  /** Pending AI proposals visible to the current user (empty for viewers; email-backed ops scoped to creator). */
  pendingProposals: TripProposalDTO[];
  /** CHAT-9: active background AI planner run on this trip (always null for viewers). */
  activeAiRun: ActiveAiRunDTO | null;
  /** M13: active trip members (owner + accepted collaborators) for payment attribution. */
  members: TripMemberSummaryDTO[];
  /** M13: live standalone trip expenses ordered newest first. */
  expenses: TripExpenseDTO[];
  /** M13: signed-in user's ID (for defaulting "Paid by" in the UI). */
  currentUserId: string;
};

export type FieldError = { path: string; code: string; message: string };
export type ApiError = { error: { code: string; message: string; fields?: FieldError[] } };

/** A bundled catalog place. `timeZones`: likely IANA zones, best first (a city has one; a country may list several). */
export type PlaceDTO = {
  id: string;
  label: string;
  latitude: number;
  longitude: number;
  kind: "city" | "country";
  timeZones: string[];
};

/** ACCESS-6/11. `expired` is derived from a pending invitation whose expiry has passed. */
export type InvitationStatus = "pending" | "accepted" | "expired" | "revoked";

/** One viewer or invitation in the owner's Share dialog. Never carries the link or its hash. */
export type InvitationDTO = {
  id: string;
  /** The address an email invitation was made for; null for an invitation by link. */
  email: string | null;
  /** What the owner called someone invited by link (only owners see it); null for an email invitation. */
  label: string | null;
  /** For an accepted invitation by link: the name the person signed in with, so the owner can check who joined. */
  joinedAs: string | null;
  /** What this person may do once they accept (or do now, if already accepted). */
  role: Role;
  status: InvitationStatus;
  expiresAt: string | null;
  acceptedAt: string | null;
  revokedAt: string | null;
};

/** Whether the invitation email went out: sent, failed (the link still works, so copy it), or off (email isn't set up). */
export type InvitationDelivery = "sent" | "failed" | "off";

/** Returned once when an invitation is created or given a new link; the URL is never stored or listed. */
export type InvitationLinkDTO = {
  invitationId: string;
  invitationUrl: string;
  expiresAt: string;
  invitation: InvitationDTO;
  delivery: InvitationDelivery;
};

/**
 * ACCESS-10: a trip the person owns, for choosing what happens to it when they delete their account.
 * `otherOwners` names who keeps owning it if they leave (empty when nobody else does); `people` is everyone
 * else on it, with the `id` to send as `personId`, in the order ownership would pass to them.
 */
export type OwnedTripDTO = {
  id: string;
  title: string;
  startDate: string;
  endDate: string;
  otherOwners: string[];
  people: Array<{ id: string; name: string; role: Role }>;
};

/** GMAIL-1: per-user read-only Gmail connection state shown on /settings and AI Planner controls. */
export type GmailConnectionState = "disconnected" | "connected" | "expired";

export type GmailStatusDTO = {
  available: boolean;
  status: GmailConnectionState;
  email: string | null;
  connectedAt: string | null;
  lastUsedAt: string | null;
};

export type GmailBannerStatus = "connected" | "cancelled" | "error";
