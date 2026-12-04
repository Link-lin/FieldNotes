import { z } from "zod";
import { flightReadyToBook } from "./booking";
import { isCurrencyCode } from "./currencies";
import { CHECKLIST_CATEGORIES, IDEA_TYPES, type GmailConnectionState } from "./dto";
import { MAX_URL_LENGTH, parseWebUrl } from "./map-links";
import { AMOUNT_PATTERN, PAID_AMOUNT_PATTERN, trimAmount } from "./money";
import type { ItemInput } from "./schemas";
import {
  canonicalTimeZone,
  isDate,
  isLocalDateTime,
  isTime,
  isTimeZone,
  MAX_TRIP_DAYS,
  withinTripLength,
} from "./time";

/*
 * Shared contract for the in-app AI Planner (CHAT-1 to CHAT-7):
 * pure TypeScript types and Zod schemas shared by the server engine, API routes,
 * /trips/new split workspace, and trip-page AI chat dock & proposals.
 * Zero server-only or React imports.
 */

// Disable Zod JIT `new Function` compilation in browsers so production CSP without `'unsafe-eval'` never throws EvalError.
if (typeof window !== "undefined") {
  z.config({ jitless: true });
}

export const MAX_CHAT_MESSAGE_CHARS = 8000;
export const MAX_DRAFT_CHAT_MESSAGES = 60;
export const MAX_DRAFT_ITEMS = 100;
export const MAX_INITIAL_ITEMS = 250;
export const MAX_INITIAL_MESSAGES = 100;

const noNul = (v: string) => !v.includes("\u0000");
const NO_NUL_MSG = { message: "Remove unsupported control characters." };
const dateStr = z.string().refine(isDate, { message: "Use a real date (YYYY-MM-DD)." });
const timeStr = z.string().refine(isTime, { message: "Use a 24-hour time (HH:MM)." });
const localDateTime = z.string().refine(isLocalDateTime, { message: "Use a local date and time (YYYY-MM-DDTHH:MM)." });
const zone = z
  .string()
  .max(100)
  .refine(isTimeZone, { message: "Choose a valid time zone." })
  .transform(canonicalTimeZone);
const currency = z.string().refine(isCurrencyCode, { message: "Choose a real currency code, like USD." });
const amount = z.string().regex(AMOUNT_PATTERN, { message: "Use zero or more, with up to 4 decimals." });
const paidAmount = z.string().regex(PAID_AMOUNT_PATTERN, { message: "Use zero or more, with up to 2 decimals." });
const optionalText = (max: number) =>
  z
    .string()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => (v === undefined || v === null || v.trim() === "" ? null : v.trim()));
const requiredNoNulText = (max: number, emptyMessage = "This field is required.") =>
  z
    .string()
    .refine(noNul, NO_NUL_MSG)
    .trim()
    .min(1, { message: emptyMessage })
    .max(max, { message: `Keep it to ${max} characters or fewer.` });
const optionalNoNulText = (max: number) =>
  z
    .string()
    .refine(noNul, NO_NUL_MSG)
    .trim()
    .max(max, { message: `Keep it to ${max} characters or fewer.` })
    .nullable()
    .optional()
    .transform((v) => (v == null || v === "" ? null : v));

export const aiMoneySchema = z.object({ amount, currency }).strict();
export type AiMoney = z.infer<typeof aiMoneySchema>;

export const aiIdeaMoneySchema = z.object({ amount: paidAmount, currency }).strict();

/** GMAIL-1, GMAIL-3: per-user Gmail connection state exposed to AI Planner controls. */
export const gmailConnectionStateSchema = z.enum(["disconnected", "connected", "expired"]);

/** GMAIL-4, GMAIL-6: server-verified metadata for a Gmail message read during the current AI turn. */
export const emailEvidenceSchema = z
  .object({
    messageId: z.string().trim().min(1).max(128),
    subject: z.string().max(300),
    sender: z.string().max(200),
    date: z.string().max(100),
    pdfFilenames: z.array(requiredNoNulText(120)).max(10).optional(),
  })
  .strict();
export type EmailEvidence = z.infer<typeof emailEvidenceSchema>;

/** BOOK-7, CHAT-12: transient user-uploaded booking PDF or pasted confirmation text sent on a chat turn. */
export const bookingAttachmentSchema = z
  .object({
    kind: z.enum(["pdf", "text"]),
    label: z.string().trim().min(1).max(120),
    text: z.string().trim().min(1).max(24_000),
  })
  .strict();
export type BookingAttachment = z.infer<typeof bookingAttachmentSchema>;

/** BOOK-7, CHAT-12: server-verified metadata stored on proposal ops sourced from an uploaded PDF or pasted text. */
export const uploadEvidenceSchema = z
  .object({
    kind: z.enum(["pdf", "text"]),
    label: z.string().trim().min(1).max(120),
  })
  .strict();
export type UploadEvidence = z.infer<typeof uploadEvidenceSchema>;

