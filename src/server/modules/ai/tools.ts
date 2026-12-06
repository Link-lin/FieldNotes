import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { PlanItemRow, TripIdeaRow, TripRow } from "@/server/core/db/schema";
import { MESSAGE_ID_RE } from "@/server/modules/gmail/gmail.service";
import { buildPromoteIdeaCandidate, MAX_TRIP_IDEAS } from "@/server/modules/ideas/ideas.service";
import { applyAiPatch, itemInputOf } from "@/server/modules/items/items.ai";
import { validateItemValues } from "@/server/modules/items/items.rules";
import { ITEM_CAP } from "@/server/modules/items/items.service";
import * as ai from "@/shared/ai-chat";
import { flightReadyToBook } from "@/shared/booking";
import { CHECKLIST_CATEGORIES, IDEA_TYPES, type FieldError, type PlanItemDTO, type TripIdeaDTO } from "@/shared/dto";
import { sameValue } from "@/shared/fields";
import { trimAmount } from "@/shared/money";
import { toFieldErrors, type ItemInput } from "@/shared/schemas";
import { isTimeZone, MAX_TRIP_DAYS, withinTripLength } from "@/shared/time";
import type { ProviderToolDefinition } from "./provider";

export const MAX_PROPOSAL_OPS = 50;
export type ValidationOutcome<T> = { ok: true; data: T } | { ok: false; errors: FieldError[] };

const ok = <T>(data: T): ValidationOutcome<T> => ({ ok: true, data });
const err = (path: string, code: string, message: string): FieldError => ({ path, code, message });
const fail = (path: string, code: string, message: string): ValidationOutcome<never> => ({
  ok: false,
  errors: [err(path, code, message)],
});
const prefixErrs = (prefix: string, errors: FieldError[]) =>
  errors.map((e) => ({ ...e, path: e.path ? `${prefix}.${e.path}` : prefix }));
const zodCheck = <T>(schema: z.ZodType<T>, raw: unknown, prefix = ""): ValidationOutcome<T> => {
  const r = schema.safeParse(raw);
  return r.success ? ok(r.data) : { ok: false, errors: prefixErrs(prefix, toFieldErrors(r.error)) };
};
const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const pickDef = (src: Record<string, unknown>, keys: readonly string[]) =>
  Object.fromEntries(keys.filter((k) => src[k] !== undefined).map((k) => [k, src[k]]));

// Compact JSON-schema constructors keep Prettier formatting clean without multi-hundred-line expansion.
const obj = (properties: Record<string, unknown>, required?: string[]) => ({
  type: "object",
  additionalProperties: false,
  ...(required ? { required } : {}),
  properties,
});
const s = (max?: number, min?: number) => ({
  type: "string",
  ...(min ? { minLength: min } : {}),
  ...(max ? { maxLength: max } : {}),
});
const ns = (max?: number) => ({ type: ["string", "null"], ...(max ? { maxLength: max } : {}) });
const en = (values: readonly unknown[], nil = false) => ({
  type: nil ? ["string", "null"] : "string",
  enum: nil ? [...values, null] : values,
});
const MONEY = { anyOf: [obj({ amount: s(), currency: s() }, ["amount", "currency"]), { type: "null" }] };
const INT_N = { type: ["integer", "null"], minimum: 1, maximum: 20160 };
const EP_SCHEMA = obj({ airportCode: ns(), localDateTime: ns(), timeZone: ns() });
const flightFields = (maxes: boolean) => ({
  plannedDepartureDate: ns(),
  airline: ns(maxes ? 120 : undefined),
  flightNumber: ns(maxes ? 24 : undefined),
  departure: EP_SCHEMA,
  arrival: EP_SCHEMA,
});
const commonFields = {
  location: ns(500),
  notes: ns(5000),
  links: { type: "array", maxItems: 20, items: obj({ label: s(80), url: s() }, ["label", "url"]) },
  plannedPrice: MONEY,
  localDate: ns(),
  localTime: ns(),
  timeZone: ns(),
  durationMinutes: INT_N,
};
const ITEM_SCHEMA = obj(
  {
    type: en(["flight", "lodging", "transport", "meal", "activity", "other"]),
    title: s(200),
    bookingStatus: en(["needs_booking", "not_required"]),
    ...commonFields,
    ...flightFields(true),
  },
  ["type", "title"],
);
const PATCH_SCHEMA = obj({
  title: s(200),
  type: en(["lodging", "transport", "meal", "activity", "other"], true),
  ...commonFields,
  bookingStatus: en(["Needs booking", "Not required"], true),
  flightDetails: obj(flightFields(false)),
});
const TRIP_DETAILS = { title: s(120), destination: s(160), startDate: s(), endDate: s(), timeZone: s(), budget: MONEY };
const VERIFIED = { verifiedBookingStatus: en(["booked"]), verifiedPriceLabel: en(["quote"]), confirmationRef: s(80) };
const GMAIL_OP = { emailMessageId: s(128), ...VERIFIED };
const UPLOAD_OP = { sourceMessageId: s(128), fromUploadedBooking: { type: "boolean" } };
const ITEM_OPT = obj({
  category: en([...CHECKLIST_CATEGORIES]),
  label: s(200),
  note: ns(500),
  type: en([...IDEA_TYPES]),
  title: s(200),
  location: ns(500),
  notes: ns(5000),
  estimatedPrice: MONEY,
});
type ToolOpts = { gmailConnected?: boolean; hasBookingAttachment?: boolean };
const def = (
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required?: string[],
): ProviderToolDefinition => ({ name, description, parameters: obj(properties, required) });
const GMAIL_TOOLS = [
  def(
    "search_gmail_bookings",
    "Search user's Gmail inbox (read-only) for booking emails.",
    {
      query: s(300, 1),
      maxResults: { type: "integer", minimum: 1, maximum: 15 },
    },
    ["query"],
  ),
  def("read_gmail_message", "Read one Gmail message by messageId (scrubbed text + PDFs).", { messageId: s(128, 1) }, [
    "messageId",
  ]),
];
function proposeTool(desc: string, kinds: string[], extra: Record<string, unknown>, allowSupersede = false) {
  const item = obj({ kind: en(kinds), ...TRIP_DETAILS, item: ITEM_SCHEMA, ...extra }, ["kind"]);
  return def(
    "propose_changes",
    desc,
    {
      summary: s(300, 1),
      ops: { type: "array", minItems: 1, maxItems: MAX_PROPOSAL_OPS, items: item },
      ...(allowSupersede ? { supersedeOpIds: { type: "array", maxItems: MAX_PROPOSAL_OPS, items: s(64, 1) } } : {}),
    },
    ["summary", "ops"],
  );
}
const BASE_TRIP_KINDS = "add_item update_item delete_item add_checklist_items add_ideas promote_idea".split(" ");
const APPLY_DESC =
  "Directly apply ONE small add_item or update_item (not delete, trip details, checklist/ideas, Booked, paidPrice, multiple items, or after email).";

