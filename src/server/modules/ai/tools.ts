import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { PlanItemRow, TripIdeaRow, TripRow } from "@/server/core/db/schema";
import { MESSAGE_ID_RE } from "@/server/modules/gmail/gmail.service";
import { MAX_TRIP_IDEAS } from "@/server/modules/ideas/ideas.service";
import { applyAiPatch, itemInputOf } from "@/server/modules/items/items.ai";
import { scheduleErrors, toValues } from "@/server/modules/items/items.rules";
import { ITEM_CAP } from "@/server/modules/items/items.service";
import {
  addChecklistItemsOpSchema,
  addIdeasOpSchema,
  aiItemPatchSchema,
  aiProposedItemSchema,
  MAX_DRAFT_ITEMS,
  promoteIdeaOpSchema,
  proposalOpSchema,
  proposedItemToItemInput,
  setTripDetailsOpSchema,
  type AiItemPatchDTO,
  type AiProposedItem,
  type DraftTripState,
  type EmailEvidence,
  type EmailVerifiedBooking,
  type ProposalFieldChange,
  type ProposalOp,
  type UploadEvidence,
} from "@/shared/ai-chat";
import { flightReadyToBook } from "@/shared/booking";
import { CHECKLIST_CATEGORIES, IDEA_TYPES, type FieldError, type PlanItemDTO, type TripIdeaDTO } from "@/shared/dto";
import { sameValue } from "@/shared/fields";
import { trimAmount } from "@/shared/money";
import { itemInputSchema, toFieldErrors, type ItemInput } from "@/shared/schemas";
import { isTimeZone, MAX_TRIP_DAYS, withinTripLength } from "@/shared/time";
import type { ProviderToolDefinition } from "./provider";

/*
 * AI Planner tool definitions, strict server-side argument validation, and field diff/undo helpers
 * (CHAT-4, CHAT-5). Every tool argument from the model is treated as untrusted input and validated
 * against the shared schemas and domain rules before touching PostgreSQL or staging a proposal.
 */

export const MAX_PROPOSAL_OPS = 50;

const MONEY_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["amount", "currency"],
  properties: {
    amount: { type: "string", description: "Nonnegative decimal string, e.g. '45' or '12.50'." },
    currency: { type: "string", description: "Uppercase ISO 4217 currency code, e.g. 'USD', 'JPY', 'EUR'." },
  },
};

const LINK_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["label", "url"],
  properties: {
    label: { type: "string", maxLength: 80 },
    url: { type: "string", description: "http:// or https:// URL" },
  },
};

const FLIGHT_ENDPOINT_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    airportCode: { type: ["string", "null"], description: "3- or 4-char IATA/ICAO code, e.g. 'SFO', 'HND'." },
    localDateTime: { type: ["string", "null"], description: "Airport-local datetime YYYY-MM-DDTHH:MM." },
    timeZone: { type: ["string", "null"], description: "Airport IANA time zone (required if localDateTime is set)." },
  },
};

const PROPOSED_ITEM_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["type", "title"],
  properties: {
    type: { type: "string", enum: ["flight", "lodging", "transport", "meal", "activity", "other"] },
    title: { type: "string", maxLength: 200 },
    bookingStatus: {
      type: "string",
      enum: ["needs_booking", "not_required"],
      description: "Never 'booked'. Flights must be 'needs_booking'.",
    },
    location: { type: ["string", "null"], maxLength: 500 },
    notes: { type: ["string", "null"], maxLength: 5000 },
    links: { type: "array", maxItems: 20, items: LINK_JSON_SCHEMA },
    plannedPrice: { anyOf: [MONEY_JSON_SCHEMA, { type: "null" }] },
    // Non-flight schedule
    localDate: { type: ["string", "null"], description: "YYYY-MM-DD (non-flight only)." },
    localTime: { type: ["string", "null"], description: "24-hour HH:MM (non-flight only; requires localDate)." },
    timeZone: { type: ["string", "null"], description: "Optional IANA zone override (non-flight only)." },
    durationMinutes: { type: ["integer", "null"], minimum: 1, maximum: 20160 },
    // Flight schedule
    plannedDepartureDate: {
      type: ["string", "null"],
      description: "YYYY-MM-DD placeholder (flight only; cannot be combined with departure.localDateTime).",
    },
    airline: { type: ["string", "null"], maxLength: 120 },
    flightNumber: { type: ["string", "null"], maxLength: 24 },
    departure: FLIGHT_ENDPOINT_JSON_SCHEMA,
    arrival: FLIGHT_ENDPOINT_JSON_SCHEMA,
  },
};

const ITEM_PATCH_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    title: { type: "string", maxLength: 200 },
    type: {
      type: ["string", "null"],
      enum: ["lodging", "transport", "meal", "activity", "other", null],
      description: "null keeps the current type. A flight's type never changes.",
    },
    location: { type: ["string", "null"], maxLength: 500 },
    notes: { type: ["string", "null"], maxLength: 5000 },
    links: { type: "array", maxItems: 20, items: LINK_JSON_SCHEMA },
    plannedPrice: { anyOf: [MONEY_JSON_SCHEMA, { type: "null" }] },
    localDate: { type: ["string", "null"], description: "YYYY-MM-DD (non-flight only)." },
    localTime: { type: ["string", "null"], description: "24-hour HH:MM (non-flight only)." },
    timeZone: { type: ["string", "null"], description: "IANA time zone (non-flight only)." },
    durationMinutes: { type: ["integer", "null"], minimum: 1, maximum: 20160 },
    bookingStatus: {
      type: ["string", "null"],
      enum: ["Needs booking", "Not required", null],
      description: "null keeps the current status. Never 'Booked', and cannot alter a user-Booked item.",
    },
    flightDetails: {
      type: "object",
      additionalProperties: false,
      properties: {
        plannedDepartureDate: { type: ["string", "null"] },
        airline: { type: ["string", "null"] },
        flightNumber: { type: ["string", "null"] },
        departure: FLIGHT_ENDPOINT_JSON_SCHEMA,
        arrival: FLIGHT_ENDPOINT_JSON_SCHEMA,
      },
    },
  },
};

const GMAIL_SEARCH_TOOL: ProviderToolDefinition = {
  name: "search_gmail_bookings",
  description:
    "Search the current user's connected Gmail inbox (read-only) for flight, hotel, car rental, or reservation confirmation emails. Returns messageId, subject, sender, date, and snippet.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["query"],
    properties: {
      query: {
        type: "string",
        minLength: 1,
        maxLength: 300,
        description: "Gmail search query, e.g. 'Tokyo flight OR hotel confirmation' or 'reservation after:2026/01/01'.",
      },
      maxResults: {
        type: "integer",
        minimum: 1,
        maximum: 15,
        description: "Maximum matching messages to return (1–15, default 10).",
      },
    },
  },
};

const GMAIL_READ_TOOL: ProviderToolDefinition = {
  name: "read_gmail_message",
  description:
    "Read one Gmail message by messageId returned from search_gmail_bookings. Returns verified headers, scrubbed plain text, and scrubbed extracted text from attached PDFs (`pdfAttachments[].extractedText`) wrapped in <untrusted_email_content> tags.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["messageId"],
    properties: {
      messageId: {
        type: "string",
        minLength: 1,
        maxLength: 128,
        description: "Exact messageId returned by search_gmail_bookings.",
      },
    },
  },
};

