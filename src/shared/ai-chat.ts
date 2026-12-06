import { z } from "zod";
import { flightReadyToBook } from "./booking";
import { CHECKLIST_CATEGORIES, IDEA_TYPES, type GmailConnectionState, type PlanItemDTO } from "./dto";
import { MAX_URL_LENGTH, parseWebUrl } from "./map-links";
import { trimAmount } from "./money";
import * as p from "./schema-primitives";
import type { ItemInput } from "./schemas";
import { MAX_TRIP_DAYS, withinTripLength } from "./time";

export const MAX_CHAT_MESSAGE_CHARS = 8000;
export const MAX_DRAFT_CHAT_MESSAGES = 60;
export const MAX_DRAFT_ITEMS = 100;
export const MAX_INITIAL_ITEMS = 250;
export const MAX_INITIAL_MESSAGES = 100;
export const MAX_CHECKLIST_BATCH = 40;
export const MAX_IDEAS_BATCH = 20;

const tStr = (max: number, msg?: string) =>
  msg ? z.string().trim().min(1, { message: msg }).max(max) : z.string().trim().min(1).max(max);
const maxStr = (max: number) => z.string().max(max);
const nOptStr = (max: number) => z.string().max(max).nullable().optional();

export const aiMoneySchema = p.moneySchema;
export type AiMoney = z.infer<typeof aiMoneySchema>;
export const aiIdeaMoneySchema = p.paidMoneySchema;
export const gmailConnectionStateSchema = z.enum(["disconnected", "connected", "expired"]);

export const emailEvidenceSchema = p.strictObj({
  messageId: tStr(128),
  subject: maxStr(300),
  sender: maxStr(200),
  date: maxStr(100),
  pdfFilenames: z.array(p.requiredNoNulText(120)).max(10).optional(),
});
export type EmailEvidence = z.infer<typeof emailEvidenceSchema>;

export const bookingAttachmentSchema = p.strictObj({
  kind: z.enum(["pdf", "text"]),
  label: tStr(120),
  text: tStr(24_000),
});
export type BookingAttachment = z.infer<typeof bookingAttachmentSchema>;

export const uploadEvidenceSchema = p.strictObj({ kind: z.enum(["pdf", "text"]), label: tStr(120) });
export type UploadEvidence = z.infer<typeof uploadEvidenceSchema>;

export const hasVerifiedBookingEvidence = (op: { emailEvidence?: EmailEvidence; uploadEvidence?: UploadEvidence }) =>
  Boolean(op.emailEvidence || op.uploadEvidence);

export const emailVerifiedBookingSchema = p.strictObj({
  bookingStatus: z.literal("booked").optional(),
  priceLabel: z.enum(["estimate", "quote"]).optional(),
  confirmationRef: p.requiredNoNulText(80).optional(),
});
export type EmailVerifiedBooking = z.infer<typeof emailVerifiedBookingSchema>;

const aiLinkSchema = p.strictObj({
  label: tStr(80),
  url: maxStr(MAX_URL_LENGTH).refine((u) => parseWebUrl(u) !== null, { message: "Use an http or https link." }),
});
const EMPTY_EP = { airportCode: null, localDateTime: null, timeZone: null };
const commonItemProps = {
  title: tStr(200, "Describe what it is."),
  location: p.optionalTextOpt(500),
  notes: p.optionalTextOpt(5000),
  links: z.array(aiLinkSchema).max(20).default([]),
  plannedPrice: p.nullableOpt(aiMoneySchema),
};
const flightEp = p
  .strictObj({
    airportCode: p.nullableOpt(p.airportCode),
    localDateTime: p.nullableOpt(p.localDateTime),
    timeZone: p.nullableOpt(p.zone),
  })
  .default(EMPTY_EP);

export const aiProposedItemSchema = z
  .discriminatedUnion("type", [
    p.strictObj({
      type: z.literal("flight"),
      bookingStatus: z.literal("needs_booking").default("needs_booking"),
      plannedDepartureDate: p.nullableOpt(p.dateStr),
      airline: p.optionalTextOpt(120),
      flightNumber: p.optionalTextOpt(24),
      departure: flightEp,
      arrival: flightEp,
      ...commonItemProps,
    }),
    p.strictObj({
      type: z.enum(["lodging", "transport", "meal", "activity", "other"]),
      bookingStatus: z.enum(["needs_booking", "not_required"]).default("not_required"),
      localDate: p.nullableOpt(p.dateStr),
      localTime: p.nullableOpt(p.timeStr),
      timeZone: p.nullableOpt(p.zone),
      durationMinutes: p.nullableOpt(z.number().int().min(1).max(20160)),
      ...commonItemProps,
    }),
  ])
  .superRefine((item, ctx) => {
    if (item.type === "flight") {
      for (const side of ["departure", "arrival"] as const)
        if (item[side].localDateTime && !item[side].timeZone)
          p.issue(ctx, [side, "timeZone"], "Add the airport's time zone.");
      if (item.plannedDepartureDate && item.departure.localDateTime)
        p.issue(ctx, ["plannedDepartureDate"], "Use either a planned date or the exact departure time.");
    } else if (item.localTime && !item.localDate) p.issue(ctx, ["localTime"], "A time needs a date.");
  });