/** Tool definitions for an existing trip (`apply_small_change`, `propose_changes`, plus Gmail tools when connected). */
export function tripChatTools(role: "owner" | "editor", options: ToolOpts = {}): ProviderToolDefinition[] {
  const [gmail, upload] = [options.gmailConnected === true, options.hasBookingAttachment === true];
  const smallTool = def(
    "apply_small_change",
    APPLY_DESC,
    {
      action: en(["add_item", "update_item"]),
      summary: s(300, 1),
      item: ITEM_SCHEMA,
      itemId: s(),
      patch: PATCH_SCHEMA,
    },
    ["action", "summary"],
  );
  const propExtra = {
    itemId: s(),
    patch: PATCH_SCHEMA,
    reason: s(300),
    items: { type: "array", minItems: 1, maxItems: 40, items: ITEM_OPT },
    ideaId: s(),
    localDate: ns(),
    localTime: ns(),
    durationMinutes: INT_N,
    bookingStatus: en(["not_required", "needs_booking"]),
    ...(gmail ? GMAIL_OP : upload ? VERIFIED : {}),
    ...(upload ? UPLOAD_OP : {}),
  };
  const kinds = role === "owner" ? ["set_trip_details", ...BASE_TRIP_KINDS] : BASE_TRIP_KINDS;
  return [
    smallTool,
    proposeTool(
      "Stage a validated proposal rendered on the trip page for user confirmation. Pass supersedeOpIds to replace existing pending proposal ops.",
      kinds,
      propExtra,
      true,
    ),
    ...(gmail ? GMAIL_TOOLS : []),
  ];
}

/** Tool definitions for `/trips/new` draft mode (`propose_changes`, plus Gmail tools when connected). */
export function draftChatTools(options: ToolOpts = {}): ProviderToolDefinition[] {
  const gmail = options.gmailConnected === true;
  const extra = {
    itemId: s(),
    patch: PATCH_SCHEMA,
    reason: s(300),
    ...(gmail ? { emailMessageId: GMAIL_OP.emailMessageId } : {}),
    ...(options.hasBookingAttachment ? UPLOAD_OP : {}),
  };
  const desc =
    "Propose trip details and/or add, update, or remove draft itinerary items for /trips/new (pass a draft item's opId as itemId for update_item or delete_item).";
  return [
    proposeTool(desc, ["set_trip_details", "add_item", "update_item", "delete_item"], extra),
    ...(gmail ? GMAIL_TOOLS : []),
  ];
}

export const validateGmailSearchArgs = (raw: unknown) =>
  zodCheck(
    z
      .object({
        query: z.string().trim().min(1, "Provide a Gmail search query.").max(300),
        maxResults: z.number().int().min(1).max(15).optional(),
      })
      .strict(),
    raw,
  );
export const validateGmailReadArgs = (raw: unknown) =>
  zodCheck(
    z
      .object({
        messageId: z
          .string()
          .trim()
          .regex(/^[A-Za-z0-9_-]{1,128}$/, "Provide a valid Gmail messageId."),
      })
      .strict(),
    raw,
  );

export function parseToolJson(raw: string): { ok: true; value: unknown } | { ok: false; errors: FieldError[] } {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isObj(parsed)) return { ok: true, value: parsed };
    return { ok: false, errors: [err("", "invalid_json", "Tool arguments must be a JSON object.")] };
  } catch {
    return { ok: false, errors: [err("", "invalid_json", "Tool arguments must be valid JSON.")] };
  }
}

const FLIGHT_ONLY_KEYS = ["plannedDepartureDate", "airline", "flightNumber", "departure", "arrival"] as const;
const NON_FLIGHT_ONLY_KEYS = ["localDate", "localTime", "timeZone", "durationMinutes"] as const;
const isEmptyVal = (v: unknown): boolean => v == null || v === "" || (isObj(v) && Object.values(v).every(isEmptyVal));
const dropEmptyKeys = (raw: unknown, keys: readonly string[]) =>
  isObj(raw) ? Object.fromEntries(Object.entries(raw).filter(([k, v]) => !(keys.includes(k) && isEmptyVal(v)))) : raw;