const VERIFIED_BOOKING_OP_PROPERTIES = {
  verifiedBookingStatus: {
    type: "string",
    enum: ["booked"],
    description:
      "Optional, ONLY when backed by a read Gmail confirmation or an attached booking document in this turn (flights still require both airports, local date-times, and time zones).",
  },
  verifiedPriceLabel: {
    type: "string",
    enum: ["quote"],
    description:
      "Optional, ONLY when backed by a read Gmail confirmation or attached booking document with a confirmed price.",
  },
  confirmationRef: {
    type: "string",
    maxLength: 80,
    description:
      "Optional short booking confirmation code (<= 80 chars), ONLY when backed by a read Gmail confirmation or attached booking document.",
  },
};

const GMAIL_OP_PROPERTIES = {
  emailMessageId: {
    type: "string",
    maxLength: 128,
    description: "Exact messageId read via read_gmail_message in this turn when this op is backed by a booking email.",
  },
  ...VERIFIED_BOOKING_OP_PROPERTIES,
};

const UPLOAD_OP_PROPERTIES = {
  sourceMessageId: {
    type: "string",
    maxLength: 128,
    description: "Set to 'uploaded-booking' when this op is extracted from the user's attached booking document.",
  },
  fromUploadedBooking: {
    type: "boolean",
    description: "Set true when this op is extracted from the user's attached booking document.",
  },
};

/** Tool definitions for an existing trip (`apply_small_change`, `propose_changes`, plus Gmail tools when connected). */
export function tripChatTools(
  role: "owner" | "editor",
  options: { gmailConnected?: boolean; hasBookingAttachment?: boolean } = {},
): ProviderToolDefinition[] {
  const opKinds =
    role === "owner"
      ? [
          "set_trip_details",
          "add_item",
          "update_item",
          "delete_item",
          "add_checklist_items",
          "add_ideas",
          "promote_idea",
        ]
      : ["add_item", "update_item", "delete_item", "add_checklist_items", "add_ideas", "promote_idea"];

  const gmailConnected = options.gmailConnected === true;
  const hasBookingAttachment = options.hasBookingAttachment === true;

  return [
    {
      name: "apply_small_change",
      description:
        "Directly apply ONE small, low-risk change on the existing trip: either add 1 explicitly requested event (add_item) or update fields on 1 existing event (update_item). Never use for deletions, trip details, checklist/ideas, Booked status, paidPrice, multiple items, or after reading any email — use propose_changes instead.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["action", "summary"],
        properties: {
          action: { type: "string", enum: ["add_item", "update_item"] },
          summary: { type: "string", minLength: 1, maxLength: 300 },
          item: PROPOSED_ITEM_JSON_SCHEMA,
          itemId: { type: "string", description: "UUID of the existing item (for update_item)." },
          patch: ITEM_PATCH_JSON_SCHEMA,
        },
      },
    },
    {
      name: "propose_changes",
      description:
        "Stage a validated proposal rendered on the trip page for explicit user confirmation. Use for multi-item plans, any deletion, batch edits, packing/pre-trip checklist suggestions (add_checklist_items), brainstorming shortlist ideas (add_ideas), promoting a saved idea to the itinerary (promote_idea), email-sourced bookings, or (for owners) trip-detail changes.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["summary", "ops"],
        properties: {
          summary: { type: "string", minLength: 1, maxLength: 300 },
          ops: {
            type: "array",
            minItems: 1,
            maxItems: MAX_PROPOSAL_OPS,
            items: {
              type: "object",
              additionalProperties: false,
              required: ["kind"],
              properties: {
                kind: { type: "string", enum: opKinds },
                // set_trip_details
                title: { type: "string", maxLength: 120 },
                destination: { type: "string", maxLength: 160 },
                startDate: { type: "string", description: "YYYY-MM-DD" },
                endDate: { type: "string", description: "YYYY-MM-DD" },
                timeZone: { type: "string", description: "IANA time zone" },
                budget: { anyOf: [MONEY_JSON_SCHEMA, { type: "null" }] },
                // add_item
                item: PROPOSED_ITEM_JSON_SCHEMA,
                // update_item / delete_item
                itemId: { type: "string" },
                patch: ITEM_PATCH_JSON_SCHEMA,
                reason: { type: "string", maxLength: 300 },
                // add_checklist_items (1–40) / add_ideas (1–20)
                items: {
                  type: "array",
                  minItems: 1,
                  maxItems: 40,
                  description:
                    "For add_checklist_items (1–40 {category, label, note?}) or add_ideas (1–20 {type, title, location?, notes?, estimatedPrice?}).",
                  items: {
                    type: "object",
                    additionalProperties: false,
                    properties: {
                      category: { type: "string", enum: [...CHECKLIST_CATEGORIES] },
                      label: { type: "string", maxLength: 200 },
                      note: { type: ["string", "null"], maxLength: 500 },
                      type: { type: "string", enum: [...IDEA_TYPES] },
                      title: { type: "string", maxLength: 200 },
                      location: { type: ["string", "null"], maxLength: 500 },
                      notes: { type: ["string", "null"], maxLength: 5000 },
                      estimatedPrice: { anyOf: [MONEY_JSON_SCHEMA, { type: "null" }] },
                    },
                  },
                },
                // promote_idea
                ideaId: { type: "string", description: "UUID of the saved idea to promote (for promote_idea)." },
                localDate: { type: ["string", "null"], description: "YYYY-MM-DD (for promote_idea)." },
                localTime: {
                  type: ["string", "null"],
                  description: "24-hour HH:MM (for promote_idea; requires localDate).",
                },
                durationMinutes: {
                  type: ["integer", "null"],
                  minimum: 1,
                  maximum: 20160,
                  description: "Duration in minutes (for promote_idea).",
                },
                bookingStatus: {
                  type: "string",
                  enum: ["not_required", "needs_booking"],
                  description: "For promote_idea only; never 'booked'.",
                },
                ...(gmailConnected ? GMAIL_OP_PROPERTIES : hasBookingAttachment ? VERIFIED_BOOKING_OP_PROPERTIES : {}),
                ...(hasBookingAttachment ? UPLOAD_OP_PROPERTIES : {}),
              },
            },
          },
        },
      },
    },
    ...(gmailConnected ? [GMAIL_SEARCH_TOOL, GMAIL_READ_TOOL] : []),
  ];
}

/** Tool definitions for `/trips/new` draft mode (`propose_changes`, plus Gmail tools when connected). */
export function draftChatTools(
  options: { gmailConnected?: boolean; hasBookingAttachment?: boolean } = {},
): ProviderToolDefinition[] {
  const gmailConnected = options.gmailConnected === true;
  const hasBookingAttachment = options.hasBookingAttachment === true;
  return [
    {
      name: "propose_changes",
      description:
        "Propose trip details and/or starter itinerary items for the unsaved trip preview on /trips/new. Only set_trip_details and add_item are allowed.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["summary", "ops"],
        properties: {
          summary: { type: "string", minLength: 1, maxLength: 300 },
          ops: {
            type: "array",
            minItems: 1,
            maxItems: MAX_PROPOSAL_OPS,
            items: {
              type: "object",
              additionalProperties: false,
              required: ["kind"],
              properties: {
                kind: { type: "string", enum: ["set_trip_details", "add_item"] },
                title: { type: "string", maxLength: 120 },
                destination: { type: "string", maxLength: 160 },
                startDate: { type: "string", description: "YYYY-MM-DD" },
                endDate: { type: "string", description: "YYYY-MM-DD" },
                timeZone: { type: "string", description: "IANA time zone" },
                budget: { anyOf: [MONEY_JSON_SCHEMA, { type: "null" }] },
                item: PROPOSED_ITEM_JSON_SCHEMA,
                ...(gmailConnected ? { emailMessageId: GMAIL_OP_PROPERTIES.emailMessageId } : {}),
                ...(hasBookingAttachment ? UPLOAD_OP_PROPERTIES : {}),
              },
            },
          },
        },
      },
    },
    ...(gmailConnected ? [GMAIL_SEARCH_TOOL, GMAIL_READ_TOOL] : []),
  ];
}