/** True when an add/update proposal op carries server-verified Gmail or uploaded booking evidence. */
export function hasVerifiedBookingEvidence(op: {
  emailEvidence?: EmailEvidence;
  uploadEvidence?: UploadEvidence;
}): boolean {
  return Boolean(op.emailEvidence || op.uploadEvidence);
}

/**
 * GMAIL-4, GMAIL-6, BOOK-7: optional verified booking state, price label, and confirmation reference
 * carried ONLY alongside server-verified `emailEvidence` or `uploadEvidence` on proposal ops.
 */
export const emailVerifiedBookingSchema = z
  .object({
    bookingStatus: z.literal("booked").optional(),
    priceLabel: z.enum(["estimate", "quote"]).optional(),
    confirmationRef: requiredNoNulText(80).optional(),
  })
  .strict();
export type EmailVerifiedBooking = z.infer<typeof emailVerifiedBookingSchema>;

const aiLinkSchema = z
  .object({
    label: z.string().trim().min(1).max(80),
    url: z
      .string()
      .max(MAX_URL_LENGTH)
      .refine((u) => parseWebUrl(u) !== null, { message: "Use an http or https link." }),
  })
  .strict();

const aiFlightEndpointSchema = z
  .object({
    airportCode: z
      .string()
      .transform((v) => v.trim().toUpperCase())
      .pipe(z.string().regex(/^[A-Z0-9]{3,4}$/, { message: "Use a three- or four-character airport code." }))
      .nullable()
      .optional()
      .transform((v) => v ?? null),
    localDateTime: localDateTime
      .nullable()
      .optional()
      .transform((v) => v ?? null),
    timeZone: zone
      .nullable()
      .optional()
      .transform((v) => v ?? null),
  })
  .strict();

const aiCommonItemFields = {
  title: z.string().trim().min(1, { message: "Describe what it is." }).max(200),
  location: optionalText(500),
  notes: optionalText(5000),
  links: z.array(aiLinkSchema).max(20).default([]),
  plannedPrice: aiMoneySchema
    .nullable()
    .optional()
    .transform((v) => v ?? null),
};

const aiProposedFlightSchema = z
  .object({
    type: z.literal("flight"),
    bookingStatus: z.literal("needs_booking").default("needs_booking"),
    plannedDepartureDate: dateStr
      .nullable()
      .optional()
      .transform((v) => v ?? null),
    airline: optionalText(120),
    flightNumber: optionalText(24),
    departure: aiFlightEndpointSchema.default({ airportCode: null, localDateTime: null, timeZone: null }),
    arrival: aiFlightEndpointSchema.default({ airportCode: null, localDateTime: null, timeZone: null }),
    ...aiCommonItemFields,
  })
  .strict();

const aiProposedOtherItemSchema = z
  .object({
    type: z.enum(["lodging", "transport", "meal", "activity", "other"]),
    bookingStatus: z.enum(["needs_booking", "not_required"]).default("not_required"),
    localDate: dateStr
      .nullable()
      .optional()
      .transform((v) => v ?? null),
    localTime: timeStr
      .nullable()
      .optional()
      .transform((v) => v ?? null),
    timeZone: zone
      .nullable()
      .optional()
      .transform((v) => v ?? null),
    durationMinutes: z
      .number()
      .int()
      .min(1)
      .max(20160)
      .nullable()
      .optional()
      .transform((v) => v ?? null),
    ...aiCommonItemFields,
  })
  .strict();

/**
 * Validated item proposed by the AI Planner (CHAT-4, CHAT-5).
 * Never accepts `booked`, `bookingDueDate`, `mapUrl`, `coordinates`, or price `label: "quote"`.
 */
export const aiProposedItemSchema = z
  .discriminatedUnion("type", [aiProposedFlightSchema, aiProposedOtherItemSchema])
  .superRefine((item, ctx) => {
    const add = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
    if (item.type === "flight") {
      for (const side of ["departure", "arrival"] as const) {
        const ep = item[side];
        if (ep.localDateTime && !ep.timeZone) add([side, "timeZone"], "Add the airport's time zone.");
      }
      if (item.plannedDepartureDate && item.departure.localDateTime) {
        add(["plannedDepartureDate"], "Use either a planned date or the exact departure time.");
      }
    } else if (item.localTime && !item.localDate) {
      add(["localTime"], "A time needs a date.");
    }
  });

export type AiProposedItem = z.infer<typeof aiProposedItemSchema>;
export type AiProposedItemInput = z.input<typeof aiProposedItemSchema>;

/**
 * Converts a validated AI-proposed item into an ItemInput.
 * Only when server-verified `emailVerified` is explicitly provided (GMAIL-4) may `bookingStatus`
 * become `booked` or `plannedPrice.label` become `quote`.
 */