function normBookingStatus(raw: unknown, style: "snake" | "title"): unknown {
  if (!isObj(raw) || typeof raw.bookingStatus !== "string") return raw;
  const map: Record<string, string> =
    style === "snake"
      ? { "Needs booking": "needs_booking", "Not required": "not_required" }
      : { needs_booking: "Needs booking", not_required: "Not required" };
  return map[raw.bookingStatus] ? { ...raw, bookingStatus: map[raw.bookingStatus] } : raw;
}

export const buildGmailDeepLink = (ev: ai.EmailEvidence) =>
  MESSAGE_ID_RE.test(ev.messageId)
    ? {
        label: ev.pdfFilenames?.length ? "Confirmation email & PDF (Gmail)" : "Confirmation email (Gmail)",
        url: `https://mail.google.com/mail/#all/${ev.messageId}`,
      }
    : null;

function appendGmailLink(links: ReadonlyArray<{ label: string; url: string }>, evidence?: ai.EmailEvidence) {
  const link = evidence ? buildGmailDeepLink(evidence) : null;
  return !link || links.some((l) => l.url === link.url) || links.length >= 20 ? [...links] : [...links, link];
}

function scrubVerifiedPayload(
  rawObj: Record<string, unknown>,
  isPatch: boolean,
  state: { wantsBooked: boolean; wantsQuote: boolean; rawConfirmationRef: unknown },
) {
  const copy = { ...rawObj };
  if (copy.confirmationRef !== undefined) {
    state.rawConfirmationRef ??= copy.confirmationRef;
    delete copy.confirmationRef;
  }
  if (copy.bookingStatus === "booked" || copy.bookingStatus === "Booked") {
    state.wantsBooked = true;
    if (!isPatch) copy.bookingStatus = "needs_booking";
  }
  if (isPatch && state.wantsBooked) delete copy.bookingStatus;
  if (isObj(copy.plannedPrice)) {
    const pCopy = { ...copy.plannedPrice };
    if (pCopy.label === "quote") state.wantsQuote = true;
    if (pCopy.label === "quote" || pCopy.label === "estimate") delete pCopy.label;
    copy.plannedPrice = pCopy;
  }
  return copy;
}

type ResolvedVer = {
  emailEvidence?: ai.EmailEvidence;
  uploadEvidence?: ai.UploadEvidence;
  emailVerifiedBooking?: ai.EmailVerifiedBooking;
  item?: unknown;
  patch?: unknown;
};
const evidenceProps = (ev: ResolvedVer, allowVerified = true) => ({
  ...(ev.emailEvidence ? { emailEvidence: ev.emailEvidence } : {}),
  ...(ev.uploadEvidence ? { uploadEvidence: ev.uploadEvidence } : {}),
  ...(allowVerified && ev.emailVerifiedBooking ? { emailVerifiedBooking: ev.emailVerifiedBooking } : {}),
});

const ERR_MSG = {
  unverifiedGmail:
    "Only a Gmail messageId read via read_gmail_message in this turn may be cited as emailEvidence or used for Booked/confirmed quote/confirmationRef.",
  unverifiedReq:
    "Booked status, confirmed quotes, confirmation references, and booking evidence require reading the confirmation email via read_gmail_message or attaching a booking document in this turn.",
  badConfRef: "Confirmation reference must be plain text of at most 80 characters.",
  draftVerified: "In /trips/new draft mode, propose items as drafts without Booked, quote, or confirmationRef flags.",
  flightBooked: "Add departure and arrival airports, local times, and time zones before marking a flight Booked.",
  smallAction:
    "apply_small_change only supports a single 'add_item' or 'update_item'. Use propose_changes for deletions, trip details, or multi-item changes.",
  ownerOnly: "Only trip owners can change trip details. Remove set_trip_details and propose item changes only.",
  draftOnly: "In draft mode, only set_trip_details, add_item, update_item, and delete_item operations are allowed.",
  badKind:
    "Op kind must be set_trip_details, add_item, update_item, delete_item, add_checklist_items, add_ideas, or promote_idea.",
};

const EXPLICIT_VER_KEYS = (
  "verifiedBookingStatus verifiedPriceLabel confirmationRef emailVerifiedBooking " +
  "verifiedBooking emailEvidence uploadEvidence fromUploadedBooking"
).split(" ");