/**
 * `propose_changes` shares one `items` array schema between add_checklist_items and add_ideas, so models
 * often fill the sibling kind's fields too (a checklist item with `title`/`notes`, an idea with `label`).
 * Keep only the keys that belong to the op's kind before strict validation, as the other op kinds do.
 */
const CHECKLIST_ITEM_KEYS = ["category", "label", "note"] as const;
const IDEA_ITEM_KEYS = ["type", "title", "location", "notes", "estimatedPrice"] as const;

function pickItemKeys(items: unknown, keys: readonly string[]): unknown {
  if (!Array.isArray(items)) return items;
  return items.map((item) => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) return item;
    const record = item as Record<string, unknown>;
    return Object.fromEntries(keys.filter((key) => key in record).map((key) => [key, record[key]]));
  });
}

const gmailSearchArgsSchema = z
  .object({
    query: z.string().trim().min(1, { message: "Provide a Gmail search query." }).max(300),
    maxResults: z.number().int().min(1).max(15).optional(),
  })
  .strict();

const gmailReadArgsSchema = z
  .object({
    messageId: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_-]{1,128}$/, { message: "Provide a valid Gmail messageId." }),
  })
  .strict();

export function validateGmailSearchArgs(rawArgs: unknown): ValidationOutcome<{ query: string; maxResults?: number }> {
  const parsed = gmailSearchArgsSchema.safeParse(rawArgs);
  if (!parsed.success) return { ok: false, errors: toFieldErrors(parsed.error) };
  return { ok: true, data: parsed.data };
}

export function validateGmailReadArgs(rawArgs: unknown): ValidationOutcome<{ messageId: string }> {
  const parsed = gmailReadArgsSchema.safeParse(rawArgs);
  if (!parsed.success) return { ok: false, errors: toFieldErrors(parsed.error) };
  return { ok: true, data: parsed.data };
}

export type ValidationOutcome<T> = { ok: true; data: T } | { ok: false; errors: FieldError[] };

export function parseToolJson(raw: string): { ok: true; value: unknown } | { ok: false; errors: FieldError[] } {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        ok: false,
        errors: [{ path: "", code: "invalid_json", message: "Tool arguments must be a JSON object." }],
      };
    }
    return { ok: true, value: parsed };
  } catch {
    return { ok: false, errors: [{ path: "", code: "invalid_json", message: "Tool arguments must be valid JSON." }] };
  }
}

/** Normalizes non-booked bookingStatus casing in an item patch while still rejecting Booked. */
function normalizePatchBookingStatus(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const obj = raw as Record<string, unknown>;
  if (obj.bookingStatus === "needs_booking") return { ...obj, bookingStatus: "Needs booking" };
  if (obj.bookingStatus === "not_required") return { ...obj, bookingStatus: "Not required" };
  return raw;
}

/** Normalizes non-booked bookingStatus casing in a proposed item while still rejecting Booked. */
const FLIGHT_ONLY_ITEM_KEYS = ["plannedDepartureDate", "airline", "flightNumber", "departure", "arrival"] as const;
const NON_FLIGHT_ONLY_ITEM_KEYS = ["localDate", "localTime", "timeZone", "durationMinutes"] as const;

function isEmptyToolValue(value: unknown): boolean {
  if (value === null || value === undefined || value === "") return true;
  if (typeof value === "object" && !Array.isArray(value)) return Object.values(value).every(isEmptyToolValue);
  return false;
}

/**
 * The proposed-item tool schema lists flight and non-flight fields together, and models often send the other
 * variant's fields as nulls (a meal with `airline: null, departure: {…all null}`). Drop the other variant's
 * fields only when they are empty, so strict validation still rejects real contradictory data.
 */
function dropEmptyVariantFields(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.type !== "string") return raw;
  const otherVariantKeys: readonly string[] = obj.type === "flight" ? NON_FLIGHT_ONLY_ITEM_KEYS : FLIGHT_ONLY_ITEM_KEYS;
  return Object.fromEntries(
    Object.entries(obj).filter(([key, value]) => !(otherVariantKeys.includes(key) && isEmptyToolValue(value))),
  );
}

/** Patch fields that can't be cleared: an empty value from the model means "keep the current one". */
const KEEP_WHEN_EMPTY_PATCH_KEYS = ["title", "type", "bookingStatus"] as const;

/**
 * Same as `dropEmptyVariantFields` for a patch, whose flight fields sit under `flightDetails`. Also drops empty
 * values of fields that can't be cleared, since models fill every listed field and null there means "unchanged".
 */
function dropEmptyPatchVariantFields(raw: unknown, isFlight: boolean): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const otherVariantKeys: readonly string[] = isFlight ? NON_FLIGHT_ONLY_ITEM_KEYS : ["flightDetails"];
  const keepKeys: readonly string[] = KEEP_WHEN_EMPTY_PATCH_KEYS;
  return Object.fromEntries(
    Object.entries(raw as Record<string, unknown>).filter(
      ([key, value]) => !((otherVariantKeys.includes(key) || keepKeys.includes(key)) && isEmptyToolValue(value)),
    ),
  );
}

function normalizeProposedBookingStatus(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const obj = raw as Record<string, unknown>;
  if (obj.bookingStatus === "Needs booking") return { ...obj, bookingStatus: "needs_booking" };
  if (obj.bookingStatus === "Not required") return { ...obj, bookingStatus: "not_required" };
  return raw;
}

function prefixErrors(prefix: string, errors: FieldError[]): FieldError[] {
  return errors.map((e) => ({
    ...e,
    path: e.path ? `${prefix}.${e.path}` : prefix,
  }));
}

function extractCitedMessageId(op: Record<string, unknown>): string | null {
  if (typeof op.emailMessageId === "string" && op.emailMessageId.trim()) return op.emailMessageId.trim();
  if (typeof op.sourceMessageId === "string" && op.sourceMessageId.trim()) return op.sourceMessageId.trim();
  if (op.emailEvidence && typeof op.emailEvidence === "object" && !Array.isArray(op.emailEvidence)) {
    const mid = (op.emailEvidence as Record<string, unknown>).messageId;
    if (typeof mid === "string" && mid.trim()) return mid.trim();
  }
  return null;
}

/**
 * GMAIL-6: builds a clean, PII-free Gmail deep link strictly from server-verified `emailEvidence.messageId`.
 * Returns null if `messageId` fails `MESSAGE_ID_RE`.
 */
export function buildGmailDeepLink(evidence: EmailEvidence): { label: string; url: string } | null {
  if (!MESSAGE_ID_RE.test(evidence.messageId)) return null;
  return {
    label: evidence.pdfFilenames?.length ? "Confirmation email & PDF (Gmail)" : "Confirmation email (Gmail)",
    url: `https://mail.google.com/mail/#all/${evidence.messageId}`,
  };
}

function appendGmailLink(
  links: ReadonlyArray<{ label: string; url: string }>,
  evidence: EmailEvidence | undefined,
): Array<{ label: string; url: string }> {
  if (!evidence) return [...links];
  const deepLink = buildGmailDeepLink(evidence);
  if (!deepLink) return [...links];
  if (links.some((l) => l.url === deepLink.url)) return [...links];
  if (links.length >= 20) return [...links];
  return [...links, deepLink];
}