export function proposedItemToItemInput(item: AiProposedItem, emailVerified?: EmailVerifiedBooking | null): ItemInput {
  const priceLabel = emailVerified?.priceLabel === "quote" ? ("quote" as const) : ("estimate" as const);
  const plannedPrice = item.plannedPrice ? { ...item.plannedPrice, label: priceLabel } : null;
  const bookingStatus = emailVerified?.bookingStatus === "booked" ? ("booked" as const) : item.bookingStatus;
  const confirmationRef = emailVerified?.confirmationRef ?? null;
  if (item.type === "flight") {
    return {
      type: "flight",
      title: item.title,
      location: item.location,
      notes: item.notes,
      links: item.links,
      mapUrl: null,
      bookingStatus,
      bookingDueDate: null,
      plannedPrice,
      paidPrice: null,
      confirmationRef,
      plannedDepartureDate: item.plannedDepartureDate,
      airline: item.airline,
      flightNumber: item.flightNumber,
      departure: { ...item.departure, timeDisambiguation: null },
      arrival: { ...item.arrival, timeDisambiguation: null },
    };
  }
  return {
    type: item.type,
    title: item.title,
    location: item.location,
    notes: item.notes,
    links: item.links,
    mapUrl: null,
    bookingStatus,
    bookingDueDate: null,
    plannedPrice,
    paidPrice: null,
    confirmationRef,
    localDate: item.localDate,
    localTime: item.localTime,
    timeZone: item.timeZone,
    timeDisambiguation: null,
    durationMinutes: item.durationMinutes,
  };
}

const endpointPatchSchema = z
  .object({
    airportCode: z.string().max(4).nullable().optional(),
    localDateTime: z.string().max(16).nullable().optional(),
    timeZone: z.string().max(100).nullable().optional(),
  })
  .strict();

/**
 * Shared AI item patch schema (CHAT-5), used by both server `applyAiPatch` and client proposal DTOs.
 * `null` clears an optional field; an omitted field is left alone. Never allows `Booked`, `mapUrl`,
 * `coordinates`, `bookingDueDate`, or switching to `flight`.
 */