function resolveOpVerification(
  op: Record<string, unknown>,
  path: string,
  readEmails: ReadonlyMap<string, ai.EmailEvidence> | undefined,
  allowVerified: boolean,
  uploadEvidence?: ai.UploadEvidence,
): ValidationOutcome<ResolvedVer> {
  const evObj = isObj(op.emailEvidence) ? op.emailEvidence : null;
  const citedId = [op.emailMessageId, op.sourceMessageId, evObj?.messageId]
    .find((c): c is string => typeof c === "string" && c.trim().length > 0)
    ?.trim();
  const citesUpload = citedId === "uploaded-booking";
  const [rawItem, rawPatch] = [isObj(op.item) ? op.item : null, isObj(op.patch) ? op.patch : null];
  const rawVer = isObj(op.emailVerifiedBooking)
    ? op.emailVerifiedBooking
    : isObj(op.verifiedBooking)
      ? op.verifiedBooking
      : null;
  const hasExplicit =
    EXPLICIT_VER_KEYS.some((k) => op[k] !== undefined) ||
    rawItem?.confirmationRef !== undefined ||
    rawPatch?.confirmationRef !== undefined;

  let emailEvidence: ai.EmailEvidence | undefined;
  let resolvedUpload: ai.UploadEvidence | undefined;
  if (citedId && !citesUpload) {
    emailEvidence = readEmails?.get(citedId);
    if (!emailEvidence) return fail(`${path}.emailMessageId`, "unverified_email", ERR_MSG.unverifiedGmail);
  } else if (
    uploadEvidence &&
    (citesUpload || op.fromUploadedBooking === true || op.verifiedBooking === true || hasExplicit)
  ) {
    resolvedUpload = uploadEvidence;
  } else if (citesUpload || hasExplicit)
    return fail(`${path}.emailMessageId`, "unverified_email", ERR_MSG.unverifiedReq);
  else return ok({ item: op.item, patch: op.patch });

  const state = {
    wantsBooked:
      op.verifiedBookingStatus === "booked" ||
      op.verifiedBookingStatus === "Booked" ||
      rawVer?.bookingStatus === "booked",
    wantsQuote: op.verifiedPriceLabel === "quote" || rawVer?.priceLabel === "quote",
    rawConfirmationRef: op.confirmationRef !== undefined ? op.confirmationRef : rawVer?.confirmationRef,
  };
  const item = op.kind === "add_item" && rawItem ? scrubVerifiedPayload(rawItem, false, state) : op.item;
  const patch =
    op.kind === "update_item" ? (rawPatch ? scrubVerifiedPayload(rawPatch, true, state) : (op.patch ?? {})) : op.patch;

  let confirmationRef: string | undefined;
  if (state.rawConfirmationRef != null) {
    if (typeof state.rawConfirmationRef !== "string" || state.rawConfirmationRef.includes("\u0000"))
      return fail(`${path}.confirmationRef`, "invalid", ERR_MSG.badConfRef);
    const trimmed = state.rawConfirmationRef.trim();
    if (trimmed.length > 80)
      return fail(`${path}.confirmationRef`, "too_big", "Keep confirmation reference to 80 characters or fewer.");
    if (trimmed) confirmationRef = trimmed;
  }
  const hasFlag = state.wantsBooked || state.wantsQuote || confirmationRef !== undefined;
  if (!allowVerified && hasFlag) return fail(path, "invalid", ERR_MSG.draftVerified);

  const emailVerifiedBooking: ai.EmailVerifiedBooking | undefined = hasFlag
    ? {
        ...(state.wantsBooked ? { bookingStatus: "booked" } : {}),
        ...(state.wantsQuote ? { priceLabel: "quote" } : {}),
        ...(confirmationRef ? { confirmationRef } : {}),
      }
    : undefined;
  return ok({
    ...(emailEvidence ? { emailEvidence } : {}),
    ...(resolvedUpload ? { uploadEvidence: resolvedUpload } : {}),
    emailVerifiedBooking,
    item,
    patch,
  });
}

function validateSchedule(
  input: unknown,
  tripZone: string,
  row: PlanItemRow | null,
  prefix: string,
): ValidationOutcome<ItemInput> {
  const res = validateItemValues(input, tripZone, row);
  return res.ok ? ok(res.data) : { ok: false, errors: prefixErrs(prefix, res.errors) };
}

function validateProposedItem(rawItem: unknown, tz: string, prefix: string, verified?: ai.EmailVerifiedBooking) {
  const type = isObj(rawItem) && typeof rawItem.type === "string" ? rawItem.type : null;
  const cleaned = type ? dropEmptyKeys(rawItem, type === "flight" ? NON_FLIGHT_ONLY_KEYS : FLIGHT_ONLY_KEYS) : rawItem;
  const parsed = zodCheck(ai.aiProposedItemSchema, normBookingStatus(cleaned, "snake"), prefix);
  if (!parsed.ok) return parsed;
  if (verified?.bookingStatus === "booked" && parsed.data.type === "flight" && !flightReadyToBook(parsed.data))
    return fail(`${prefix}.bookingStatus`, "flight_incomplete", ERR_MSG.flightBooked);
  if (verified?.priceLabel === "quote" && !parsed.data.plannedPrice)
    return fail(`${prefix}.plannedPrice`, "invalid", "A confirmed quote requires a planned price.");
  const res = validateSchedule(ai.proposedItemToItemInput(parsed.data, verified), tz, null, prefix);
  return res.ok ? ok({ item: parsed.data, input: res.data }) : res;
}

function parseItemPatch(rawPatch: unknown, isFlight: boolean, prefix: string) {
  const drop = [...(isFlight ? NON_FLIGHT_ONLY_KEYS : ["flightDetails"]), "title", "type", "bookingStatus"];
  return zodCheck(ai.aiItemPatchSchema, normBookingStatus(dropEmptyKeys(rawPatch, drop), "title"), prefix);
}

function validateItemPatch(
  rawPatch: unknown,
  curDto: PlanItemDTO,
  curRow: PlanItemRow,
  tz: string,
  prefix: string,
  verified?: ai.EmailVerifiedBooking,
) {
  const parsed = parseItemPatch(rawPatch, curDto.type === "flight", prefix);
  if (!parsed.ok) return parsed;
  const applied = applyAiPatch(curDto, parsed.data, verified);
  if ("errors" in applied) return { ok: false as const, errors: prefixErrs(prefix, applied.errors) };
  const res = validateSchedule(applied.input, tz, curRow, prefix);
  return res.ok
    ? ok({
        patch: parsed.data,
        mergedInput: res.data,
        changes: buildProposalFieldChanges(itemInputOf(curDto), res.data),
      })
    : res;
}