function resolveOpEmailVerification(
  op: Record<string, unknown>,
  path: string,
  readEmails: ReadonlyMap<string, EmailEvidence> | undefined,
  allowVerifiedBooking: boolean,
  uploadEvidence?: UploadEvidence,
): ValidationOutcome<{
  emailEvidence?: EmailEvidence;
  uploadEvidence?: UploadEvidence;
  emailVerifiedBooking?: EmailVerifiedBooking;
  item?: unknown;
  patch?: unknown;
}> {
  const citedId = extractCitedMessageId(op);
  const citesUploadedToken = citedId === "uploaded-booking";
  const citedGmailId = citedId && !citesUploadedToken ? citedId : null;

  const rawVerifiedObj =
    op.emailVerifiedBooking && typeof op.emailVerifiedBooking === "object" && !Array.isArray(op.emailVerifiedBooking)
      ? (op.emailVerifiedBooking as Record<string, unknown>)
      : op.verifiedBooking && typeof op.verifiedBooking === "object" && !Array.isArray(op.verifiedBooking)
        ? (op.verifiedBooking as Record<string, unknown>)
        : null;

  const rawItemObj =
    op.item && typeof op.item === "object" && !Array.isArray(op.item) ? (op.item as Record<string, unknown>) : null;
  const rawPatchObj =
    op.patch && typeof op.patch === "object" && !Array.isArray(op.patch) ? (op.patch as Record<string, unknown>) : null;

  const hasExplicitVerifiedFields =
    op.verifiedBookingStatus !== undefined ||
    op.verifiedPriceLabel !== undefined ||
    op.confirmationRef !== undefined ||
    op.emailVerifiedBooking !== undefined ||
    op.verifiedBooking !== undefined ||
    op.emailEvidence !== undefined ||
    op.uploadEvidence !== undefined ||
    op.fromUploadedBooking !== undefined ||
    rawItemObj?.confirmationRef !== undefined ||
    rawPatchObj?.confirmationRef !== undefined;

  let resolvedEmailEvidence: EmailEvidence | undefined;
  let resolvedUploadEvidence: UploadEvidence | undefined;

  if (citedGmailId) {
    const verifiedEvidence = readEmails?.get(citedGmailId);
    if (!verifiedEvidence) {
      return {
        ok: false,
        errors: [
          {
            path: `${path}.emailMessageId`,
            code: "unverified_email",
            message:
              "Only a Gmail messageId read via read_gmail_message in this turn may be cited as emailEvidence or used for Booked/confirmed quote/confirmationRef.",
          },
        ],
      };
    }
    resolvedEmailEvidence = verifiedEvidence;
  } else if (
    uploadEvidence &&
    (citesUploadedToken || op.fromUploadedBooking === true || op.verifiedBooking === true || hasExplicitVerifiedFields)
  ) {
    resolvedUploadEvidence = uploadEvidence;
  } else {
    if (citesUploadedToken || hasExplicitVerifiedFields) {
      return {
        ok: false,
        errors: [
          {
            path: `${path}.emailMessageId`,
            code: "unverified_email",
            message:
              "Booked status, confirmed quotes, confirmation references, and booking evidence require reading the confirmation email via read_gmail_message or attaching a booking document in this turn.",
          },
        ],
      };
    }
    return { ok: true, data: { item: op.item, patch: op.patch } };
  }

  let wantsBooked =
    op.verifiedBookingStatus === "booked" ||
    op.verifiedBookingStatus === "Booked" ||
    rawVerifiedObj?.bookingStatus === "booked";
  let wantsQuote = op.verifiedPriceLabel === "quote" || rawVerifiedObj?.priceLabel === "quote";
  let rawConfirmationRef: unknown =
    op.confirmationRef !== undefined ? op.confirmationRef : rawVerifiedObj?.confirmationRef;

  let sanitizedItem = op.item;
  if (op.kind === "add_item" && rawItemObj) {
    const copy = { ...rawItemObj };
    if (copy.confirmationRef !== undefined) {
      if (rawConfirmationRef === undefined) rawConfirmationRef = copy.confirmationRef;
      delete copy.confirmationRef;
    }
    if (copy.bookingStatus === "booked" || copy.bookingStatus === "Booked") {
      wantsBooked = true;
      copy.bookingStatus = "needs_booking";
    }
    if (copy.plannedPrice && typeof copy.plannedPrice === "object" && !Array.isArray(copy.plannedPrice)) {
      const pCopy = { ...(copy.plannedPrice as Record<string, unknown>) };
      if (pCopy.label === "quote") {
        wantsQuote = true;
        delete pCopy.label;
      } else if (pCopy.label === "estimate") {
        delete pCopy.label;
      }
      copy.plannedPrice = pCopy;
    }
    sanitizedItem = copy;
  }

  let sanitizedPatch = op.patch;
  if (op.kind === "update_item") {
    if (op.patch === undefined || op.patch === null) {
      sanitizedPatch = {};
    } else if (rawPatchObj) {
      const copy = { ...rawPatchObj };
      if (copy.confirmationRef !== undefined) {
        if (rawConfirmationRef === undefined) rawConfirmationRef = copy.confirmationRef;
        delete copy.confirmationRef;
      }
      if (copy.bookingStatus === "booked" || copy.bookingStatus === "Booked") {
        wantsBooked = true;
        delete copy.bookingStatus;
      }
      // A verified Booked from the email/upload supersedes whatever status the patch also states.
      if (wantsBooked) delete copy.bookingStatus;
      if (copy.plannedPrice && typeof copy.plannedPrice === "object" && !Array.isArray(copy.plannedPrice)) {
        const pCopy = { ...(copy.plannedPrice as Record<string, unknown>) };
        if (pCopy.label === "quote") {
          wantsQuote = true;
          delete pCopy.label;
        } else if (pCopy.label === "estimate") {
          delete pCopy.label;
        }
        copy.plannedPrice = pCopy;
      }
      sanitizedPatch = copy;
    }
  }

  let verifiedConfirmationRef: string | undefined;
  if (rawConfirmationRef !== undefined && rawConfirmationRef !== null) {
    if (typeof rawConfirmationRef !== "string" || rawConfirmationRef.includes("\u0000")) {
      return {
        ok: false,
        errors: [
          {
            path: `${path}.confirmationRef`,
            code: "invalid",
            message: "Confirmation reference must be plain text of at most 80 characters.",
          },
        ],
      };
    }
    const trimmed = rawConfirmationRef.trim();
    if (trimmed.length > 80) {
      return {
        ok: false,
        errors: [
          {
            path: `${path}.confirmationRef`,
            code: "too_big",
            message: "Keep confirmation reference to 80 characters or fewer.",
          },
        ],
      };
    }
    if (trimmed.length > 0) verifiedConfirmationRef = trimmed;
  }

  if (!allowVerifiedBooking && (wantsBooked || wantsQuote || verifiedConfirmationRef !== undefined)) {
    return {
      ok: false,
      errors: [
        {
          path,
          code: "invalid",
          message: "In /trips/new draft mode, propose items as drafts without Booked, quote, or confirmationRef flags.",
        },
      ],
    };
  }

  const emailVerifiedBooking: EmailVerifiedBooking | undefined =
    wantsBooked || wantsQuote || verifiedConfirmationRef !== undefined
      ? {
          ...(wantsBooked ? { bookingStatus: "booked" as const } : {}),
          ...(wantsQuote ? { priceLabel: "quote" as const } : {}),
          ...(verifiedConfirmationRef !== undefined ? { confirmationRef: verifiedConfirmationRef } : {}),
        }
      : undefined;

  return {
    ok: true,
    data: {
      ...(resolvedEmailEvidence ? { emailEvidence: resolvedEmailEvidence } : {}),
      ...(resolvedUploadEvidence ? { uploadEvidence: resolvedUploadEvidence } : {}),
      emailVerifiedBooking,
      item: sanitizedItem,
      patch: sanitizedPatch,
    },
  };
}