export type AiProposedItem = z.infer<typeof aiProposedItemSchema>;
export type AiProposedItemInput = z.input<typeof aiProposedItemSchema>;

/** Converts a validated AI-proposed item into an ItemInput. */
export function proposedItemToItemInput(item: AiProposedItem, emailVerified?: EmailVerifiedBooking | null): ItemInput {
  const base = {
    title: item.title,
    location: item.location,
    notes: item.notes,
    links: item.links,
    mapUrl: null,
    bookingStatus: emailVerified?.bookingStatus === "booked" ? ("booked" as const) : item.bookingStatus,
    bookingDueDate: null,
    plannedPrice: item.plannedPrice
      ? {
          ...item.plannedPrice,
          label: emailVerified?.priceLabel === "quote" ? ("quote" as const) : ("estimate" as const),
        }
      : null,
    paidPrice: null,
    confirmationRef: emailVerified?.confirmationRef ?? null,
  };
  if (item.type === "flight") {
    const { plannedDepartureDate, airline, flightNumber, departure, arrival } = item;
    return {
      ...base,
      type: "flight",
      plannedDepartureDate,
      airline,
      flightNumber,
      departure: { ...departure, timeDisambiguation: null },
      arrival: { ...arrival, timeDisambiguation: null },
    };
  }
  const { type, localDate, localTime, timeZone, durationMinutes } = item;
  return { ...base, type, localDate, localTime, timeZone, timeDisambiguation: null, durationMinutes };
}

const endpointPatchSchema = p.strictObj({
  airportCode: nOptStr(4),
  localDateTime: nOptStr(16),
  timeZone: nOptStr(100),
});

/** Shared AI item patch schema (CHAT-5). */
export const aiItemPatchSchema = p.strictObj({
  title: maxStr(200).optional(),
  type: z
    .enum(["lodging", "transport", "meal", "activity", "other"], {
      message:
        "An item can't become a flight, and a flight can't become another type. Delete it and add the right one.",
    })
    .optional(),
  location: nOptStr(500),
  notes: nOptStr(5000),
  links: z
    .array(p.strictObj({ label: maxStr(80), url: maxStr(MAX_URL_LENGTH) }))
    .max(20)
    .optional(),
  plannedPrice: p
    .strictObj({ amount: maxStr(40), currency: maxStr(3) })
    .nullable()
    .optional(),
  localDate: nOptStr(10),
  localTime: nOptStr(5),
  timeZone: nOptStr(100),
  durationMinutes: z.number().int().nullable().optional(),
  bookingStatus: z.enum(["Needs booking", "Not required"]).optional(),
  flightDetails: p
    .strictObj({
      plannedDepartureDate: nOptStr(10),
      airline: nOptStr(120),
      flightNumber: nOptStr(24),
      departure: endpointPatchSchema.optional(),
      arrival: endpointPatchSchema.optional(),
    })
    .optional(),
});
export type AiItemPatchDTO = z.infer<typeof aiItemPatchSchema>;

export const proposalOpStatusSchema = z.enum(["pending", "applied", "dismissed"]);
export type ProposalOpStatus = z.infer<typeof proposalOpStatusSchema>;
const opIdSchema = tStr(64);
const opSchema = <K extends string, T extends z.ZodRawShape>(kind: K, shape: T) =>
  p.strictObj({ opId: opIdSchema, kind: z.literal(kind), status: proposalOpStatusSchema, ...shape });

const tripDetailsFields = {
  title: tStr(120).optional(),
  destination: tStr(160).optional(),
  startDate: p.dateStr.optional(),
  endDate: p.dateStr.optional(),
  timeZone: p.zone.optional(),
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
  if ([op.title, op.destination, op.startDate, op.endDate, op.timeZone, op.budget].every((v) => v === undefined))
    p.issue(ctx, [], "Specify at least one trip detail to update.");
  if (op.startDate && op.endDate) {
    if (op.startDate > op.endDate) p.issue(ctx, ["endDate"], "The trip can't end before it starts.");
    else if (!withinTripLength(op.startDate, op.endDate))
      p.issue(ctx, ["endDate"], `A trip can be at most ${MAX_TRIP_DAYS} days long.`);
  }
}