function validateDraftItemPatch(rawPatch: unknown, curItem: ai.AiProposedItem, tz: string, prefix: string) {
  const parsed = parseItemPatch(rawPatch, curItem.type === "flight", prefix);
  if (!parsed.ok) return parsed;
  const p = parsed.data;
  if (!Object.keys(p).length) return fail(prefix, "invalid", "Nothing to change: send at least one field.");
  if (curItem.type === "flight") {
    if (p.type !== undefined)
      return fail(`${prefix}.type`, "invalid", "A flight can't become another type. Delete it and add the right one.");
    for (const k of NON_FLIGHT_ONLY_KEYS)
      if (p[k] !== undefined)
        return fail(
          `${prefix}.${k}`,
          "invalid",
          "A flight uses flightDetails (airports and local times) instead of this field.",
        );
    if (p.bookingStatus === "Not required")
      return fail(`${prefix}.bookingStatus`, "invalid", "A flight always requires booking.");
  } else if (p.flightDetails !== undefined) {
    return fail(`${prefix}.flightDetails`, "invalid", "Only a flight has flightDetails.");
  }
  const patched = ai.applyPatchToProposedItem(curItem, p);
  const res = validateProposedItem(patched, tz, prefix);
  return res.ok
    ? ok({
        patch: p,
        patchedItem: res.data.item,
        changes: buildProposalFieldChanges(ai.proposedItemToItemInput(curItem), res.data.input),
      })
    : res;
}

export type ValidatedSmallChange =
  | { action: "add_item"; summary: string; item: ai.AiProposedItem; input: ItemInput }
  | { action: "update_item"; summary: string; itemId: string; patch: ai.AiItemPatchDTO };

const summarySchema = z.string().trim().min(1, { message: "Provide a short summary." }).max(300);
type ItemMap = Map<string, { dto: PlanItemDTO; row: PlanItemRow }>;

function resolveLiveItem(itemsById: ItemMap, rawId: unknown, path: string, uuidMsg: string) {
  const check = zodCheck(z.string().uuid({ message: uuidMsg }), rawId, path);
  if (!check.ok) return check;
  const existing = itemsById.get(check.data);
  return existing ? ok(existing) : fail(path, "not_found", "No live item with that ID exists on this trip.");
}

export function validateSmallChangeArgs(
  rawArgs: unknown,
  ctx: { trip: TripRow; itemsById: ItemMap; liveItemCount: number },
): ValidationOutcome<ValidatedSmallChange> {
  if (!isObj(rawArgs)) return fail("", "invalid", "Expected a JSON object.");
  if (rawArgs.action !== "add_item" && rawArgs.action !== "update_item")
    return fail("action", "invalid", ERR_MSG.smallAction);
  const summary = zodCheck(summarySchema, rawArgs.summary, "summary");
  if (!summary.ok) return summary;
  if (rawArgs.action === "add_item") {
    if (ctx.liveItemCount >= ITEM_CAP)
      return fail("item", "item_cap", `This trip already has the maximum of ${ITEM_CAP} events.`);
    const res = validateProposedItem(rawArgs.item, ctx.trip.time_zone, "item");
    return res.ok ? ok({ action: "add_item", summary: summary.data, ...res.data }) : res;
  }
  const found = resolveLiveItem(ctx.itemsById, rawArgs.itemId, "itemId", "Provide the valid UUID of an existing item.");
  if (!found.ok) return found;
  const patchRes = validateItemPatch(rawArgs.patch, found.data.dto, found.data.row, ctx.trip.time_zone, "patch");
  return patchRes.ok
    ? ok({ action: "update_item", summary: summary.data, itemId: found.data.dto.id, patch: patchRes.data.patch })
    : patchRes;
}

export type ValidatedProposal = { summary: string; ops: ai.ProposalOp[]; supersedeOpIds?: string[] };
export type ValidatedDraftProposal = { summary: string; ops: ai.DraftProposalOp[] };

function validateSetTripDetails(
  op: Record<string, unknown>,
  opId: string,
  path: string,
  curStart: string | null,
  curEnd: string | null,
) {
  const picked = pickDef(op, "title destination startDate endDate timeZone budget".split(" "));
  const parsed = zodCheck(
    ai.setTripDetailsOpSchema,
    { opId, kind: "set_trip_details", status: "pending", ...picked },
    path,
  );
  if (!parsed.ok) return parsed;
  const [nextStart, nextEnd] = [parsed.data.startDate ?? curStart, parsed.data.endDate ?? curEnd];
  if (nextStart && nextEnd) {
    if (nextStart > nextEnd) return fail(`${path}.endDate`, "invalid", "The trip can't end before it starts.");
    if (!withinTripLength(nextStart, nextEnd))
      return fail(`${path}.endDate`, "invalid", `A trip can be at most ${MAX_TRIP_DAYS} days long.`);
  }
  return ok({ op: parsed.data, startDate: nextStart, endDate: nextEnd, timeZone: parsed.data.timeZone });
}

function parseProposalEnvelope(
  rawArgs: unknown,
): ValidationOutcome<{ summary: string; ops: unknown[]; supersedeRaw?: unknown }> {
  if (!isObj(rawArgs)) return fail("", "invalid", "Expected a JSON object.");
  const summary = zodCheck(summarySchema, rawArgs.summary, "summary");
  if (!Array.isArray(rawArgs.ops) || !rawArgs.ops.length)
    return fail("ops", "invalid", "Provide at least one operation in ops.");
  if (rawArgs.ops.length > MAX_PROPOSAL_OPS)
    return fail("ops", "too_many", `A single proposal can include at most ${MAX_PROPOSAL_OPS} operations.`);
  return summary.ok
    ? ok({ summary: summary.data, ops: rawArgs.ops, supersedeRaw: rawArgs.supersedeOpIds })
    : { ok: false, errors: summary.errors };
}