export const aiItemPatchSchema = z
  .object({
    title: z.string().max(200).optional(),
    type: z
      .enum(["lodging", "transport", "meal", "activity", "other"], {
        message:
          "An item can't become a flight, and a flight can't become another type. Delete it and add the right one.",
      })
      .optional(),
    location: z.string().max(500).nullable().optional(),
    notes: z.string().max(5000).nullable().optional(),
    links: z
      .array(z.object({ label: z.string().max(80), url: z.string().max(MAX_URL_LENGTH) }).strict())
      .max(20)
      .optional(),
    plannedPrice: z
      .object({ amount: z.string().max(40), currency: z.string().max(3) })
      .strict()
      .nullable()
      .optional(),
    localDate: z.string().max(10).nullable().optional(),
    localTime: z.string().max(5).nullable().optional(),
    timeZone: z.string().max(100).nullable().optional(),
    durationMinutes: z.number().int().nullable().optional(),
    bookingStatus: z.enum(["Needs booking", "Not required"]).optional(),
    flightDetails: z
      .object({
        plannedDepartureDate: z.string().max(10).nullable().optional(),
        airline: z.string().max(120).nullable().optional(),
        flightNumber: z.string().max(24).nullable().optional(),
        departure: endpointPatchSchema.optional(),
        arrival: endpointPatchSchema.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type AiItemPatchDTO = z.infer<typeof aiItemPatchSchema>;

export const proposalOpStatusSchema = z.enum(["pending", "applied", "dismissed"]);
export type ProposalOpStatus = z.infer<typeof proposalOpStatusSchema>;

const opIdSchema = z.string().trim().min(1).max(64);

const setTripDetailsFieldShape = {
  title: z.string().trim().min(1).max(120).optional(),
  destination: z.string().trim().min(1).max(160).optional(),
  startDate: dateStr.optional(),
  endDate: dateStr.optional(),
  timeZone: zone.optional(),
  budget: aiMoneySchema.nullable().optional(),
};

function validateSetTripDetailsFields(
  op: {
    title?: string;
    destination?: string;
    startDate?: string;
    endDate?: string;
    timeZone?: string;
    budget?: AiMoney | null;
  },
  ctx: z.RefinementCtx,
) {
  const hasChange =
    op.title !== undefined ||
    op.destination !== undefined ||
    op.startDate !== undefined ||
    op.endDate !== undefined ||
    op.timeZone !== undefined ||
    op.budget !== undefined;
  if (!hasChange) {
    ctx.addIssue({ code: "custom", path: [], message: "Specify at least one trip detail to update." });
  }
  if (op.startDate && op.endDate) {
    if (op.startDate > op.endDate) {
      ctx.addIssue({ code: "custom", path: ["endDate"], message: "The trip can't end before it starts." });
    } else if (!withinTripLength(op.startDate, op.endDate)) {
      ctx.addIssue({
        code: "custom",
        path: ["endDate"],
        message: `A trip can be at most ${MAX_TRIP_DAYS} days long.`,
      });
    }
  }
}

export const setTripDetailsOverrideSchema = z
  .object(setTripDetailsFieldShape)
  .strict()
  .superRefine(validateSetTripDetailsFields);
export type SetTripDetailsOverride = z.infer<typeof setTripDetailsOverrideSchema>;

export const setTripDetailsOpSchema = z
  .object({
    opId: opIdSchema,
    kind: z.literal("set_trip_details"),
    status: proposalOpStatusSchema,
    ...setTripDetailsFieldShape,
  })
  .strict()
  .superRefine(validateSetTripDetailsFields);
export type SetTripDetailsOp = z.infer<typeof setTripDetailsOpSchema>;

function validateVerifiedItemEvidence(
  op: {
    item: AiProposedItem;
    emailEvidence?: EmailEvidence;
    uploadEvidence?: UploadEvidence;
    emailVerifiedBooking?: EmailVerifiedBooking;
  },
  ctx: z.RefinementCtx,
) {
  if (op.emailEvidence && op.uploadEvidence) {
    ctx.addIssue({
      code: "custom",
      path: ["uploadEvidence"],
      message: "Specify either emailEvidence or uploadEvidence, not both.",
    });
  }
  if (op.emailVerifiedBooking !== undefined) {
    if (!hasVerifiedBookingEvidence(op)) {
      ctx.addIssue({
        code: "custom",
        path: ["emailVerifiedBooking"],
        message: "Verified booking details require emailEvidence or uploadEvidence.",
      });
    }
    if (
      op.emailVerifiedBooking.bookingStatus === "booked" &&
      op.item.type === "flight" &&
      !flightReadyToBook(op.item)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["emailVerifiedBooking", "bookingStatus"],
        message: "Add departure and arrival airports, local times, and time zones before marking a flight Booked.",
      });
    }
    if (op.emailVerifiedBooking.priceLabel === "quote" && !op.item.plannedPrice) {
      ctx.addIssue({
        code: "custom",
        path: ["emailVerifiedBooking", "priceLabel"],
        message: "A confirmed quote requires a planned price.",
      });
    }
  }
}

export const addItemOpSchema = z
  .object({
    opId: opIdSchema,
    kind: z.literal("add_item"),
    status: proposalOpStatusSchema,
    item: aiProposedItemSchema,
    emailEvidence: emailEvidenceSchema.optional(),
    uploadEvidence: uploadEvidenceSchema.optional(),
    emailVerifiedBooking: emailVerifiedBookingSchema.optional(),
  })
  .strict()
  .superRefine(validateVerifiedItemEvidence);
export type AddItemOp = z.infer<typeof addItemOpSchema>;

export const proposalFieldChangeSchema = z
  .object({
    field: z.string().trim().min(1).max(60),
    before: z.string().max(1000).nullable(),
    after: z.string().max(1000).nullable(),
  })
  .strict();
export type ProposalFieldChange = z.infer<typeof proposalFieldChangeSchema>;

export const updateItemOpSchema = z
  .object({
    opId: opIdSchema,
    kind: z.literal("update_item"),
    status: proposalOpStatusSchema,
    itemId: z.string().uuid(),
    itemTitle: z.string().trim().min(1).max(200),
    baseVersion: z.number().int().min(1),
    patch: aiItemPatchSchema,
    changes: z.array(proposalFieldChangeSchema).max(30),
    emailEvidence: emailEvidenceSchema.optional(),
    uploadEvidence: uploadEvidenceSchema.optional(),
    emailVerifiedBooking: emailVerifiedBookingSchema.optional(),
  })
  .strict()
  .superRefine((op, ctx) => {
    if (op.emailEvidence && op.uploadEvidence) {
      ctx.addIssue({
        code: "custom",
        path: ["uploadEvidence"],
        message: "Specify either emailEvidence or uploadEvidence, not both.",
      });
    }
    const hasVerifiedChange =
      op.emailVerifiedBooking?.bookingStatus !== undefined ||
      op.emailVerifiedBooking?.priceLabel !== undefined ||
      op.emailVerifiedBooking?.confirmationRef !== undefined;
    if (Object.keys(op.patch).length === 0 && !hasVerifiedChange) {
      ctx.addIssue({
        code: "custom",
        path: ["patch"],
        message: "Nothing to change: send at least one field.",
      });
    }
    if (op.emailVerifiedBooking !== undefined && !hasVerifiedBookingEvidence(op)) {
      ctx.addIssue({
        code: "custom",
        path: ["emailVerifiedBooking"],
        message: "Verified booking details require emailEvidence or uploadEvidence.",
      });
    }
  });
export type UpdateItemOp = z.infer<typeof updateItemOpSchema>;

export const deleteItemOpSchema = z
  .object({
    opId: opIdSchema,
    kind: z.literal("delete_item"),
    status: proposalOpStatusSchema,
    itemId: z.string().uuid(),
    itemTitle: z.string().trim().min(1).max(200),
    baseVersion: z.number().int().min(1),
    reason: z.string().trim().min(1).max(300).optional(),
  })
  .strict();
export type DeleteItemOp = z.infer<typeof deleteItemOpSchema>;

/** PREP-3: AI-staged checklist item additions (1–40 items; deduplicated case-insensitively per category on apply). */
export const addChecklistItemsOpSchema = z
  .object({
    opId: opIdSchema,
    kind: z.literal("add_checklist_items"),
    status: proposalOpStatusSchema,
    items: z
      .array(
        z
          .object({
            category: z.enum(CHECKLIST_CATEGORIES).default("other"),
            label: requiredNoNulText(200, "Add a checklist item."),
            note: optionalNoNulText(500),
          })
          .strict(),
      )
      .min(1)
      .max(40),
  })
  .strict();
export type AddChecklistItemsOp = z.infer<typeof addChecklistItemsOpSchema>;

/** IDEA-2: AI-staged candidate ideas (1–20 non-flight items; enforces 100-idea cap). */
export const addIdeasOpSchema = z
  .object({
    opId: opIdSchema,
    kind: z.literal("add_ideas"),
    status: proposalOpStatusSchema,
    items: z
      .array(
        z
          .object({
            type: z.enum(IDEA_TYPES).default("activity"),
            title: requiredNoNulText(200, "Give the idea a title."),
            location: optionalNoNulText(500),
            notes: optionalNoNulText(5000),
            estimatedPrice: aiIdeaMoneySchema
              .nullable()
              .optional()
              .transform((v) => v ?? null),
          })
          .strict(),
      )
      .min(1)
      .max(20),
  })
  .strict();
export type AddIdeasOp = z.infer<typeof addIdeasOpSchema>;

/** IDEA-2: AI-staged promotion of an existing trip idea into the live itinerary (never `booked`). */
export const promoteIdeaOpSchema = z
  .object({
    opId: opIdSchema,
    kind: z.literal("promote_idea"),
    status: proposalOpStatusSchema,
    ideaId: z.string().uuid(),
    ideaTitle: requiredNoNulText(200),
    localDate: dateStr
      .nullable()
      .optional()
      .transform((v) => v ?? null),
    localTime: timeStr
      .nullable()
      .optional()
      .transform((v) => v ?? null),
    durationMinutes: z
      .number()
      .int()
      .min(1)
      .max(20160)
      .nullable()
      .optional()
      .transform((v) => v ?? null),
    bookingStatus: z.enum(["not_required", "needs_booking"]).default("not_required"),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.localTime && !val.localDate) {
      ctx.addIssue({ code: "custom", path: ["localTime"], message: "A time needs a date." });
    }
  });
export type PromoteIdeaOp = z.infer<typeof promoteIdeaOpSchema>;

export const proposalOpSchema = z.discriminatedUnion("kind", [
  setTripDetailsOpSchema,
  addItemOpSchema,
  updateItemOpSchema,
  deleteItemOpSchema,
  addChecklistItemsOpSchema,
  addIdeasOpSchema,
  promoteIdeaOpSchema,
]);
export type ProposalOp = z.infer<typeof proposalOpSchema>;

export const proposalStatusSchema = z.enum(["pending", "applied", "discarded"]);
export type ProposalStatus = z.infer<typeof proposalStatusSchema>;

export const tripProposalDtoSchema = z
  .object({
    id: z.string().uuid(),
    tripId: z.string().uuid(),
    messageId: z.string().uuid().nullable(),
    status: proposalStatusSchema,
    summary: z.string().trim().min(1).max(300),
    ops: z.array(proposalOpSchema),
    createdAt: z.string(),
    resolvedAt: z.string().nullable(),
  })
  .strict();
export type TripProposalDTO = z.infer<typeof tripProposalDtoSchema>;

export const directChangeUndoPayloadSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("delete_created") }).strict(),
  z.object({ kind: z.literal("restore_fields"), before: z.record(z.string(), z.unknown()) }).strict(),
]);
export type DirectChangeUndoPayload = z.infer<typeof directChangeUndoPayloadSchema>;