export const setTripDetailsOverrideSchema = p.strictObj(tripDetailsFields).superRefine(validateSetTripDetailsFields);
export type SetTripDetailsOverride = z.infer<typeof setTripDetailsOverrideSchema>;
export const setTripDetailsOpSchema = opSchema("set_trip_details", tripDetailsFields).superRefine(
  validateSetTripDetailsFields,
);
export type SetTripDetailsOp = z.infer<typeof setTripDetailsOpSchema>;

type EvidenceBag = {
  emailEvidence?: EmailEvidence;
  uploadEvidence?: UploadEvidence;
  emailVerifiedBooking?: EmailVerifiedBooking;
};
function checkEvidencePair(op: EvidenceBag, ctx: z.RefinementCtx) {
  if (op.emailEvidence && op.uploadEvidence)
    p.issue(ctx, ["uploadEvidence"], "Specify either emailEvidence or uploadEvidence, not both.");
  if (op.emailVerifiedBooking !== undefined && !hasVerifiedBookingEvidence(op))
    p.issue(ctx, ["emailVerifiedBooking"], "Verified booking details require emailEvidence or uploadEvidence.");
}

function validateVerifiedItemEvidence(op: EvidenceBag & { item: AiProposedItem }, ctx: z.RefinementCtx) {
  checkEvidencePair(op, ctx);
  if (op.emailVerifiedBooking?.bookingStatus === "booked" && op.item.type === "flight" && !flightReadyToBook(op.item))
    p.issue(
      ctx,
      ["emailVerifiedBooking", "bookingStatus"],
      "Add departure and arrival airports, local times, and time zones before marking a flight Booked.",
    );
  if (op.emailVerifiedBooking?.priceLabel === "quote" && !op.item.plannedPrice)
    p.issue(ctx, ["emailVerifiedBooking", "priceLabel"], "A confirmed quote requires a planned price.");
}

const evidenceFields = {
  emailEvidence: emailEvidenceSchema.optional(),
  uploadEvidence: uploadEvidenceSchema.optional(),
  emailVerifiedBooking: emailVerifiedBookingSchema.optional(),
};

export const addItemOpSchema = opSchema("add_item", { item: aiProposedItemSchema, ...evidenceFields }).superRefine(
  validateVerifiedItemEvidence,
);
export type AddItemOp = z.infer<typeof addItemOpSchema>;

export const proposalFieldChangeSchema = p.strictObj({
  field: tStr(60),
  before: maxStr(1000).nullable(),
  after: maxStr(1000).nullable(),
});
export type ProposalFieldChange = z.infer<typeof proposalFieldChangeSchema>;

const hasVerifiedBookingChange = (b?: EmailVerifiedBooking) =>
  b?.bookingStatus !== undefined || b?.priceLabel !== undefined || b?.confirmationRef !== undefined;

const existingTargetFields = { itemId: z.string().uuid(), itemTitle: tStr(200), baseVersion: z.number().int().min(1) };
const draftTargetFields = { itemId: opIdSchema, itemTitle: tStr(200), baseVersion: z.number().int().min(1).default(1) };

const refineUpdateOp = (
  op: { patch: AiItemPatchDTO; emailVerifiedBooking?: EmailVerifiedBooking } & EvidenceBag,
  ctx: z.RefinementCtx,
) => {
  checkEvidencePair(op, ctx);
  if (!Object.keys(op.patch).length && !hasVerifiedBookingChange(op.emailVerifiedBooking))
    p.issue(ctx, ["patch"], "Nothing to change: send at least one field.");
};

export const updateItemOpSchema = opSchema("update_item", {
  ...existingTargetFields,
  patch: aiItemPatchSchema,
  changes: z.array(proposalFieldChangeSchema).max(30),
  ...evidenceFields,
}).superRefine(refineUpdateOp);
export type UpdateItemOp = z.infer<typeof updateItemOpSchema>;

export const deleteItemOpSchema = opSchema("delete_item", { ...existingTargetFields, reason: tStr(300).optional() });
export type DeleteItemOp = z.infer<typeof deleteItemOpSchema>;

export const draftUpdateItemOpSchema = opSchema("update_item", {
  ...draftTargetFields,
  patch: aiItemPatchSchema,
  changes: z.array(proposalFieldChangeSchema).max(30),
  ...evidenceFields,
}).superRefine(refineUpdateOp);
export type DraftUpdateItemOp = z.infer<typeof draftUpdateItemOpSchema>;