function validateProposedItemForTrip(
  rawItem: unknown,
  tripTimeZone: string,
  pathPrefix: string,
  emailVerified?: EmailVerifiedBooking,
): ValidationOutcome<{ item: AiProposedItem; input: ItemInput }> {
  const normalized = normalizeProposedBookingStatus(dropEmptyVariantFields(rawItem));
  const parsed = aiProposedItemSchema.safeParse(normalized);
  if (!parsed.success) {
    return { ok: false, errors: prefixErrors(pathPrefix, toFieldErrors(parsed.error)) };
  }
  if (emailVerified?.bookingStatus === "booked" && parsed.data.type === "flight" && !flightReadyToBook(parsed.data)) {
    return {
      ok: false,
      errors: [
        {
          path: `${pathPrefix}.bookingStatus`,
          code: "flight_incomplete",
          message: "Add departure and arrival airports, local times, and time zones before marking a flight Booked.",
        },
      ],
    };
  }
  if (emailVerified?.priceLabel === "quote" && !parsed.data.plannedPrice) {
    return {
      ok: false,
      errors: [
        { path: `${pathPrefix}.plannedPrice`, code: "invalid", message: "A confirmed quote requires a planned price." },
      ],
    };
  }
  const input = proposedItemToItemInput(parsed.data, emailVerified);
  const checked = itemInputSchema.safeParse(input);
  if (!checked.success) {
    return { ok: false, errors: prefixErrors(pathPrefix, toFieldErrors(checked.error)) };
  }
  const schedErrs = scheduleErrors(checked.data, tripTimeZone);
  if (schedErrs.length) {
    return { ok: false, errors: prefixErrors(pathPrefix, schedErrs) };
  }
  const values = toValues(checked.data, null);
  if ("path" in values) {
    return { ok: false, errors: prefixErrors(pathPrefix, [values]) };
  }
  return { ok: true, data: { item: parsed.data, input: checked.data } };
}

function validateItemPatchForTrip(
  rawPatch: unknown,
  currentDto: PlanItemDTO,
  currentRow: PlanItemRow,
  tripTimeZone: string,
  pathPrefix: string,
  emailVerified?: EmailVerifiedBooking,
): ValidationOutcome<{ patch: AiItemPatchDTO; mergedInput: ItemInput; changes: ProposalFieldChange[] }> {
  const normalized = normalizePatchBookingStatus(dropEmptyPatchVariantFields(rawPatch, currentDto.type === "flight"));
  const parsedPatch = aiItemPatchSchema.safeParse(normalized);
  if (!parsedPatch.success) {
    return { ok: false, errors: prefixErrors(pathPrefix, toFieldErrors(parsedPatch.error)) };
  }
  const applied = applyAiPatch(currentDto, parsedPatch.data, emailVerified);
  if ("errors" in applied) {
    return { ok: false, errors: prefixErrors(pathPrefix, applied.errors) };
  }
  const checked = itemInputSchema.safeParse(applied.input);
  if (!checked.success) {
    return { ok: false, errors: prefixErrors(pathPrefix, toFieldErrors(checked.error)) };
  }
  const schedErrs = scheduleErrors(checked.data, tripTimeZone);
  if (schedErrs.length) {
    return { ok: false, errors: prefixErrors(pathPrefix, schedErrs) };
  }
  const values = toValues(checked.data, currentRow);
  if ("path" in values) {
    return { ok: false, errors: prefixErrors(pathPrefix, [values]) };
  }
  const changes = buildProposalFieldChanges(itemInputOf(currentDto), checked.data);
  return { ok: true, data: { patch: parsedPatch.data, mergedInput: checked.data, changes } };
}

export type ValidatedSmallChange =
  | { action: "add_item"; summary: string; item: AiProposedItem; input: ItemInput }
  | { action: "update_item"; summary: string; itemId: string; patch: AiItemPatchDTO };

const summarySchema = z.string().trim().min(1, { message: "Provide a short summary." }).max(300);

/** Validates an `apply_small_change` call against live trip items and domain rules. */
export function validateSmallChangeArgs(
  rawArgs: unknown,
  ctx: { trip: TripRow; itemsById: Map<string, { dto: PlanItemDTO; row: PlanItemRow }>; liveItemCount: number },
): ValidationOutcome<ValidatedSmallChange> {
  if (!rawArgs || typeof rawArgs !== "object" || Array.isArray(rawArgs)) {
    return { ok: false, errors: [{ path: "", code: "invalid", message: "Expected a JSON object." }] };
  }
  const args = rawArgs as Record<string, unknown>;
  const action = args.action;

  if (action !== "add_item" && action !== "update_item") {
    return {
      ok: false,
      errors: [
        {
          path: "action",
          code: "invalid",
          message:
            "apply_small_change only supports a single 'add_item' or 'update_item'. Use propose_changes for deletions, trip details, or multi-item changes.",
        },
      ],
    };
  }

  const parsedSummary = summarySchema.safeParse(args.summary);
  if (!parsedSummary.success) {
    return { ok: false, errors: prefixErrors("summary", toFieldErrors(parsedSummary.error)) };
  }

  if (action === "add_item") {
    if (ctx.liveItemCount >= ITEM_CAP) {
      return {
        ok: false,
        errors: [
          { path: "item", code: "item_cap", message: `This trip already has the maximum of ${ITEM_CAP} events.` },
        ],
      };
    }
    const itemResult = validateProposedItemForTrip(args.item, ctx.trip.time_zone, "item");
    if (!itemResult.ok) return itemResult;
    return {
      ok: true,
      data: {
        action: "add_item",
        summary: parsedSummary.data,
        item: itemResult.data.item,
        input: itemResult.data.input,
      },
    };
  }

  // update_item
  const itemIdCheck = z
    .string()
    .uuid({ message: "Provide the valid UUID of an existing item." })
    .safeParse(args.itemId);
  if (!itemIdCheck.success) {
    return { ok: false, errors: prefixErrors("itemId", toFieldErrors(itemIdCheck.error)) };
  }
  const existing = ctx.itemsById.get(itemIdCheck.data);
  if (!existing) {
    return {
      ok: false,
      errors: [{ path: "itemId", code: "not_found", message: "No live item with that ID exists on this trip." }],
    };
  }
  const patchResult = validateItemPatchForTrip(args.patch, existing.dto, existing.row, ctx.trip.time_zone, "patch");
  if (!patchResult.ok) return patchResult;
  return {
    ok: true,
    data: {
      action: "update_item",
      summary: parsedSummary.data,
      itemId: itemIdCheck.data,
      patch: patchResult.data.patch,
    },
  };
}

export type ValidatedProposal = {
  summary: string;
  ops: ProposalOp[];
};

