import type { OpeningHoursDTO } from "./opening-hours";
import type { ActiveAiRunDTO, TripProposalDTO } from "./ai-chat";
import type { Disambiguation, DueState, TripStatus } from "./time";

export type Role = "owner" | "editor" | "viewer";
export type ItemType = "flight" | "lodging" | "transport" | "meal" | "activity" | "other";
export type BookingStatus = "not_required" | "needs_booking" | "booked";
/** PLAN-11: what happened to an event on the road; null while it is still part of the plan. */
export const ITEM_OUTCOMES = ["done", "skipped"] as const;
export type ItemOutcome = (typeof ITEM_OUTCOMES)[number];
export type MoneyDTO = { amount: string; currency: string };
export type LatLon = { latitude: number; longitude: number };

type Timestamps = { createdAt: string; updatedAt: string };
export const CHECKLIST_CATEGORIES = ["documents", "clothing", "tech", "health", "gear", "pre_trip", "other"] as const;
export type ChecklistCategory = (typeof CHECKLIST_CATEGORIES)[number];
export type ChecklistItemDTO = Timestamps & {
  id: string;
  category: ChecklistCategory;
  label: string;
  note: string | null;
  packed: boolean;
  source: "manual" | "ai";
  sortOrder: number;
};

export type TripLinkDTO = { label: string; url: string };
export const IDEA_TYPES = ["lodging", "transport", "meal", "activity", "other"] as const;
export type IdeaType = (typeof IDEA_TYPES)[number];
export type TripIdeaDTO = Timestamps & {
  id: string;
  type: IdeaType;
  title: string;
  location: string | null;
  notes: string | null;
  links: TripLinkDTO[];
  estimatedPrice: MoneyDTO | null;
  source: "manual" | "ai";
  starCount: number;
  starredByMe: boolean;
};
export type IdeaStarResultDTO = { ideaId: string; starCount: number; starredByMe: boolean };

export const EXPENSE_CATEGORIES = ["transport", "food", "lodging", "activity", "shopping", "other"] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];
export type TripMemberSummaryDTO = { id: string; name: string; role: Role };
export type PaidPriceDTO = { amount: string; currency: string; paidDate: string; paidByUserId?: string | null };
export type TripExpenseDTO = Timestamps & {
  id: string;
  title: string;
  category: ExpenseCategory;
  amount: string;
  currency: string;
  expenseDate: string;
  paidByUserId: string | null;
  notes: string | null;
};

export type PaidByMemberTotalDTO = {
  userId: string | null;
  name: string;
  totals: Array<{ currency: string; total: string; count: number }>;
  convertedTotal: string | null;
  convertedCurrency: string | null;
  missingCurrencies: string[];
};

export type PaidTotalDTO = { currency: string; total: string; paidCount: number };
export type YearlySpendingDTO = { year: string; totals: PaidTotalDTO[] };
export const REMINDER_LEAD_DAYS = [1, 3, 7] as const;
export type ReminderLeadDays = (typeof REMINDER_LEAD_DAYS)[number];
export type AccountPreferencesDTO = {
  bookingRemindersEnabled: boolean;
  reminderLeadDays: ReminderLeadDays;
  emailAvailable: boolean;
  mailConfigured: boolean;
};

export type TripCoverDTO = { version: string; full: string; small: string; width: number; height: number };
export type TripSummaryDTO = {
  id: string;
  title: string;
  destination: string;
  startDate: string;
  endDate: string;
  timeZone: string;
  status: TripStatus;
  daysToStart: number | null;
  dayIndex: number | null;
  daysSinceEnd: number | null;
  dayCount: number;
  role: Role;
  primaryOwner: boolean;
  ownerName: string | null;
  creatorGone: boolean;
  /** `city` when the point is a town's in the bundled catalog, not a country's or a spot set by hand. */
  atlasLocation: (LatLon & { source: "catalog" | "owner"; city?: true }) | null;
  cover: TripCoverDTO | null;
  aiRunning?: boolean;
};