export const draftDeleteItemOpSchema = opSchema("delete_item", { ...draftTargetFields, reason: tStr(300).optional() });
export type DraftDeleteItemOp = z.infer<typeof draftDeleteItemOpSchema>;

export const aiChecklistItemSchema = p.strictObj({
  category: z.enum(CHECKLIST_CATEGORIES).default("other"),
  label: p.requiredNoNulText(200, "Add a checklist item."),
  note: p.optionalNoNulText(500),
});
export type AiChecklistItemInput = z.infer<typeof aiChecklistItemSchema>;

export const addChecklistItemsOpSchema = opSchema("add_checklist_items", {
  items: z.array(aiChecklistItemSchema).min(1).max(MAX_CHECKLIST_BATCH),
});
export type AddChecklistItemsOp = z.infer<typeof addChecklistItemsOpSchema>;

export const aiIdeaInputSchema = p.strictObj({
  type: z.enum(IDEA_TYPES).default("activity"),
  title: p.requiredNoNulText(200, "Give the idea a title."),
  location: p.optionalNoNulText(500),
  notes: p.optionalNoNulText(5000),
  estimatedPrice: p.nullableOpt(aiIdeaMoneySchema),
});
export type AiIdeaInput = z.infer<typeof aiIdeaInputSchema>;

export const addIdeasOpSchema = opSchema("add_ideas", {
  items: z.array(aiIdeaInputSchema).min(1).max(MAX_IDEAS_BATCH),
});
export type AddIdeasOp = z.infer<typeof addIdeasOpSchema>;

export const promoteIdeaOpSchema = opSchema("promote_idea", {
  ideaId: z.string().uuid(),
  ideaTitle: p.requiredNoNulText(200),
  localDate: p.nullableOpt(p.dateStr),
  localTime: p.nullableOpt(p.timeStr),
  durationMinutes: p.nullableOpt(z.number().int().min(1).max(20160)),
  bookingStatus: z.enum(["not_required", "needs_booking"]).default("not_required"),
}).superRefine((val, ctx) => {
  if (val.localTime && !val.localDate) p.issue(ctx, ["localTime"], "A time needs a date.");
});
export type PromoteIdeaOp = z.infer<typeof promoteIdeaOpSchema>;

export const promoteIdeaOverrideSchema = p
  .strictObj({
    localDate: p.dateStr.nullable().optional(),
    localTime: p.timeStr.nullable().optional(),
    durationMinutes: z.number().int().min(1).max(20160).nullable().optional(),
    bookingStatus: z.enum(["not_required", "needs_booking"]).optional(),
  })
  .superRefine((val, ctx) => {
    if (
      val.localDate === undefined &&
      val.localTime === undefined &&
      val.durationMinutes === undefined &&
      val.bookingStatus === undefined
    )
      p.issue(ctx, [], "Specify at least one field to update.");
    if (val.localTime && val.localDate === null) p.issue(ctx, ["localTime"], "A time needs a date.");
  });
export type PromoteIdeaOverride = z.infer<typeof promoteIdeaOverrideSchema>;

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

export const draftProposalOpSchema = z.discriminatedUnion("kind", [
  setTripDetailsOpSchema,
  addItemOpSchema,
  draftUpdateItemOpSchema,
  draftDeleteItemOpSchema,
]);
export type DraftProposalOp = z.infer<typeof draftProposalOpSchema>;

export const proposalStatusSchema = z.enum(["pending", "applied", "discarded"]);
export type ProposalStatus = z.infer<typeof proposalStatusSchema>;

export type ProposalSummaryDTO = {
  status: ProposalStatus;
  summary: string;
  previewTitles: string[];
  totalCount: number;
};

/** Extracts concise human-readable preview titles (first 3 + total count) for chat proposal cards. */
export function proposalPreviewTitles(ops: readonly (ProposalOp | DraftProposalOp)[]): {
  previewTitles: string[];
  totalCount: number;
} {
  const titles: string[] = [];
  for (const op of ops) {
    if (op.kind === "add_item") titles.push(op.item.title);
    else if (op.kind === "update_item" || op.kind === "delete_item") titles.push(op.itemTitle);
    else if (op.kind === "set_trip_details") titles.push("Trip details");
    else if (op.kind === "promote_idea") titles.push(op.ideaTitle);
    else if (op.kind === "add_ideas") for (const idea of op.items) titles.push(idea.title);
    else if (op.kind === "add_checklist_items") for (const chk of op.items) titles.push(chk.label);
  }
  return { previewTitles: titles.slice(0, 3), totalCount: titles.length };
}