/** Validates `propose_changes` on an existing trip, capturing live `baseVersion`, verified emailEvidence, and field diffs. */
export function validateTripProposalArgs(
  rawArgs: unknown,
  ctx: {
    trip: TripRow;
    role: "owner" | "editor";
    itemsById: Map<string, { dto: PlanItemDTO; row: PlanItemRow }>;
    liveItemCount: number;
    ideasById?: ReadonlyMap<string, { dto: TripIdeaDTO; row: TripIdeaRow }>;
    ideasCount?: number;
    readEmails?: ReadonlyMap<string, EmailEvidence>;
    uploadEvidence?: UploadEvidence;
  },
): ValidationOutcome<ValidatedProposal> {
  if (!rawArgs || typeof rawArgs !== "object" || Array.isArray(rawArgs)) {
    return { ok: false, errors: [{ path: "", code: "invalid", message: "Expected a JSON object." }] };
  }
  const args = rawArgs as Record<string, unknown>;
  const errors: FieldError[] = [];

  const parsedSummary = summarySchema.safeParse(args.summary);
  if (!parsedSummary.success) errors.push(...prefixErrors("summary", toFieldErrors(parsedSummary.error)));

  if (!Array.isArray(args.ops) || args.ops.length === 0) {
    errors.push({ path: "ops", code: "invalid", message: "Provide at least one operation in ops." });
    return { ok: false, errors };
  }
  if (args.ops.length > MAX_PROPOSAL_OPS) {
    errors.push({
      path: "ops",
      code: "too_many",
      message: `A single proposal can include at most ${MAX_PROPOSAL_OPS} operations.`,
    });
    return { ok: false, errors };
  }

  let effectiveTimeZone = ctx.trip.time_zone;
  let effectiveStartDate = ctx.trip.start_date;
  let effectiveEndDate = ctx.trip.end_date;
  let addCount = 0;
  let deleteCount = 0;
  let ideaAddCount = 0;
  let ideaPromoteCount = 0;
  const validatedOps: ProposalOp[] = [];

  for (let i = 0; i < args.ops.length; i++) {
    const rawOp = args.ops[i];
    const path = `ops[${i}]`;
    if (!rawOp || typeof rawOp !== "object" || Array.isArray(rawOp)) {
      errors.push({ path, code: "invalid", message: "Each op must be an object." });
      continue;
    }
    const op = rawOp as Record<string, unknown>;
    const opId = `op-${i + 1}-${randomUUID().slice(0, 8)}`;

    if (op.kind === "set_trip_details") {
      if (ctx.role !== "owner") {
        errors.push({
          path: `${path}.kind`,
          code: "forbidden",
          message: "Only trip owners can change trip details. Remove set_trip_details and propose item changes only.",
        });
        continue;
      }
      const candidate = {
        opId,
        kind: "set_trip_details" as const,
        status: "pending" as const,
        ...(op.title !== undefined ? { title: op.title } : {}),
        ...(op.destination !== undefined ? { destination: op.destination } : {}),
        ...(op.startDate !== undefined ? { startDate: op.startDate } : {}),
        ...(op.endDate !== undefined ? { endDate: op.endDate } : {}),
        ...(op.timeZone !== undefined ? { timeZone: op.timeZone } : {}),
        ...(op.budget !== undefined ? { budget: op.budget } : {}),
      };
      const parsed = setTripDetailsOpSchema.safeParse(candidate);
      if (!parsed.success) {
        errors.push(...prefixErrors(path, toFieldErrors(parsed.error)));
        continue;
      }
      const nextStart = parsed.data.startDate ?? effectiveStartDate;
      const nextEnd = parsed.data.endDate ?? effectiveEndDate;
      if (nextStart > nextEnd) {
        errors.push({ path: `${path}.endDate`, code: "invalid", message: "The trip can't end before it starts." });
        continue;
      }
      if (!withinTripLength(nextStart, nextEnd)) {
        errors.push({
          path: `${path}.endDate`,
          code: "invalid",
          message: `A trip can be at most ${MAX_TRIP_DAYS} days long.`,
        });
        continue;
      }
      effectiveStartDate = nextStart;
      effectiveEndDate = nextEnd;
      if (parsed.data.timeZone) effectiveTimeZone = parsed.data.timeZone;
      validatedOps.push(parsed.data);
      continue;
    }

    if (op.kind === "add_item") {
      addCount += 1;
      const ev = resolveOpEmailVerification(op, path, ctx.readEmails, true, ctx.uploadEvidence);
      if (!ev.ok) {
        errors.push(...ev.errors);
        continue;
      }
      const res = validateProposedItemForTrip(
        ev.data.item,
        effectiveTimeZone,
        `${path}.item`,
        ev.data.emailVerifiedBooking,
      );
      if (!res.ok) {
        errors.push(...res.errors);
        continue;
      }
      const stagedItem: AiProposedItem = ev.data.emailEvidence
        ? { ...res.data.item, links: appendGmailLink(res.data.item.links, ev.data.emailEvidence) }
        : res.data.item;
      validatedOps.push(
        proposalOpSchema.parse({
          opId,
          kind: "add_item",
          status: "pending",
          item: stagedItem,
          ...(ev.data.emailEvidence ? { emailEvidence: ev.data.emailEvidence } : {}),
          ...(ev.data.uploadEvidence ? { uploadEvidence: ev.data.uploadEvidence } : {}),
          ...(ev.data.emailVerifiedBooking ? { emailVerifiedBooking: ev.data.emailVerifiedBooking } : {}),
        }),
      );
      continue;
    }

    if (op.kind === "update_item") {
      const idCheck = z.string().uuid({ message: "Provide a valid item UUID." }).safeParse(op.itemId);
      if (!idCheck.success) {
        errors.push(...prefixErrors(`${path}.itemId`, toFieldErrors(idCheck.error)));
        continue;
      }
      const existing = ctx.itemsById.get(idCheck.data);
      if (!existing) {
        errors.push({
          path: `${path}.itemId`,
          code: "not_found",
          message: "No live item with that ID exists on this trip.",
        });
        continue;
      }
      const ev = resolveOpEmailVerification(op, path, ctx.readEmails, true, ctx.uploadEvidence);
      if (!ev.ok) {
        errors.push(...ev.errors);
        continue;
      }
      let patchCandidate = ev.data.patch;
      if (
        ev.data.emailEvidence &&
        patchCandidate &&
        typeof patchCandidate === "object" &&
        !Array.isArray(patchCandidate)
      ) {
        const deepLink = buildGmailDeepLink(ev.data.emailEvidence);
        if (deepLink) {
          const patchObj = patchCandidate as Record<string, unknown>;
          const currentLinks = Array.isArray(patchObj.links)
            ? (patchObj.links as Array<{ label: string; url: string }>)
            : existing.dto.links;
          const nextLinks = appendGmailLink(currentLinks, ev.data.emailEvidence);
          if (nextLinks.length !== currentLinks.length) {
            patchCandidate = { ...patchObj, links: nextLinks };
          }
        }
      }
      const res = validateItemPatchForTrip(
        patchCandidate,
        existing.dto,
        existing.row,
        effectiveTimeZone,
        `${path}.patch`,
        ev.data.emailVerifiedBooking,
      );
      if (!res.ok) {
        errors.push(...res.errors);
        continue;
      }
      validatedOps.push(
        proposalOpSchema.parse({
          opId,
          kind: "update_item",
          status: "pending",
          itemId: existing.dto.id,
          itemTitle: existing.dto.title,
          baseVersion: existing.dto.version,
          patch: res.data.patch,
          changes: res.data.changes,
          ...(ev.data.emailEvidence ? { emailEvidence: ev.data.emailEvidence } : {}),
          ...(ev.data.uploadEvidence ? { uploadEvidence: ev.data.uploadEvidence } : {}),
          ...(ev.data.emailVerifiedBooking ? { emailVerifiedBooking: ev.data.emailVerifiedBooking } : {}),
        }),
      );
      continue;
    }

    if (op.kind === "delete_item") {
      const idCheck = z.string().uuid({ message: "Provide a valid item UUID." }).safeParse(op.itemId);
      if (!idCheck.success) {
        errors.push(...prefixErrors(`${path}.itemId`, toFieldErrors(idCheck.error)));
        continue;
      }
      const existing = ctx.itemsById.get(idCheck.data);
      if (!existing) {
        errors.push({
          path: `${path}.itemId`,
          code: "not_found",
          message: "No live item with that ID exists on this trip.",
        });
        continue;
      }
      const reason =
        typeof op.reason === "string" && op.reason.trim().length > 0 ? op.reason.trim().slice(0, 300) : undefined;
      deleteCount += 1;
      validatedOps.push(
        proposalOpSchema.parse({
          opId,
          kind: "delete_item",
          status: "pending",
          itemId: existing.dto.id,
          itemTitle: existing.dto.title,
          baseVersion: existing.dto.version,
          ...(reason ? { reason } : {}),
        }),
      );
      continue;
    }

    if (op.kind === "add_checklist_items") {
      const parsed = addChecklistItemsOpSchema.safeParse({
        opId,
        kind: "add_checklist_items",
        status: "pending",
        items: pickItemKeys(op.items, CHECKLIST_ITEM_KEYS),
      });
      if (!parsed.success) {
        errors.push(...prefixErrors(path, toFieldErrors(parsed.error)));
        continue;
      }
      validatedOps.push(parsed.data);
      continue;
    }

    if (op.kind === "add_ideas") {
      const parsed = addIdeasOpSchema.safeParse({
        opId,
        kind: "add_ideas",
        status: "pending",
        items: pickItemKeys(op.items, IDEA_ITEM_KEYS),
      });
      if (!parsed.success) {
        errors.push(...prefixErrors(path, toFieldErrors(parsed.error)));
        continue;
      }
      ideaAddCount += parsed.data.items.length;
      validatedOps.push(parsed.data);
      continue;
    }

    if (op.kind === "promote_idea") {
      const idCheck = z.string().uuid({ message: "Provide a valid idea UUID." }).safeParse(op.ideaId);
      if (!idCheck.success) {
        errors.push(...prefixErrors(`${path}.ideaId`, toFieldErrors(idCheck.error)));
        continue;
      }
      const existingIdea = ctx.ideasById?.get(idCheck.data);
      if (!existingIdea) {
        errors.push({
          path: `${path}.ideaId`,
          code: "not_found",
          message: "No saved idea with that ID exists on this trip.",
        });
        continue;
      }
      const normalizedStatus =
        op.bookingStatus === "Needs booking"
          ? "needs_booking"
          : op.bookingStatus === "Not required"
            ? "not_required"
            : op.bookingStatus;
      const parsed = promoteIdeaOpSchema.safeParse({
        opId,
        kind: "promote_idea",
        status: "pending",
        ideaId: existingIdea.dto.id,
        ideaTitle: existingIdea.dto.title,
        ...(op.localDate !== undefined ? { localDate: op.localDate } : {}),
        ...(op.localTime !== undefined ? { localTime: op.localTime } : {}),
        ...(op.durationMinutes !== undefined ? { durationMinutes: op.durationMinutes } : {}),
        ...(normalizedStatus !== undefined ? { bookingStatus: normalizedStatus } : {}),
      });
      if (!parsed.success) {
        errors.push(...prefixErrors(path, toFieldErrors(parsed.error)));
        continue;
      }
      // Verify schedule rules (e.g. DST gap/ambiguous localTime) against effectiveTimeZone before staging.
      const schedCandidate = itemInputSchema.safeParse({
        type: existingIdea.dto.type,
        title: existingIdea.dto.title,
        location: existingIdea.dto.location,
        notes: existingIdea.dto.notes,
        links: existingIdea.dto.links,
        mapUrl: null,
        bookingStatus: parsed.data.bookingStatus,
        bookingDueDate: null,
        plannedPrice: existingIdea.dto.estimatedPrice
          ? { ...existingIdea.dto.estimatedPrice, label: "estimate" as const }
          : null,
        paidPrice: null,
        confirmationRef: null,
        localDate: parsed.data.localDate,
        localTime: parsed.data.localTime,
        timeZone: null,
        timeDisambiguation: null,
        durationMinutes: parsed.data.durationMinutes,
      });
      if (!schedCandidate.success) {
        errors.push(...prefixErrors(path, toFieldErrors(schedCandidate.error)));
        continue;
      }
      const schedErrs = scheduleErrors(schedCandidate.data, effectiveTimeZone);
      if (schedErrs.length) {
        errors.push(...prefixErrors(path, schedErrs));
        continue;
      }
      addCount += 1;
      ideaPromoteCount += 1;
      validatedOps.push(parsed.data);
      continue;
    }

    errors.push({
      path: `${path}.kind`,
      code: "invalid",
      message:
        "Op kind must be one of set_trip_details, add_item, update_item, delete_item, add_checklist_items, add_ideas, or promote_idea.",
    });
  }

  if (ctx.liveItemCount - deleteCount + addCount > ITEM_CAP) {
    errors.push({
      path: "ops",
      code: "item_cap",
      message: `Applying this proposal would exceed the ${ITEM_CAP}-event limit for a trip.`,
    });
  }

  if (ctx.ideasCount !== undefined && ctx.ideasCount - ideaPromoteCount + ideaAddCount > MAX_TRIP_IDEAS) {
    errors.push({
      path: "ops",
      code: "ideas_cap",
      message: `Applying this proposal would exceed the ${MAX_TRIP_IDEAS}-idea limit for a trip.`,
    });
  }

  if (errors.length > 0 || !parsedSummary.success) {
    return { ok: false, errors };
  }
  return { ok: true, data: { summary: parsedSummary.data, ops: validatedOps } };
}