export const directChangeReceiptSchema = z
  .object({
    kind: z.enum(["add_item", "update_item"]),
    itemId: z.string().uuid(),
    title: z.string().trim().min(1).max(200),
    summary: z.string().trim().min(1).max(300),
    itemVersion: z.number().int().min(1),
    undoPayload: directChangeUndoPayloadSchema.optional(),
  })
  .strict();
export type DirectChangeReceipt = z.infer<typeof directChangeReceiptSchema>;

export const chatMessageMetadataSchema = z
  .object({
    directChanges: z.array(directChangeReceiptSchema).max(20).optional(),
    proposalId: z.string().uuid().optional(),
  })
  .strict();
export type ChatMessageMetadata = z.infer<typeof chatMessageMetadataSchema>;

export const chatRoleSchema = z.enum(["user", "assistant"]);
export type ChatRole = z.infer<typeof chatRoleSchema>;

export const chatMessageInputSchema = z
  .object({
    role: chatRoleSchema,
    content: z.string().trim().min(1).max(MAX_CHAT_MESSAGE_CHARS),
  })
  .strict();
export type ChatMessageInput = z.infer<typeof chatMessageInputSchema>;

export const tripChatMessageDtoSchema = z
  .object({
    id: z.string().uuid(),
    role: chatRoleSchema,
    content: z.string(),
    metadata: chatMessageMetadataSchema.nullable(),
    createdAt: z.string(),
  })
  .strict();