export type BookingTaskDTO = {
  tripId: string;
  tripTitle: string;
  itemId: string;
  itemTitle: string;
  dueDate: string | null;
  state: DueState | "no_due_date";
};
/** DASH-7: the trip the dashboard's sky card is about. The card works out "now" from these on the device. */
export type DashboardStatusDTO = {
  tripId: string;
  title: string;
  /** The date at the destination when the server answered. */
  today: string;
  trip: Pick<TripSummaryDTO, "startDate" | "endDate" | "timeZone" | "destination" | "atlasLocation">;
  items: PlanItemDTO[];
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
  recentCurrencies: string[];
  trips: TripSummaryDTO[];
  ownerBookingTasks: BookingTaskDTO[];
  statusTrip: DashboardStatusDTO | null;
  recordedSpending: YearlySpendingDTO[];
  activeNewTripDraft?: ActiveNewTripDraftSummaryDTO | null;
  revision: string;
};

export type FlightEndpointDTO = {
  airportCode: string | null;
  localDateTime: string | null;
  timeZone: string | null;
  timeDisambiguation: Disambiguation | null;
  coordinates?: LatLon | null;
};
export type PlanItemDTO = Timestamps & {
  id: string;
  version: number;
  type: ItemType;
  title: string;
  source: "ai" | "manual";
  reviewedAt: string | null;
  outcome: ItemOutcome | null;
  location: string | null;
  notes: string | null;
  links: TripLinkDTO[];
  mapUrl: string | null;
  mapProvider: string | null;
  coordinates: (LatLon & { source: "map_link" | "lookup" | "airport" }) | null;
  bookingStatus: BookingStatus;
  bookingDueDate: string | null;
  bookingDueState: DueState | null;
  plannedPrice: (MoneyDTO & { label: "estimate" | "quote"; source: "ai" | "owner" }) | null;
  paidPrice: PaidPriceDTO | null;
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
export type TripExchangeRateDTO = {
  fromCurrency: string;
  toCurrency: string;
  rate: string;
  source: "manual" | "reference";
  fetchedAt: string | null;
  updatedAt: string;
};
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

export type TripDayNoteDTO = { title: string | null; note: string | null };
export type TripDetailDTO = {
  /** When the server began reading this, on its clock: what tells a saved change it is included (TRIP-13). */
  readAt: number;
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
  recentCurrencies: string[];
  pendingProposals: TripProposalDTO[];
  activeAiRun: ActiveAiRunDTO | null;
  members: TripMemberSummaryDTO[];
  expenses: TripExpenseDTO[];
  currentUserId: string;
  isSharedTrip?: boolean;
  /** PLAN-13: the listed hours of the places the plan goes to, where they are known. */
  openingHours: OpeningHoursDTO;
};

export type FieldError = { path: string; code: string; message: string };
export type ApiError = { error: { code: string; message: string; fields?: FieldError[] } };
export type PlaceDTO = {
  id: string;
  label: string;
  latitude: number;
  longitude: number;
  kind: "city" | "country";
  timeZones: string[];
};

export type InvitationStatus = "pending" | "accepted" | "expired" | "revoked";
export type InvitationDTO = {
  id: string;
  email: string | null;
  label: string | null;
  joinedAs: string | null;
  role: Role;
  status: InvitationStatus;
  expiresAt: string | null;
  acceptedAt: string | null;
  revokedAt: string | null;
};
export type InvitationDelivery = "sent" | "failed" | "off";
export type InvitationLinkDTO = {
  invitationId: string;
  invitationUrl: string;
  expiresAt: string;
  invitation: InvitationDTO;
  delivery: InvitationDelivery;
};
export type OwnedTripDTO = {
  id: string;
  title: string;
  startDate: string;
  endDate: string;
  otherOwners: string[];
  people: Array<{ id: string; name: string; role: Role }>;
};
export type GmailConnectionState = "disconnected" | "connected" | "expired";
export type GmailStatusDTO = {
  available: boolean;
  status: GmailConnectionState;
  email: string | null;
  connectedAt: string | null;
  lastUsedAt: string | null;
};
export type GmailBannerStatus = "connected" | "cancelled" | "error";