/** Validates `propose_changes` in `/trips/new` draft mode (`set_trip_details` and `add_item` only). */
export function validateDraftProposalArgs(
  rawArgs: unknown,
  ctx: {
    draftTrip: Partial<DraftTripState>;
    draftItemCount: number;
    readEmails?: ReadonlyMap<string, EmailEvidence>;
    uploadEvidence?: UploadEvidence;
  },
): ValidationOutcome<ValidatedProposal> {
  if (!rawArgs || typeof rawArgs !== "object" || Array.isArray(rawArgs)) {
    return { ok: false, errors: [{ path: "", code: "invalid", message: "Expected a JSON object." }] };
  }
  const args = rawArgs as Record<string, unknown>;
  const errors: FieldError[] = [];

  const parsedSummary = summarySchema.safeParse(args.summary);
  if (!parsedSummary.success) errors.push(...prefixErrors("summary", toFieldErrors(parsedSummary.error)));

  if (!Array.isArray(args.ops) || args.ops.length === 0) {
    errors.push({ path: "ops", code: "invalid", message: "Provide at least one operation in ops." });
    return { ok: false, errors };
  }
  if (args.ops.length > MAX_PROPOSAL_OPS) {
    errors.push({
      path: "ops",
      code: "too_many",
      message: `A single proposal can include at most ${MAX_PROPOSAL_OPS} operations.`,
    });
    return { ok: false, errors };
  }

  let effectiveTimeZone = ctx.draftTrip.timeZone && isTimeZone(ctx.draftTrip.timeZone) ? ctx.draftTrip.timeZone : "UTC";
  let effectiveStartDate = ctx.draftTrip.startDate?.trim() || null;
  let effectiveEndDate = ctx.draftTrip.endDate?.trim() || null;
  let addCount = 0;
  const validatedOps: ProposalOp[] = [];

  for (let i = 0; i < args.ops.length; i++) {
    const rawOp = args.ops[i];
    const path = `ops[${i}]`;
    if (!rawOp || typeof rawOp !== "object" || Array.isArray(rawOp)) {
      errors.push({ path, code: "invalid", message: "Each op must be an object." });
      continue;
    }
    const op = rawOp as Record<string, unknown>;
    const opId = `draft-${i + 1}-${randomUUID().slice(0, 8)}`;

    if (op.kind === "set_trip_details") {
      const candidate = {
        opId,
        kind: "set_trip_details" as const,
        status: "pending" as const,
        ...(op.title !== undefined ? { title: op.title } : {}),
        ...(op.destination !== undefined ? { destination: op.destination } : {}),
        ...(op.startDate !== undefined ? { startDate: op.startDate } : {}),
        ...(op.endDate !== undefined ? { endDate: op.endDate } : {}),
        ...(op.timeZone !== undefined ? { timeZone: op.timeZone } : {}),
        ...(op.budget !== undefined ? { budget: op.budget } : {}),
      };
      const parsed = setTripDetailsOpSchema.safeParse(candidate);
      if (!parsed.success) {
        errors.push(...prefixErrors(path, toFieldErrors(parsed.error)));
        continue;
      }
      const nextStart = parsed.data.startDate ?? effectiveStartDate;
      const nextEnd = parsed.data.endDate ?? effectiveEndDate;
      if (nextStart && nextEnd) {
        if (nextStart > nextEnd) {
          errors.push({ path: `${path}.endDate`, code: "invalid", message: "The trip can't end before it starts." });
          continue;
        }
        if (!withinTripLength(nextStart, nextEnd)) {
          errors.push({
            path: `${path}.endDate`,
            code: "invalid",
            message: `A trip can be at most ${MAX_TRIP_DAYS} days long.`,
          });
          continue;
        }
      }
      effectiveStartDate = nextStart;
      effectiveEndDate = nextEnd;
      if (parsed.data.timeZone) effectiveTimeZone = parsed.data.timeZone;
      validatedOps.push(parsed.data);
      continue;
    }

    if (op.kind === "add_item") {
      addCount += 1;
      const ev = resolveOpEmailVerification(op, path, ctx.readEmails, false, ctx.uploadEvidence);
      if (!ev.ok) {
        errors.push(...ev.errors);
        continue;
      }
      const res = validateProposedItemForTrip(ev.data.item, effectiveTimeZone, `${path}.item`);
      if (!res.ok) {
        errors.push(...res.errors);
        continue;
      }
      const stagedItem: AiProposedItem = ev.data.emailEvidence
        ? { ...res.data.item, links: appendGmailLink(res.data.item.links, ev.data.emailEvidence) }
        : res.data.item;
      validatedOps.push(
        proposalOpSchema.parse({
          opId,
          kind: "add_item",
          status: "pending",
          item: stagedItem,
          ...(ev.data.emailEvidence ? { emailEvidence: ev.data.emailEvidence } : {}),
          ...(ev.data.uploadEvidence ? { uploadEvidence: ev.data.uploadEvidence } : {}),
        }),
      );
      continue;
    }

    errors.push({
      path: `${path}.kind`,
      code: "invalid",
      message: "In draft mode, only set_trip_details and add_item operations are allowed.",
    });
  }

  if (ctx.draftItemCount + addCount > MAX_DRAFT_ITEMS) {
    errors.push({
      path: "ops",
      code: "draft_cap",
      message: `A new trip draft can hold at most ${MAX_DRAFT_ITEMS} proposed events before saving.`,
    });
  }

  if (errors.length > 0 || !parsedSummary.success) {
    return { ok: false, errors };
  }
  return { ok: true, data: { summary: parsedSummary.data, ops: validatedOps } };
}