type EvCtx = { readEmails?: ReadonlyMap<string, ai.EmailEvidence>; uploadEvidence?: ai.UploadEvidence };
type TripProposalCtx = EvCtx & {
  trip: TripRow;
  role: "owner" | "editor";
  itemsById: ItemMap;
  liveItemCount: number;
  ideasById?: ReadonlyMap<string, { dto: TripIdeaDTO; row: TripIdeaRow }>;
  ideasCount?: number;
  pendingProposals?: readonly ai.TripProposalDTO[];
};
type DraftProposalCtx = EvCtx & {
  draftTrip: Partial<ai.DraftTripState>;
  draftItemCount: number;
  draftItems?: ReadonlyArray<{ opId: string; item: ai.AiProposedItem }>;
};
type RunPropOpts = EvCtx & {
  allowDetails: boolean;
  allowVerified: boolean;
  tripCtx?: TripProposalCtx;
  draftCap?: number;
  draftItems?: ReadonlyMap<string, ai.AiProposedItem>;
};

function runProposalValidation(
  rawArgs: unknown,
  idPrefix: string,
  initState: { tz: string; start: string | null; end: string | null },
  opts: RunPropOpts,
): ValidationOutcome<{ summary: string; ops: Array<ai.ProposalOp | ai.DraftProposalOp>; supersedeOpIds?: string[] }> {
  const env = parseProposalEnvelope(rawArgs);
  if (!env.ok) return env;
  const state = { ...initState };
  const [validated, errors] = [[] as Array<ai.ProposalOp | ai.DraftProposalOp>, [] as FieldError[]];
  const push = <T>(res: ValidationOutcome<T>, onOk: (v: T) => void) =>
    res.ok ? onOk(res.data) : errors.push(...res.errors);
  const addErr = (p: string, c: string, m: string) => errors.push(err(p, c, m));
  const stage = (body: Record<string, unknown>) => validated.push(ai.proposalOpSchema.parse(body));
  const liveDrafts = !opts.tripCtx ? new Map(opts.draftItems ?? []) : null;
  let [addCount, deleteCount, ideaAddCount, ideaPromoteCount] = [0, 0, 0, 0];

  let supersedeOpIds: string[] | undefined;
  if (env.data.supersedeRaw !== undefined) {
    if (!opts.tripCtx) {
      addErr("supersedeOpIds", "invalid", "supersedeOpIds is only supported on existing trips.");
    } else if (!Array.isArray(env.data.supersedeRaw)) {
      addErr("supersedeOpIds", "invalid", "supersedeOpIds must be an array of pending opIds.");
    } else if (env.data.supersedeRaw.length > MAX_PROPOSAL_OPS) {
      addErr("supersedeOpIds", "too_many", `Specify at most ${MAX_PROPOSAL_OPS} supersedeOpIds.`);
    } else {
      const pendingSet = new Set(
        (opts.tripCtx.pendingProposals ?? []).flatMap((p) =>
          p.ops.filter((o) => o.status === "pending").map((o) => o.opId),
        ),
      );
      const seen = new Set<string>();
      const out: string[] = [];
      env.data.supersedeRaw.forEach((rawId, idx) => {
        if (typeof rawId !== "string" || !rawId.trim() || rawId.trim().length > 64) {
          addErr(`supersedeOpIds[${idx}]`, "invalid", "Provide a valid pending opId.");
          return;
        }
        const id = rawId.trim();
        if (!pendingSet.has(id)) {
          addErr(`supersedeOpIds[${idx}]`, "not_found", "No active pending proposal operation matches that opId.");
          return;
        }
        if (!seen.has(id)) {
          seen.add(id);
          out.push(id);
        }
      });
      if (out.length) supersedeOpIds = out;
    }
  }

  for (let i = 0; i < env.data.ops.length; i++) {
    const [op, path, opId] = [env.data.ops[i], `ops[${i}]`, `${idPrefix}-${i + 1}-${randomUUID().slice(0, 8)}`];
    if (!isObj(op)) {
      addErr(path, "invalid", "Each op must be an object.");
      continue;
    }
    if (op.kind === "set_trip_details") {
      if (!opts.allowDetails) addErr(`${path}.kind`, "forbidden", ERR_MSG.ownerOnly);
      else
        push(validateSetTripDetails(op, opId, path, state.start, state.end), (d) => {
          [state.start, state.end] = [d.startDate, d.endDate];
          if (d.timeZone) state.tz = d.timeZone;
          validated.push(d.op);
        });
    } else if (op.kind === "add_item") {
      addCount += 1;
      const ev = resolveOpVerification(op, path, opts.readEmails, opts.allowVerified, opts.uploadEvidence);
      if (!ev.ok) errors.push(...ev.errors);
      else
        push(validateProposedItem(ev.data.item, state.tz, `${path}.item`, ev.data.emailVerifiedBooking), (r) => {
          const links = ev.data.emailEvidence ? appendGmailLink(r.item.links, ev.data.emailEvidence) : r.item.links;
          const nextItem = { ...r.item, links };
          liveDrafts?.set(opId, nextItem);
          stage({
            opId,
            kind: "add_item",
            status: "pending",
            item: nextItem,
            ...evidenceProps(ev.data, opts.allowVerified),
          });
        });
    } else if (!opts.tripCtx) {
      if (op.kind === "update_item" || op.kind === "delete_item") {
        const rawTarget =
          typeof op.itemId === "string" && op.itemId.trim()
            ? op.itemId.trim()
            : typeof op.opId === "string" && op.opId.trim()
              ? op.opId.trim()
              : "";
        const curDraft = rawTarget ? liveDrafts?.get(rawTarget) : undefined;
        if (!rawTarget || !curDraft) {
          addErr(`${path}.itemId`, "not_found", "No draft item with that opId exists in the current draft.");
        } else if (op.kind === "delete_item") {
          const reason = typeof op.reason === "string" && op.reason.trim() ? op.reason.trim().slice(0, 300) : undefined;
          deleteCount += 1;
          liveDrafts?.delete(rawTarget);
          validated.push(
            ai.draftDeleteItemOpSchema.parse({
              opId,
              kind: "delete_item",
              status: "pending",
              itemId: rawTarget,
              itemTitle: curDraft.title,
              baseVersion: 1,
              ...(reason ? { reason } : {}),
            }),
          );
        } else {
          const ev = resolveOpVerification(op, path, opts.readEmails, false, opts.uploadEvidence);
          if (!ev.ok) errors.push(...ev.errors);
          else {
            let pCand = ev.data.patch;
            if (ev.data.emailEvidence && isObj(pCand)) {
              const cur = Array.isArray(pCand.links)
                ? (pCand.links as Array<{ label: string; url: string }>)
                : curDraft.links;
              const next = appendGmailLink(cur, ev.data.emailEvidence);
              if (next.length !== cur.length) pCand = { ...pCand, links: next };
            }
            push(validateDraftItemPatch(pCand, curDraft, state.tz, `${path}.patch`), (d) => {
              liveDrafts?.set(rawTarget, d.patchedItem);
              validated.push(
                ai.draftUpdateItemOpSchema.parse({
                  opId,
                  kind: "update_item",
                  status: "pending",
                  itemId: rawTarget,
                  itemTitle: curDraft.title,
                  baseVersion: 1,
                  patch: d.patch,
                  changes: d.changes,
                  ...evidenceProps(ev.data, false),
                }),
              );
            });
          }
        }
      } else {
        addErr(`${path}.kind`, "invalid", ERR_MSG.draftOnly);
      }
    } else if (op.kind === "update_item" || op.kind === "delete_item") {
      const found = resolveLiveItem(opts.tripCtx.itemsById, op.itemId, `${path}.itemId`, "Provide a valid item UUID.");
      if (!found.ok) errors.push(...found.errors);
      else {
        const { dto, row } = found.data;
        const base = {
          opId,
          status: "pending" as const,
          itemId: dto.id,
          itemTitle: dto.title,
          baseVersion: dto.version,
        };
        if (op.kind === "delete_item") {
          const reason = typeof op.reason === "string" && op.reason.trim() ? op.reason.trim().slice(0, 300) : undefined;
          deleteCount += 1;
          stage({ ...base, kind: "delete_item", ...(reason ? { reason } : {}) });
        } else {
          const ev = resolveOpVerification(op, path, opts.readEmails, true, opts.uploadEvidence);
          if (!ev.ok) errors.push(...ev.errors);
          else {
            let pCand = ev.data.patch;
            if (ev.data.emailEvidence && isObj(pCand)) {
              const cur = Array.isArray(pCand.links)
                ? (pCand.links as Array<{ label: string; url: string }>)
                : dto.links;
              const next = appendGmailLink(cur, ev.data.emailEvidence);
              if (next.length !== cur.length) pCand = { ...pCand, links: next };
            }
            push(validateItemPatch(pCand, dto, row, state.tz, `${path}.patch`, ev.data.emailVerifiedBooking), (d) =>
              stage({ ...base, kind: "update_item", patch: d.patch, changes: d.changes, ...evidenceProps(ev.data) }),
            );
          }
        }
      }
    } else if (op.kind === "add_checklist_items" || op.kind === "add_ideas") {
      const isChk = op.kind === "add_checklist_items";
      const keys = (isChk ? "category label note" : "type title location notes estimatedPrice").split(" ");
      const items = Array.isArray(op.items) ? op.items.map((x) => (isObj(x) ? pickDef(x, keys) : x)) : op.items;
      const sch = isChk ? ai.addChecklistItemsOpSchema : ai.addIdeasOpSchema;
      push(zodCheck<ai.ProposalOp>(sch, { opId, kind: op.kind, status: "pending", items }, path), (v) => {
        if (v.kind === "add_ideas") ideaAddCount += v.items.length;
        validated.push(v);
      });
    } else if (op.kind === "promote_idea") {
      const idCheck = zodCheck(z.string().uuid({ message: "Provide a valid idea UUID." }), op.ideaId, `${path}.ideaId`);
      const idea = idCheck.ok ? opts.tripCtx.ideasById?.get(idCheck.data) : undefined;
      if (!idCheck.ok) errors.push(...idCheck.errors);
      else if (!idea) addErr(`${path}.ideaId`, "not_found", "No saved idea with that ID exists on this trip.");
      else {
        const keys = ["localDate", "localTime", "durationMinutes", "bookingStatus"];
        const picked = pickDef(normBookingStatus(op, "snake") as Record<string, unknown>, keys);
        const body = {
          opId,
          kind: "promote_idea",
          status: "pending",
          ideaId: idea.dto.id,
          ideaTitle: idea.dto.title,
          ...picked,
        };
        push(zodCheck(ai.promoteIdeaOpSchema, body, path), (pOp) =>
          push(validateSchedule(buildPromoteIdeaCandidate(idea.row, pOp), state.tz, null, path), () => {
            ideaPromoteCount += 1;
            validated.push(pOp);
          }),
        );
      }
    } else addErr(`${path}.kind`, "invalid", ERR_MSG.badKind);
  }

  const capMsg = (n: number, w: string) => `Applying this proposal would exceed the ${n}-${w} limit for a trip.`;
  if (opts.tripCtx) {
    if (opts.tripCtx.liveItemCount - deleteCount + addCount + ideaPromoteCount > ITEM_CAP)
      addErr("ops", "item_cap", capMsg(ITEM_CAP, "event"));
    if (
      opts.tripCtx.ideasCount !== undefined &&
      opts.tripCtx.ideasCount - ideaPromoteCount + ideaAddCount > MAX_TRIP_IDEAS
    )
      addErr("ops", "ideas_cap", capMsg(MAX_TRIP_IDEAS, "idea"));
  } else if ((opts.draftCap ?? 0) - deleteCount + addCount > ai.MAX_DRAFT_ITEMS) {
    addErr(
      "ops",
      "draft_cap",
      `A new trip draft can hold at most ${ai.MAX_DRAFT_ITEMS} proposed events before saving.`,
    );
  }
  return errors.length
    ? { ok: false, errors }
    : ok({
        summary: env.data.summary,
        ops: validated,
        ...(supersedeOpIds ? { supersedeOpIds } : {}),
      });
}

