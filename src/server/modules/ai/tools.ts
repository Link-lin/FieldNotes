import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { PlanItemRow, TripRow } from "@/server/core/db/schema";
import { applyAiPatch, itemInputOf } from "@/server/modules/items/items.ai";
import { scheduleErrors, toValues } from "@/server/modules/items/items.rules";
import { ITEM_CAP } from "@/server/modules/items/items.service";
import {
  aiItemPatchSchema,
  aiProposedItemSchema,
  MAX_DRAFT_ITEMS,
  proposalOpSchema,
  proposedItemToItemInput,
  setTripDetailsOpSchema,
  type AiItemPatchDTO,
  type AiProposedItem,
  type DraftTripState,
  type ProposalFieldChange,
  type ProposalOp,
} from "@/shared/ai-chat";
import type { FieldError, PlanItemDTO } from "@/shared/dto";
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
    type: { type: "string", enum: ["lodging", "transport", "meal", "activity", "other"] },
    location: { type: ["string", "null"], maxLength: 500 },
    notes: { type: ["string", "null"], maxLength: 5000 },
    links: { type: "array", maxItems: 20, items: LINK_JSON_SCHEMA },
    plannedPrice: { anyOf: [MONEY_JSON_SCHEMA, { type: "null" }] },
    localDate: { type: ["string", "null"], description: "YYYY-MM-DD (non-flight only)." },
    localTime: { type: ["string", "null"], description: "24-hour HH:MM (non-flight only)." },
    timeZone: { type: ["string", "null"], description: "IANA time zone (non-flight only)." },
    durationMinutes: { type: ["integer", "null"], minimum: 1, maximum: 20160 },
    bookingStatus: {
      type: "string",
      enum: ["Needs booking", "Not required"],
      description: "Never 'Booked', and cannot alter a user-Booked item.",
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

/** Tool definitions for an existing trip (`apply_small_change` + `propose_changes`). */
export function tripChatTools(role: "owner" | "editor"): ProviderToolDefinition[] {
  const opKinds =
    role === "owner"
      ? ["set_trip_details", "add_item", "update_item", "delete_item"]
      : ["add_item", "update_item", "delete_item"];

  return [
    {
      name: "apply_small_change",
      description:
        "Directly apply ONE small, low-risk change on the existing trip: either add 1 explicitly requested event (add_item) or update fields on 1 existing event (update_item). Never use for deletions, trip details, Booked status, or multiple items — use propose_changes instead.",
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
        "Stage a validated proposal rendered on the trip page for explicit user confirmation. Use for multi-item plans, any deletion, batch edits, or (for owners) trip-detail changes.",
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
              },
            },
          },
        },
      },
    },
  ];
}

/** Tool definitions for `/trips/new` draft mode (`propose_changes` only, `set_trip_details` + `add_item`). */
export function draftChatTools(): ProviderToolDefinition[] {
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
              },
            },
          },
        },
      },
    },
  ];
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

function validateProposedItemForTrip(
  rawItem: unknown,
  tripTimeZone: string,
  pathPrefix: string,
): ValidationOutcome<{ item: AiProposedItem; input: ItemInput }> {
  const normalized = normalizeProposedBookingStatus(rawItem);
  const parsed = aiProposedItemSchema.safeParse(normalized);
  if (!parsed.success) {
    return { ok: false, errors: prefixErrors(pathPrefix, toFieldErrors(parsed.error)) };
  }
  const input = proposedItemToItemInput(parsed.data);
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
): ValidationOutcome<{ patch: AiItemPatchDTO; mergedInput: ItemInput; changes: ProposalFieldChange[] }> {
  const normalized = normalizePatchBookingStatus(rawPatch);
  const parsedPatch = aiItemPatchSchema.safeParse(normalized);
  if (!parsedPatch.success) {
    return { ok: false, errors: prefixErrors(pathPrefix, toFieldErrors(parsedPatch.error)) };
  }
  const applied = applyAiPatch(currentDto, parsedPatch.data);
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

/** Validates `propose_changes` on an existing trip, capturing live `baseVersion` and field diffs. */
export function validateTripProposalArgs(
  rawArgs: unknown,
  ctx: {
    trip: TripRow;
    role: "owner" | "editor";
    itemsById: Map<string, { dto: PlanItemDTO; row: PlanItemRow }>;
    liveItemCount: number;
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
      const res = validateProposedItemForTrip(op.item, effectiveTimeZone, `${path}.item`);
      if (!res.ok) {
        errors.push(...res.errors);
        continue;
      }
      validatedOps.push(
        proposalOpSchema.parse({
          opId,
          kind: "add_item",
          status: "pending",
          item: res.data.item,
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
      const res = validateItemPatchForTrip(op.patch, existing.dto, existing.row, effectiveTimeZone, `${path}.patch`);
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

    errors.push({
      path: `${path}.kind`,
      code: "invalid",
      message: "Op kind must be one of set_trip_details, add_item, update_item, or delete_item.",
    });
  }

  if (ctx.liveItemCount - deleteCount + addCount > ITEM_CAP) {
    errors.push({
      path: "ops",
      code: "item_cap",
      message: `Applying this proposal would exceed the ${ITEM_CAP}-event limit for a trip.`,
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
  ctx: { draftTrip: Partial<DraftTripState>; draftItemCount: number },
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
      const res = validateProposedItemForTrip(op.item, effectiveTimeZone, `${path}.item`);
      if (!res.ok) {
        errors.push(...res.errors);
        continue;
      }
      validatedOps.push(
        proposalOpSchema.parse({
          opId,
          kind: "add_item",
          status: "pending",
          item: res.data.item,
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

function formatPrice(p: ItemInput["plannedPrice"]): string | null {
  if (!p) return null;
  return `${trimAmount(p.amount)} ${p.currency}`;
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
  push("Price", formatPrice(before.plannedPrice), formatPrice(after.plannedPrice));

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