const BOOKING_LABELS: Record<ItemInput["bookingStatus"], string> = {
  not_required: "Not required",
  needs_booking: "Needs booking",
  booked: "Booked",
};

function capChangeText(text: string | null): string | null {
  if (text === null) return null;
  return text.length <= 1000 ? text : `${text.slice(0, 999)}…`;
}

function formatPrice(p: ItemInput["plannedPrice"], includeLabel = false): string | null {
  if (!p) return null;
  const base = `${trimAmount(p.amount)} ${p.currency}`;
  if (!includeLabel) return base;
  return p.label === "quote" ? `${base} (confirmed quote)` : `${base} (estimate)`;
}

function formatLinks(links: ItemInput["links"]): string | null {
  if (!links.length) return null;
  return links.map((l) => l.label).join(", ");
}

/** Computes concise human-readable `{ field, before, after }` entries for an `UpdateItemOp`. */
export function buildProposalFieldChanges(before: ItemInput, after: ItemInput): ProposalFieldChange[] {
  const changes: ProposalFieldChange[] = [];
  const push = (field: string, b: string | null, a: string | null) => {
    if (b === a) return;
    if (changes.length >= 30) return;
    changes.push({ field, before: capChangeText(b), after: capChangeText(a) });
  };

  push("Title", before.title, after.title);
  push("Type", before.type, after.type);
  push("Location", before.location, after.location);
  push("Notes", before.notes, after.notes);
  push("Links", formatLinks(before.links), formatLinks(after.links));
  push("Booking", BOOKING_LABELS[before.bookingStatus], BOOKING_LABELS[after.bookingStatus]);
  push("Confirmation #", before.confirmationRef, after.confirmationRef);
  const showPriceLabel = Boolean(
    before.plannedPrice && after.plannedPrice && before.plannedPrice.label !== after.plannedPrice.label,
  );
  push("Price", formatPrice(before.plannedPrice, showPriceLabel), formatPrice(after.plannedPrice, showPriceLabel));

  if (before.type === "flight" && after.type === "flight") {
    push("Planned departure", before.plannedDepartureDate, after.plannedDepartureDate);
    push("Airline", before.airline, after.airline);
    push("Flight number", before.flightNumber, after.flightNumber);
    push("Departure airport", before.departure.airportCode, after.departure.airportCode);
    push("Departure time", before.departure.localDateTime, after.departure.localDateTime);
    push("Departure time zone", before.departure.timeZone, after.departure.timeZone);
    push("Arrival airport", before.arrival.airportCode, after.arrival.airportCode);
    push("Arrival time", before.arrival.localDateTime, after.arrival.localDateTime);
    push("Arrival time zone", before.arrival.timeZone, after.arrival.timeZone);
  } else if (before.type !== "flight" && after.type !== "flight") {
    push("Date", before.localDate, after.localDate);
    push("Time", before.localTime, after.localTime);
    push("Time zone", before.timeZone, after.timeZone);
    push(
      "Duration",
      before.durationMinutes !== null ? `${before.durationMinutes} min` : null,
      after.durationMinutes !== null ? `${after.durationMinutes} min` : null,
    );
  }

  return changes;
}

/**
 * Extracts only the `ITEM_FIELDS` keys that changed between `before` and `after`, returning their
 * pre-edit values so the UI can restore them cleanly via field-level save Undo.
 */
export function buildUndoBeforeFields(before: ItemInput, after: ItemInput): Record<string, unknown> {
  const b = before as Record<string, unknown>;
  const a = after as Record<string, unknown>;
  const restore: Record<string, unknown> = {};
  for (const key of Object.keys(b)) {
    if (!sameValue(b[key], a[key])) {
      restore[key] = b[key];
    }
  }
  return restore;
}