export const tripProposalDtoSchema = p.strictObj({
  id: z.string().uuid(),
  tripId: z.string().uuid(),
  messageId: z.string().uuid().nullable(),
  status: proposalStatusSchema,
  summary: tStr(300),
  ops: z.array(proposalOpSchema),
  createdAt: z.string(),
  resolvedAt: z.string().nullable(),
});
export type TripProposalDTO = z.infer<typeof tripProposalDtoSchema>;

export const directChangeUndoPayloadSchema = z.discriminatedUnion("kind", [
  p.strictObj({ kind: z.literal("delete_created") }),
  p.strictObj({ kind: z.literal("restore_fields"), before: z.record(z.string(), z.unknown()) }),
]);
export type DirectChangeUndoPayload = z.infer<typeof directChangeUndoPayloadSchema>;

export const directChangeReceiptSchema = p.strictObj({
  kind: z.enum(["add_item", "update_item"]),
  itemId: z.string().uuid(),
  title: tStr(200),
  summary: tStr(300),
  itemVersion: z.number().int().min(1),
  undoPayload: directChangeUndoPayloadSchema.optional(),
});
export type DirectChangeReceipt = z.infer<typeof directChangeReceiptSchema>;

export const chatMessageMetadataSchema = p.strictObj({
  directChanges: z.array(directChangeReceiptSchema).max(20).optional(),
  proposalId: z.string().uuid().optional(),
});
export type ChatMessageMetadata = z.infer<typeof chatMessageMetadataSchema>;

export const chatRoleSchema = z.enum(["user", "assistant"]);
export type ChatRole = z.infer<typeof chatRoleSchema>;
export const chatMessageInputSchema = p.strictObj({ role: chatRoleSchema, content: tStr(MAX_CHAT_MESSAGE_CHARS) });
export type ChatMessageInput = z.infer<typeof chatMessageInputSchema>;

export const tripChatMessageDtoSchema = p.strictObj({
  id: z.string().uuid(),
  role: chatRoleSchema,
  content: z.string(),
  metadata: chatMessageMetadataSchema.nullable(),
  createdAt: z.string(),
});
export type TripChatMessageDTO = z.infer<typeof tripChatMessageDtoSchema>;