export type TripChatMessageDTO = z.infer<typeof tripChatMessageDtoSchema>;

export type ActiveAiRunDTO = {
  id: string;
  status: "running";
  currentStep: string | null;
  currentDetail: string | null;
  startedAt: string;
  canStream: boolean; // false if gmailUsed && run.userId !== actor.userId
  canCancel: boolean; // true for creator or trip owner
};

export type TripChatStateDTO = {
  aiConfigured: boolean;
  gmailStatus: GmailConnectionState;
  messages: TripChatMessageDTO[];
  pendingProposals: TripProposalDTO[];
  activeRun: ActiveAiRunDTO | null;
};

export type DraftTripState = {
  title: string;
  destination: string;
  startDate: string;
  endDate: string;
  timeZone: string;
  budget: AiMoney | null;
};

export const draftTripStatePartialSchema = z
  .object({
    title: z.string().max(120).optional(),
    destination: z.string().max(160).optional(),
    startDate: z.string().max(10).optional(),
    endDate: z.string().max(10).optional(),
    timeZone: z.string().max(100).optional(),
    budget: aiMoneySchema.nullable().optional(),
  })
  .strict();

export const placeDtoSchema = z
  .object({
    id: z.string().max(120),
    label: z.string().max(200),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    kind: z.enum(["city", "country"]),
    timeZones: z.array(z.string().max(100)).max(50),
  })
  .strict();

export const draftChatHistoryMessageSchema = z
  .object({
    role: chatRoleSchema,
    content: z.string().trim().min(1).max(MAX_CHAT_MESSAGE_CHARS),
  })
  .strict();

export const draftDetailFieldSchema = z.enum(["title", "destination", "startDate", "endDate", "timeZone", "budget"]);
export type DraftDetailField = z.infer<typeof draftDetailFieldSchema>;

export const persistedDraftProposedDetailsSchema = z
  .object({
    summary: z.string().max(500),
    title: z.string().max(200).optional(),
    destination: z.string().max(200).optional(),
    startDate: z.string().max(20).optional(),
    endDate: z.string().max(20).optional(),
    timeZone: z.string().max(100).optional(),
    budget: aiMoneySchema.nullable().optional(),
  })
  .strict();
export type PersistedDraftProposedDetails = z.infer<typeof persistedDraftProposedDetailsSchema>;

export const persistedDraftItemSchema = z
  .object({
    clientId: z.string().min(1).max(64),
    item: aiProposedItemSchema,
    emailEvidence: emailEvidenceSchema.optional(),
    uploadEvidence: uploadEvidenceSchema.optional(),
    emailVerifiedBooking: emailVerifiedBookingSchema.optional(),
  })
  .strict()
  .superRefine(validateVerifiedItemEvidence);
export type PersistedDraftItem = z.infer<typeof persistedDraftItemSchema>;

export const persistedNewTripDraftSchema = z
  .object({
    title: z.string().max(200),
    destination: z.string().max(200),
    startDate: z.string().max(20),
    endDate: z.string().max(20),
    chosenZone: z.string().max(100).nullable(),
    zoneTouched: z.boolean(),
    place: placeDtoSchema.nullable().optional(),
    budgetAmount: z.string().max(40),
    budgetCurrency: z.string().max(10),
    touchedFields: z.array(draftDetailFieldSchema).max(6),
    proposedDetails: persistedDraftProposedDetailsSchema.nullable(),
    draftItems: z.array(persistedDraftItemSchema).max(MAX_INITIAL_ITEMS),
    messages: z.array(draftChatHistoryMessageSchema).max(MAX_INITIAL_MESSAGES),
  })
  .strict();
export type PersistedNewTripDraft = z.infer<typeof persistedNewTripDraftSchema>;

export type NewTripDraftStateDTO = {
  draft: PersistedNewTripDraft | null;
  updatedAt: string | null;
  activeRun: ActiveAiRunDTO | null;
};

/**
 * CHAT-10: pure helper matching `NewTripWorkspace.handleDraftProposal` semantics so both the
 * server background draft run manager and the client UI apply staged draft proposal ops identically.
 */