/** Validates `propose_changes` on an existing trip. */
export const validateTripProposalArgs = (
  raw: unknown,
  { readEmails, uploadEvidence, ...tripCtx }: TripProposalCtx,
): ValidationOutcome<ValidatedProposal> => {
  const { time_zone: tz, start_date: start, end_date: end } = tripCtx.trip;
  return runProposalValidation(
    raw,
    "op",
    { tz, start, end },
    {
      allowDetails: tripCtx.role === "owner",
      allowVerified: true,
      tripCtx,
      readEmails,
      uploadEvidence,
    },
  ) as ValidationOutcome<ValidatedProposal>;
};

/** Validates `propose_changes` in `/trips/new` draft mode (`set_trip_details`, `add_item`, `update_item`, and `delete_item`). */
export const validateDraftProposalArgs = (
  raw: unknown,
  c: DraftProposalCtx,
): ValidationOutcome<ValidatedDraftProposal> => {
  const { draftTrip: dt, draftItemCount: draftCap, draftItems, readEmails, uploadEvidence } = c;
  const tz = dt.timeZone && isTimeZone(dt.timeZone) ? dt.timeZone : "UTC";
  const [start, end] = [dt.startDate?.trim() || null, dt.endDate?.trim() || null];
  return runProposalValidation(
    raw,
    "draft",
    { tz, start, end },
    {
      allowDetails: true,
      allowVerified: false,
      draftCap,
      draftItems: new Map((draftItems ?? []).map((d) => [d.opId, d.item])),
      readEmails,
      uploadEvidence,
    },
  ) as ValidationOutcome<ValidatedDraftProposal>;
};