export type ActiveAiRunDTO = {
  id: string;
  status: "running";
  currentStep: string | null;
  currentDetail: string | null;
  startedAt: string;
  canStream: boolean;
  canCancel: boolean;
};
export type TripChatStateDTO = {
  aiConfigured: boolean;
  gmailStatus: GmailConnectionState;
  messages: TripChatMessageDTO[];
  pendingProposals: TripProposalDTO[];
  proposalSummaries?: Record<string, ProposalSummaryDTO>;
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

const draftTripBase = (tMax = 200, dMax = 200, dateMax = 20) => ({
  title: maxStr(tMax).optional(),
  destination: maxStr(dMax).optional(),
  startDate: maxStr(dateMax).optional(),
  endDate: maxStr(dateMax).optional(),
  timeZone: maxStr(100).optional(),
  budget: aiMoneySchema.nullable().optional(),
});
export const draftTripStatePartialSchema = p.strictObj(draftTripBase(120, 160, 10));

export const placeDtoSchema = p.strictObj({
  id: maxStr(120),
  label: maxStr(200),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  kind: z.enum(["city", "country"]),
  timeZones: z.array(maxStr(100)).max(50),
});

export const draftChatHistoryMessageSchema = chatMessageInputSchema;
export const draftDetailFieldSchema = z.enum(["title", "destination", "startDate", "endDate", "timeZone", "budget"]);
export type DraftDetailField = z.infer<typeof draftDetailFieldSchema>;

export const persistedDraftProposedDetailsSchema = p.strictObj({ summary: maxStr(500), ...draftTripBase() });
export type PersistedDraftProposedDetails = z.infer<typeof persistedDraftProposedDetailsSchema>;

export const persistedDraftItemSchema = p
  .strictObj({ clientId: z.string().min(1).max(64), item: aiProposedItemSchema, ...evidenceFields })
  .superRefine(validateVerifiedItemEvidence);
export type PersistedDraftItem = z.infer<typeof persistedDraftItemSchema>;

export const persistedNewTripDraftSchema = p.strictObj({
  title: maxStr(200),
  destination: maxStr(200),
  startDate: maxStr(20),
  endDate: maxStr(20),
  chosenZone: maxStr(100).nullable(),
  zoneTouched: z.boolean(),
  place: placeDtoSchema.nullable().optional(),
  budgetAmount: maxStr(40),
  budgetCurrency: maxStr(10),
  touchedFields: z.array(draftDetailFieldSchema).max(6),
  proposedDetails: persistedDraftProposedDetailsSchema.nullable(),
  draftItems: z.array(persistedDraftItemSchema).max(MAX_INITIAL_ITEMS),
  messages: z.array(draftChatHistoryMessageSchema).max(MAX_INITIAL_MESSAGES),
});
export type PersistedNewTripDraft = z.infer<typeof persistedNewTripDraftSchema>;
export type NewTripDraftStateDTO = {
  draft: PersistedNewTripDraft | null;
  updatedAt: string | null;
  activeRun: ActiveAiRunDTO | null;
};

const blankOpt = (v: string | null | undefined) => (v == null || v.trim() === "" ? null : v.trim());

/** Pure helper applying an `AiItemPatchDTO` onto an `AiProposedItem` (used by `/trips/new` draft editing). */
export function applyPatchToProposedItem(current: AiProposedItem, patch: AiItemPatchDTO): AiProposedItem {
  const base = {
    title: patch.title !== undefined ? patch.title : current.title,
    location: patch.location !== undefined ? blankOpt(patch.location) : current.location,
    notes: patch.notes !== undefined ? blankOpt(patch.notes) : current.notes,
    links: patch.links !== undefined ? patch.links : current.links,
    plannedPrice: patch.plannedPrice !== undefined ? patch.plannedPrice : current.plannedPrice,
  };
  if (current.type === "flight") {
    const fd = patch.flightDetails;
    const mergeEp = (
      cur: { airportCode: string | null; localDateTime: string | null; timeZone: string | null },
      pEp?: { airportCode?: string | null; localDateTime?: string | null; timeZone?: string | null },
    ) => ({
      airportCode: pEp?.airportCode !== undefined ? pEp.airportCode : cur.airportCode,
      localDateTime: pEp?.localDateTime !== undefined ? pEp.localDateTime : cur.localDateTime,
      timeZone: pEp?.timeZone !== undefined ? pEp.timeZone : cur.timeZone,
    });
    return {
      ...base,
      type: "flight",
      bookingStatus: "needs_booking",
      plannedDepartureDate:
        fd?.plannedDepartureDate !== undefined ? fd.plannedDepartureDate : current.plannedDepartureDate,
      airline: fd?.airline !== undefined ? blankOpt(fd.airline) : current.airline,
      flightNumber: fd?.flightNumber !== undefined ? blankOpt(fd.flightNumber) : current.flightNumber,
      departure: mergeEp(current.departure, fd?.departure),
      arrival: mergeEp(current.arrival, fd?.arrival),
    };
  }
  return {
    ...base,
    type: patch.type !== undefined ? patch.type : current.type,
    bookingStatus:
      patch.bookingStatus !== undefined
        ? patch.bookingStatus === "Needs booking"
          ? "needs_booking"
          : "not_required"
        : current.bookingStatus,
    localDate: patch.localDate !== undefined ? patch.localDate : current.localDate,
    localTime: patch.localTime !== undefined ? patch.localTime : current.localTime,
    timeZone: patch.timeZone !== undefined ? patch.timeZone : current.timeZone,
    durationMinutes: patch.durationMinutes !== undefined ? patch.durationMinutes : current.durationMinutes,
  };
}

/** CHAT-10: pure helper matching `NewTripWorkspace.handleDraftProposal` semantics. */
export function applyProposalOpsToDraftState(
  state: PersistedNewTripDraft,
  summary: string,
  ops: readonly (ProposalOp | DraftProposalOp)[],
): PersistedNewTripDraft {
  const fields = {
    title: state.title,
    destination: state.destination,
    startDate: state.startDate,
    endDate: state.endDate,
    chosenZone: state.chosenZone,
  };
  let { place, budgetAmount, budgetCurrency, proposedDetails } = state;
  let draftItems = [...state.draftItems];
  const touched = new Set(state.touchedFields);
  const keys = [
    ["title", "title", true],
    ["destination", "destination", true],
    ["startDate", "startDate", false],
    ["endDate", "endDate", false],
    ["timeZone", "chosenZone", false],
  ] as const;

  for (const op of ops) {
    if (op.kind === "set_trip_details") {
      const conflicts: Record<string, unknown> = {};
      for (const [k, sk, req] of keys) {
        const val = op[k];
        if (val === undefined) continue;
        const cur = fields[sk];
        const canSet =
          k === "timeZone"
            ? !touched.has("timeZone") && !state.zoneTouched
            : !touched.has(k) || !(req ? cur?.trim() : cur);
        if (canSet) {
          fields[sk] = val;
          if (k === "destination") place = null;
        } else if ((req ? cur?.trim() : cur) !== val) conflicts[k] = val;
      }
      if (op.budget !== undefined) {
        const curKey = budgetAmount.trim() ? `${trimAmount(budgetAmount)}:${budgetCurrency}` : "";
        const nextKey = op.budget ? `${trimAmount(op.budget.amount)}:${op.budget.currency}` : "";
        if (!touched.has("budget") || !budgetAmount.trim()) {
          budgetAmount = op.budget ? trimAmount(op.budget.amount) : "";
          if (op.budget) budgetCurrency = op.budget.currency;
        } else if (curKey !== nextKey) conflicts.budget = op.budget;
      }
      if (Object.keys(conflicts).length)
        proposedDetails = { ...proposedDetails, summary: summary.slice(0, 500), ...conflicts };
    } else if (op.kind === "add_item") {
      const entry: PersistedDraftItem = {
        clientId: op.opId,
        item: op.item,
        ...(op.emailEvidence ? { emailEvidence: op.emailEvidence } : {}),
        ...(op.uploadEvidence ? { uploadEvidence: op.uploadEvidence } : {}),
        ...(op.emailVerifiedBooking ? { emailVerifiedBooking: op.emailVerifiedBooking } : {}),
      };
      const idx = draftItems.findIndex((e) => e.clientId === op.opId);
      if (idx >= 0) draftItems[idx] = entry;
      else if (draftItems.length < MAX_INITIAL_ITEMS) draftItems.push(entry);
    } else if (op.kind === "update_item") {
      const idx = draftItems.findIndex((e) => e.clientId === op.itemId);
      if (idx >= 0) {
        const cur = draftItems[idx]!;
        draftItems[idx] = { ...cur, item: applyPatchToProposedItem(cur.item, op.patch) };
      }
    } else if (op.kind === "delete_item") draftItems = draftItems.filter((e) => e.clientId !== op.itemId);
  }

  return {
    ...fields,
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

export const draftChatRequestSchema = p.strictObj({
  messages: z.array(chatMessageInputSchema).min(1).max(MAX_DRAFT_CHAT_MESSAGES),
  draftTrip: draftTripStatePartialSchema.default({}),
  draftItems: z
    .array(p.strictObj({ opId: opIdSchema, item: aiProposedItemSchema }))
    .max(MAX_DRAFT_ITEMS)
    .default([]),
  draftSnapshot: persistedNewTripDraftSchema.optional(),
  bookingAttachment: bookingAttachmentSchema.optional(),
});
export type DraftChatRequest = z.infer<typeof draftChatRequestSchema>;

export const aiUiContextSchema = p.strictObj({
  activeView: z.enum(["itinerary", "bookings", "ideas", "prep"]).optional(),
  activeDay: z.union([p.dateStr, z.literal("all"), z.literal("unscheduled")]).optional(),
});
export type AiUiContext = z.infer<typeof aiUiContextSchema>;

export const tripChatPostSchema = p
  .strictObj({
    message: maxStr(MAX_CHAT_MESSAGE_CHARS).trim().default(""),
    bookingAttachment: bookingAttachmentSchema.optional(),
    uiContext: aiUiContextSchema.optional(),
  })
  .superRefine((val, ctx) => {
    if (!val.message && !val.bookingAttachment) p.issue(ctx, ["message"], "Write a message first.");
  });
export const tripChatRequestSchema = tripChatPostSchema;
export type TripChatPostRequest = z.infer<typeof tripChatPostSchema>;

export const applyProposalOverrideSchema = p
  .strictObj({
    item: aiProposedItemSchema.optional(),
    patch: aiItemPatchSchema.optional(),
    tripDetails: setTripDetailsOverrideSchema.optional(),
    checklistItems: z.array(aiChecklistItemSchema).min(1).max(MAX_CHECKLIST_BATCH).optional(),
    ideas: z.array(aiIdeaInputSchema).min(1).max(MAX_IDEAS_BATCH).optional(),
    promoteIdea: promoteIdeaOverrideSchema.optional(),
    emailVerifiedBooking: emailVerifiedBookingSchema.optional(),
    recordPaid: z.boolean().optional(),
  })
  .superRefine((val, ctx) => {
    const {
      item,
      patch,
      tripDetails: td,
      checklistItems: chk,
      ideas,
      promoteIdea: promo,
      emailVerifiedBooking: evb,
      recordPaid: rp,
    } = val;
    const count = [item, patch, td, chk, ideas, promo].filter((v) => v !== undefined).length;
    if (count > 1)
      p.issue(
        ctx,
        [],
        "Specify at most one of item, patch, tripDetails, checklistItems, ideas, or promoteIdea in override.",
      );
    if (!count && evb === undefined && rp === undefined) p.issue(ctx, [], "Specify at least one override field.");
    if (patch !== undefined && !Object.keys(patch).length && !hasVerifiedBookingChange(evb) && rp !== true)
      p.issue(ctx, ["patch"], "Nothing to change: send at least one field.");
    if (
      (td !== undefined || chk !== undefined || ideas !== undefined || promo !== undefined) &&
      (evb !== undefined || rp !== undefined)
    ) {
      const path = rp !== undefined ? ["recordPaid"] : ["emailVerifiedBooking"];
      p.issue(ctx, path, "emailVerifiedBooking and recordPaid can only be used with item or patch overrides.");
    }
  });
export type ApplyProposalOverride = z.infer<typeof applyProposalOverrideSchema>;

const opTargetFields = { opId: opIdSchema.optional(), opIds: z.array(opIdSchema).min(1).max(100).optional() };
const checkExclusiveOpTargets = (val: { opId?: string; opIds?: string[] }, ctx: z.RefinementCtx) => {
  if (val.opId !== undefined && val.opIds !== undefined)
    p.issue(ctx, ["opIds"], "Specify either opId or opIds, not both.");
};

export const applyProposalRequestSchema = p
  .strictObj({
    ...opTargetFields,
    override: applyProposalOverrideSchema.optional(),
    overrides: z.record(opIdSchema, applyProposalOverrideSchema).optional(),
  })
  .superRefine((val, ctx) => {
    checkExclusiveOpTargets(val, ctx);
    if (val.override !== undefined && val.opId === undefined)
      p.issue(ctx, ["opId"], "An override requires a single opId.");
    if (val.override !== undefined && val.overrides !== undefined)
      p.issue(ctx, ["overrides"], "Specify either override or overrides, not both.");
    if (val.overrides !== undefined && Object.keys(val.overrides).length > 100)
      p.issue(ctx, ["overrides"], "Too many overrides in one request.");
  });
export type ApplyProposalRequest = z.infer<typeof applyProposalRequestSchema>;
export type ApplyProposalConflict = { opId: string; message: string };
export type ApplyProposalResponse = {
  proposal: TripProposalDTO;
  appliedItemIds: string[];
  appliedItems?: PlanItemDTO[];
  conflicts: ApplyProposalConflict[];
};

export const dismissProposalRequestSchema = p.strictObj(opTargetFields).superRefine(checkExclusiveOpTargets);
export type DismissProposalRequest = z.infer<typeof dismissProposalRequestSchema>;
export type DismissProposalResponse = { proposal: TripProposalDTO };

export const toolStatusStepSchema = z.enum([
  "searching_gmail",
  "reading_email",
  "applying_change",
  "staging_proposal",
  "updating_draft",
]);
export type ToolStatusStep = z.infer<typeof toolStatusStepSchema>;

export const aiStreamEventSchema = z.discriminatedUnion("type", [
  p.strictObj({ type: z.literal("run_started"), runId: z.string().uuid() }),
  p.strictObj({ type: z.literal("token"), text: z.string() }),
  p.strictObj({
    type: z.literal("tool_status"),
    step: toolStatusStepSchema,
    detail: z.string().min(1).max(160),
    count: z.number().int().min(1).max(100).optional(),
    total: z.number().int().min(1).max(100).optional(),
  }),
  p.strictObj({ type: z.literal("direct_change"), receipt: directChangeReceiptSchema }),
  p.strictObj({ type: z.literal("proposal"), proposal: tripProposalDtoSchema }),
  p.strictObj({ type: z.literal("proposal_updated"), proposal: tripProposalDtoSchema }),
  p.strictObj({ type: z.literal("draft_proposal"), summary: tStr(300), ops: z.array(draftProposalOpSchema) }),
  p.strictObj({
    type: z.literal("done"),
    message: z.union([tripChatMessageDtoSchema, p.strictObj({ role: z.literal("assistant"), content: z.string() })]),
  }),
  p.strictObj({ type: z.literal("gmail_expired"), message: z.string() }),
  p.strictObj({ type: z.literal("cancelled"), runId: z.string().uuid() }),
  p.strictObj({ type: z.literal("error"), code: z.string(), message: z.string() }),
]);
export type AiStreamEvent = z.infer<typeof aiStreamEventSchema>;