export function applyProposalOpsToDraftState(
  state: PersistedNewTripDraft,
  summary: string,
  ops: readonly ProposalOp[],
): PersistedNewTripDraft {
  let title = state.title;
  let destination = state.destination;
  let startDate = state.startDate;
  let endDate = state.endDate;
  let chosenZone = state.chosenZone;
  let place = state.place;
  let budgetAmount = state.budgetAmount;
  let budgetCurrency = state.budgetCurrency;
  let proposedDetails = state.proposedDetails ? { ...state.proposedDetails } : null;
  let draftItems = [...state.draftItems];
  const touched = new Set(state.touchedFields);

  for (const op of ops) {
    if (op.kind === "set_trip_details") {
      const conflicts: Partial<SetTripDetailsOp> = {};

      if (op.title !== undefined) {
        if (!touched.has("title") || !title.trim()) {
          title = op.title;
        } else if (title.trim() !== op.title) {
          conflicts.title = op.title;
        }
      }
      if (op.destination !== undefined) {
        if (!touched.has("destination") || !destination.trim()) {
          destination = op.destination;
          place = null;
        } else if (destination.trim() !== op.destination) {
          conflicts.destination = op.destination;
        }
      }
      if (op.startDate !== undefined) {
        if (!touched.has("startDate") || !startDate) {
          startDate = op.startDate;
        } else if (startDate !== op.startDate) {
          conflicts.startDate = op.startDate;
        }
      }
      if (op.endDate !== undefined) {
        if (!touched.has("endDate") || !endDate) {
          endDate = op.endDate;
        } else if (endDate !== op.endDate) {
          conflicts.endDate = op.endDate;
        }
      }
      if (op.timeZone !== undefined) {
        if (!touched.has("timeZone") && !state.zoneTouched) {
          chosenZone = op.timeZone;
        } else if (chosenZone !== op.timeZone) {
          conflicts.timeZone = op.timeZone;
        }
      }
      if (op.budget !== undefined) {
        if (!touched.has("budget") || !budgetAmount.trim()) {
          if (op.budget === null) {
            budgetAmount = "";
          } else {
            budgetAmount = trimAmount(op.budget.amount);
            budgetCurrency = op.budget.currency;
          }
        } else {
          const curKey = budgetAmount.trim() ? `${trimAmount(budgetAmount)}:${budgetCurrency}` : "";
          const nextKey = op.budget ? `${trimAmount(op.budget.amount)}:${op.budget.currency}` : "";
          if (curKey !== nextKey) conflicts.budget = op.budget;
        }
      }

      if (Object.keys(conflicts).length > 0) {
        proposedDetails = {
          summary: summary.slice(0, 500),
          title: conflicts.title !== undefined ? conflicts.title : proposedDetails?.title,
          destination: conflicts.destination !== undefined ? conflicts.destination : proposedDetails?.destination,
          startDate: conflicts.startDate !== undefined ? conflicts.startDate : proposedDetails?.startDate,
          endDate: conflicts.endDate !== undefined ? conflicts.endDate : proposedDetails?.endDate,
          timeZone: conflicts.timeZone !== undefined ? conflicts.timeZone : proposedDetails?.timeZone,
          budget: conflicts.budget !== undefined ? conflicts.budget : proposedDetails?.budget,
        };
      }
    } else if (op.kind === "add_item") {
      const nextEntry: PersistedDraftItem = {
        clientId: op.opId,
        item: op.item,
        ...(op.emailEvidence ? { emailEvidence: op.emailEvidence } : {}),
        ...(op.uploadEvidence ? { uploadEvidence: op.uploadEvidence } : {}),
        ...(op.emailVerifiedBooking ? { emailVerifiedBooking: op.emailVerifiedBooking } : {}),
      };
      const idx = draftItems.findIndex((entry) => entry.clientId === op.opId);
      if (idx >= 0) {
        draftItems[idx] = nextEntry;
      } else if (draftItems.length < MAX_INITIAL_ITEMS) {
        draftItems.push(nextEntry);
      }
    } else if (op.kind === "delete_item") {
      draftItems = draftItems.filter((entry) => entry.clientId !== op.itemId);
    }
  }

  return {
    title,
    destination,
    startDate,
    endDate,
    chosenZone,
    zoneTouched: state.zoneTouched,
    ...(place !== undefined ? { place } : {}),
    budgetAmount,
    budgetCurrency,
    touchedFields: [...state.touchedFields],
    proposedDetails,
    draftItems,
    messages: [...state.messages],
  };
}

export const draftChatRequestSchema = z
  .object({
    messages: z.array(chatMessageInputSchema).min(1).max(MAX_DRAFT_CHAT_MESSAGES),
    draftTrip: draftTripStatePartialSchema.default({}),
    draftItems: z
      .array(
        z
          .object({
            opId: opIdSchema,
            item: aiProposedItemSchema,
          })
          .strict(),
      )
      .max(MAX_DRAFT_ITEMS)
      .default([]),
    draftSnapshot: persistedNewTripDraftSchema.optional(),
    bookingAttachment: bookingAttachmentSchema.optional(),
  })
  .strict();
export type DraftChatRequest = z.infer<typeof draftChatRequestSchema>;

export const tripChatPostSchema = z
  .object({
    message: z.string().trim().max(MAX_CHAT_MESSAGE_CHARS).default(""),
    bookingAttachment: bookingAttachmentSchema.optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (!val.message && !val.bookingAttachment) {
      ctx.addIssue({ code: "custom", path: ["message"], message: "Write a message first." });
    }
  });
export const tripChatRequestSchema = tripChatPostSchema;
export type TripChatPostRequest = z.infer<typeof tripChatPostSchema>;