const BOOKING_LABELS = { not_required: "Not required", needs_booking: "Needs booking", booked: "Booked" } as const;
const capChange = (s: string | null) => (s === null || s.length <= 1000 ? s : `${s.slice(0, 999)}…`);
const fmtPrice = (p: ItemInput["plannedPrice"], withLabel: boolean) =>
  p
    ? `${trimAmount(p.amount)} ${p.currency}${withLabel ? ` (${p.label === "quote" ? "confirmed quote" : "estimate"})` : ""}`
    : null;

/** Computes concise human-readable `{ field, before, after }` entries for an `UpdateItemOp`. */
export function buildProposalFieldChanges(b: ItemInput, a: ItemInput): ai.ProposalFieldChange[] {
  const showLabel = Boolean(b.plannedPrice && a.plannedPrice && b.plannedPrice.label !== a.plannedPrice.label);
  const lnk = (ls: ItemInput["links"]) => (ls.length ? ls.map((l) => l.label).join(", ") : null);
  const pairs: Array<[string, string | null, string | null]> = [
    ["Title", b.title, a.title],
    ["Type", b.type, a.type],
    ["Location", b.location, a.location],
    ["Notes", b.notes, a.notes],
    ["Links", lnk(b.links), lnk(a.links)],
    ["Booking", BOOKING_LABELS[b.bookingStatus], BOOKING_LABELS[a.bookingStatus]],
    ["Confirmation #", b.confirmationRef, a.confirmationRef],
    ["Price", fmtPrice(b.plannedPrice, showLabel), fmtPrice(a.plannedPrice, showLabel)],
  ];
  const push = (f: string, bv: string | null, av: string | null) => pairs.push([f, bv, av]);
  if (b.type === "flight" && a.type === "flight") {
    push("Planned departure", b.plannedDepartureDate, a.plannedDepartureDate);
    push("Airline", b.airline, a.airline);
    push("Flight number", b.flightNumber, a.flightNumber);
    for (const [side, l] of [
      ["departure", "Departure"],
      ["arrival", "Arrival"],
    ] as const) {
      push(`${l} airport`, b[side].airportCode, a[side].airportCode);
      push(`${l} time`, b[side].localDateTime, a[side].localDateTime);
      push(`${l} time zone`, b[side].timeZone, a[side].timeZone);
    }
  } else if (b.type !== "flight" && a.type !== "flight") {
    const dur = (n: number | null) => (n !== null ? `${n} min` : null);
    push("Date", b.localDate, a.localDate);
    push("Time", b.localTime, a.localTime);
    push("Time zone", b.timeZone, a.timeZone);
    push("Duration", dur(b.durationMinutes), dur(a.durationMinutes));
  }
  return pairs
    .filter(([, bv, av]) => bv !== av)
    .slice(0, 30)
    .map(([field, bv, av]) => ({ field, before: capChange(bv), after: capChange(av) }));
}

export const buildUndoBeforeFields = (before: ItemInput, after: ItemInput): Record<string, unknown> => {
  const [b, a] = [before as Record<string, unknown>, after as Record<string, unknown>];
  return Object.fromEntries(
    Object.keys(b)
      .filter((k) => !sameValue(b[k], a[k]))
      .map((k) => [k, b[k]]),
  );
};