export const applyProposalOverrideSchema = z
  .object({
    item: aiProposedItemSchema.optional(),
    patch: aiItemPatchSchema.optional(),
    tripDetails: setTripDetailsOverrideSchema.optional(),
    /** GMAIL-4: allowed only when overriding an op that carries server-verified `emailEvidence`. */
    emailVerifiedBooking: emailVerifiedBookingSchema.optional(),
    /** GMAIL-8: explicit user opt-in to record a verified quote's planned price as paid on apply. */
    recordPaid: z.boolean().optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const payloadCount = [val.item !== undefined, val.patch !== undefined, val.tripDetails !== undefined].filter(
      Boolean,
    ).length;
    if (payloadCount > 1) {
      ctx.addIssue({
        code: "custom",
        path: [],
        message: "Specify at most one of item, patch, or tripDetails in override.",
      });
    }
    if (payloadCount === 0 && val.emailVerifiedBooking === undefined && val.recordPaid === undefined) {
      ctx.addIssue({
        code: "custom",
        path: [],
        message: "Specify at least one override field.",
      });
    }
    if (val.patch !== undefined) {
      const hasVerifiedChange =
        val.emailVerifiedBooking?.bookingStatus !== undefined ||
        val.emailVerifiedBooking?.priceLabel !== undefined ||
        val.emailVerifiedBooking?.confirmationRef !== undefined;
      if (Object.keys(val.patch).length === 0 && !hasVerifiedChange && val.recordPaid !== true) {
        ctx.addIssue({
          code: "custom",
          path: ["patch"],
          message: "Nothing to change: send at least one field.",
        });
      }
    }
    if (val.tripDetails !== undefined && (val.emailVerifiedBooking !== undefined || val.recordPaid !== undefined)) {
      ctx.addIssue({
        code: "custom",
        path: val.recordPaid !== undefined ? ["recordPaid"] : ["emailVerifiedBooking"],
        message: "emailVerifiedBooking and recordPaid cannot be used with tripDetails overrides.",
      });
    }
  });
export type ApplyProposalOverride = z.infer<typeof applyProposalOverrideSchema>;

export const applyProposalRequestSchema = z
  .object({
    opId: opIdSchema.optional(),
    opIds: z.array(opIdSchema).min(1).max(100).optional(),
    override: applyProposalOverrideSchema.optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.opId !== undefined && val.opIds !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["opIds"],
        message: "Specify either opId or opIds, not both.",
      });
    }
    if (val.override !== undefined && val.opId === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["opId"],
        message: "An override requires a single opId.",
      });
    }
  });
export type ApplyProposalRequest = z.infer<typeof applyProposalRequestSchema>;

export type ApplyProposalConflict = {
  opId: string;
  message: string;
};

export type ApplyProposalResponse = {
  proposal: TripProposalDTO;
  appliedItemIds: string[];
  conflicts: ApplyProposalConflict[];
};

export const dismissProposalRequestSchema = z
  .object({
    opId: opIdSchema.optional(),
    opIds: z.array(opIdSchema).min(1).max(100).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.opId !== undefined && val.opIds !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["opIds"],
        message: "Specify either opId or opIds, not both.",
      });
    }
  });
export type DismissProposalRequest = z.infer<typeof dismissProposalRequestSchema>;

export type DismissProposalResponse = {
  proposal: TripProposalDTO;
};

export const toolStatusStepSchema = z.enum([
  "searching_gmail",
  "reading_email",
  "applying_change",
  "staging_proposal",
  "updating_draft",
]);
export type ToolStatusStep = z.infer<typeof toolStatusStepSchema>;

export const aiStreamEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("run_started"), runId: z.string().uuid() }).strict(),
  z.object({ type: z.literal("token"), text: z.string() }).strict(),
  z
    .object({
      type: z.literal("tool_status"),
      step: toolStatusStepSchema,
      detail: z.string().min(1).max(160),
      count: z.number().int().min(1).max(100).optional(),
      total: z.number().int().min(1).max(100).optional(),
    })
    .strict(),
  z.object({ type: z.literal("direct_change"), receipt: directChangeReceiptSchema }).strict(),
  z.object({ type: z.literal("proposal"), proposal: tripProposalDtoSchema }).strict(),
  z
    .object({
      type: z.literal("draft_proposal"),
      summary: z.string().trim().min(1).max(300),
      ops: z.array(proposalOpSchema),
    })
    .strict(),
  z
    .object({
      type: z.literal("done"),
      message: z.union([
        tripChatMessageDtoSchema,
        z.object({ role: z.literal("assistant"), content: z.string() }).strict(),
      ]),
    })
    .strict(),
  z.object({ type: z.literal("gmail_expired"), message: z.string() }).strict(),
  z.object({ type: z.literal("cancelled"), runId: z.string().uuid() }).strict(),
  z.object({ type: z.literal("error"), code: z.string(), message: z.string() }).strict(),
]);
export type AiStreamEvent = z.infer<typeof aiStreamEventSchema>;
