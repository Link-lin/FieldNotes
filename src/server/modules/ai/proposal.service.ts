import "server-only";
import type { Kysely } from "kysely";
import { requireTripEditor } from "@/server/auth/access";
import type { Actor } from "@/server/auth/actor";
import type { Tx } from "@/server/core/db/client";
import type { DB, PlanItemRow, ProposalStatus, TripRow } from "@/server/core/db/schema";
import { forbidden, HttpError, invalid, notFound } from "@/server/core/http/errors";
import { isUuid } from "@/server/core/http/request";
import type { Later } from "@/server/core/later";
import * as checklistRepo from "@/server/modules/checklist/checklist.repository";
import { MAX_CHECKLIST_ITEMS } from "@/server/modules/checklist/checklist.service";
import * as ideasRepo from "@/server/modules/ideas/ideas.repository";
import { MAX_TRIP_IDEAS, buildPromoteIdeaCandidate } from "@/server/modules/ideas/ideas.service";
import { applyAiPatch, itemInputOf, priceChanged } from "@/server/modules/items/items.ai";
import { itemDto } from "@/server/modules/items/items.mapper";
import * as itemsRepo from "@/server/modules/items/items.repository";
import { canMarkBooked, placeChanged, validateItemValues } from "@/server/modules/items/items.rules";
import { ITEM_CAP } from "@/server/modules/items/items.service";
import { wantsAutoPin } from "@/server/modules/places/auto-pin.service";
import { lookUpPlaces, wantsLookup } from "@/server/modules/places/lookups.service";
import { hoursPlace } from "@/shared/opening-hours";
import { matchDestination } from "@/server/modules/places/catalog";
import { pruneStaleExchangeRatesForBudget } from "@/server/modules/trips/exchange-rates.repository";
import { applyTimeZoneChange } from "@/server/modules/trips/time-zone.service";
import { bumpTripVersion, updateTripRow } from "@/server/modules/trips/trips.repository";
import { countUsage } from "@/server/modules/usage/usage.service";
import * as ai from "@/shared/ai-chat";
import { flightReadyToBook } from "@/shared/booking";
import type { FieldError, PlanItemDTO } from "@/shared/dto";
import { PAID_AMOUNT_PATTERN, trimAmount } from "@/shared/money";
import { canManage } from "@/shared/roles";
import { itemInputSchema, toFieldErrors, tripFieldsSchema, type ItemInput } from "@/shared/schemas";
import { dateInZone } from "@/shared/time";
import { parseProposalOps, proposalDto, proposalHasEmailEvidence, proposalHasVerifiedEvidence } from "./chat.mapper";
import * as chatRepo from "./chat.repository";

type ItemValues = Extract<ReturnType<typeof validateItemValues>, { ok: true }>["values"];
const KIND_RANK: Record<ai.ProposalOp["kind"], number> = {
  set_trip_details: 0,
  delete_item: 1,
  update_item: 2,
  add_item: 3,
  promote_idea: 4,
  add_ideas: 5,
  add_checklist_items: 6,
};
const invalidField = (path: string, code: string, message: string) => invalid([{ path, code, message }]);
const nextProposalStatus = (ops: ai.ProposalOp[]): ProposalStatus =>
  ops.some((o) => o.status === "pending")
    ? "pending"
    : ops.some((o) => o.status === "applied")
      ? "applied"
      : "discarded";

async function loadLiveOpItem(
  tx: Tx,
  tripId: string,
  op: { opId: string; itemId: string; itemTitle: string; baseVersion: number; status: string },
  verb: string,
  conflicts: ai.ApplyProposalConflict[],
) {
  const row = isUuid(op.itemId)
    ? await tx
        .selectFrom("plan_items")
        .selectAll()
        .where("id", "=", op.itemId)
        .where("trip_id", "=", tripId)
        .forUpdate()
        .executeTakeFirst()
    : undefined;
  if (!row || row.deleted_at !== null) {
    op.status = "dismissed";
    conflicts.push({ opId: op.opId, message: `"${op.itemTitle}" was ${verb} since this proposal was created.` });
    return null;
  }
  if (row.version !== op.baseVersion) {
    conflicts.push({ opId: op.opId, message: `"${op.itemTitle}" was edited since this proposal was created.` });
    return null;
  }
  return row;
}

function assertCreatorAccess(ops: ai.ProposalOp[], createdBy: string | null, userId: string): void {
  if (proposalHasVerifiedEvidence(ops) && createdBy !== userId) {
    const msg = proposalHasEmailEvidence(ops)
      ? "Only the person whose Gmail was scanned can review or apply this email proposal."
      : "Only the person who attached this booking can review or apply this proposal.";
    throw new HttpError(403, "forbidden", msg);
  }
}

function selectTargetOps(
  ops: ai.ProposalOp[],
  body: {
    opId?: string;
    opIds?: string[];
    override?: ai.ApplyProposalRequest["override"];
    overrides?: ai.ApplyProposalRequest["overrides"];
  },
) {
  if (body.opId !== undefined && body.opIds !== undefined)
    throw invalidField("opIds", "invalid", "Specify either opId or opIds, not both.");
  if (body.override !== undefined && body.overrides !== undefined)
    throw invalidField("overrides", "invalid", "Specify either override or overrides, not both.");
  if (body.opId !== undefined) {
    const found = ops.find((op) => op.opId === body.opId);
    if (!found) throw notFound();
    return found.status === "pending" ? [found] : [];
  }
  if (body.override !== undefined) throw invalidField("opId", "invalid", "An override requires a single opId.");
  if (body.opIds !== undefined) {
    const idSet = new Set(body.opIds);
    const matching = ops.filter((op) => idSet.has(op.opId));
    if (!matching.length) throw notFound();
    return matching.filter((op) => op.status === "pending");
  }
  return ops.filter((op) => op.status === "pending");
}

const FLIGHT_INCOMPLETE_MSG =
  "Add departure and arrival airports, local times, and time zones before marking a flight Booked.";

function validateOverride(
  override: NonNullable<ai.ApplyProposalRequest["override"]>,
  target: ai.ProposalOp,
  prefix = "override",
): void {
  if (target.kind === "delete_item")
    throw invalidField(prefix, "invalid", "Overrides are not supported for delete_item.");

  const forbiddenForKind = (allowed: readonly string[], msg: string) => {
    const keys = ["item", "patch", "tripDetails", "checklistItems", "ideas", "promoteIdea"] as const;
    if (keys.some((k) => !allowed.includes(k) && override[k] !== undefined)) throw invalidField(prefix, "invalid", msg);
  };

  if (target.kind === "add_item") {
    forbiddenForKind(["item"], "Override must provide item for add_item.");
  } else if (target.kind === "update_item") {
    forbiddenForKind(["patch"], "Override must provide patch for update_item.");
  } else if (target.kind === "set_trip_details") {
    forbiddenForKind(["tripDetails"], "Override must provide tripDetails for set_trip_details.");
    if (override.tripDetails === undefined)
      throw invalidField(prefix, "invalid", "Override must provide tripDetails for set_trip_details.");
  } else if (target.kind === "add_checklist_items") {
    forbiddenForKind(["checklistItems"], "Override must provide checklistItems for add_checklist_items.");
    if (override.checklistItems === undefined)
      throw invalidField(prefix, "invalid", "Override must provide checklistItems for add_checklist_items.");
  } else if (target.kind === "add_ideas") {
    forbiddenForKind(["ideas"], "Override must provide ideas for add_ideas.");
    if (override.ideas === undefined)
      throw invalidField(prefix, "invalid", "Override must provide ideas for add_ideas.");
  } else if (target.kind === "promote_idea") {
    forbiddenForKind(["promoteIdea"], "Override must provide promoteIdea for promote_idea.");
    if (override.promoteIdea === undefined)
      throw invalidField(prefix, "invalid", "Override must provide promoteIdea for promote_idea.");
  }

  const hasVerified =
    (target.kind === "add_item" || target.kind === "update_item") && ai.hasVerifiedBookingEvidence(target);
  if (override.emailVerifiedBooking !== undefined && !hasVerified)
    throw invalidField(
      `${prefix}.emailVerifiedBooking`,
      "invalid",
      "Only email- or booking-verified proposals can set Booked or confirmed quote.",
    );
  if (override.recordPaid === true && !hasVerified)
    throw invalidField(
      `${prefix}.recordPaid`,
      "invalid",
      "Only verified quote proposals can be recorded as paid on apply.",
    );
}

function validateItemForSave(
  candidate: unknown,
  currentRow: PlanItemRow | null,
  tripTimeZone: string,
  confirmQuote: boolean,
) {
  const checked = validateItemValues(candidate, tripTimeZone, currentRow, confirmQuote);
  if (!checked.ok) return checked;
  const { values } = checked;
  const flightRow = {
    type: values.type,
    departure_airport_code: values.departure_airport_code ?? null,
    departure_local_datetime: values.departure_local_datetime ?? null,
    departure_time_zone: values.departure_time_zone ?? null,
    arrival_airport_code: values.arrival_airport_code ?? null,
    arrival_local_datetime: values.arrival_local_datetime ?? null,
    arrival_time_zone: values.arrival_time_zone ?? null,
  };
  return values.booking_status === "booked" && !canMarkBooked(flightRow)
    ? {
        ok: false as const,
        errors: [{ path: "bookingStatus", code: "flight_incomplete", message: FLIGHT_INCOMPLETE_MSG }],
      }
    : checked;
}

function resolveVerifiedState(
  op: Extract<ai.ProposalOp, { kind: "add_item" | "update_item" }>,
  override?: ai.ApplyProposalRequest["override"],
) {
  const hasVerified = ai.hasVerifiedBookingEvidence(op);
  const verifiedBooking = hasVerified ? (override?.emailVerifiedBooking ?? op.emailVerifiedBooking) : undefined;
  return {
    hasVerified,
    verifiedBooking,
    confirmQuote: Boolean(hasVerified && verifiedBooking?.priceLabel === "quote"),
  };
}

function applyPaidAndPrice(
  values: ItemValues,
  data: ItemInput,
  confirmQuote: boolean,
  today: string,
  override: ai.ApplyProposalRequest["override"],
  existing?: { row: PlanItemRow; beforeDto: ReturnType<typeof itemDto>; patchPrice?: unknown },
) {
  if (confirmQuote && data.plannedPrice) values.price_source = "owner";
  else if (!existing && data.plannedPrice) values.price_source = "ai";
  else if (existing && priceChanged(existing.beforeDto.plannedPrice, data.plannedPrice)) values.price_source = "ai";

  if (override?.recordPaid !== true) return;
  const paidErr = (msg: string) => invalidField("override.recordPaid", "invalid", msg);
  if (existing && existing.row.paid_amount !== null) throw paidErr("This item already has a recorded payment.");
  if (existing && existing.patchPrice == null)
    throw paidErr("Recording as paid requires a confirmed quote price in the email proposal.");
  if (!confirmQuote || !data.plannedPrice)
    throw paidErr("Only email-verified quote proposals with a planned price can be recorded as paid on apply.");
  const paidAmt = trimAmount(data.plannedPrice.amount);
  if (!PAID_AMOUNT_PATTERN.test(paidAmt))
    throw paidErr("Paid amount must have at most 12 integer digits and 2 decimal places.");
  Object.assign(values, { paid_amount: paidAmt, paid_currency: data.plannedPrice.currency, paid_date: today });
}

function syncVerifiedOnOp(
  op: { emailVerifiedBooking?: ai.EmailVerifiedBooking },
  override: ai.ApplyProposalRequest["override"],
  hasVerified: boolean,
) {
  if (override?.emailVerifiedBooking === undefined || !hasVerified) return;
  const ev = override.emailVerifiedBooking;
  if (ev.bookingStatus !== undefined || ev.priceLabel !== undefined || ev.confirmationRef !== undefined)
    op.emailVerifiedBooking = ev;
  else delete op.emailVerifiedBooking;
}

const saveProposal = async (tx: Tx, id: string, ops: ai.ProposalOp[], now: Date, status = nextProposalStatus(ops)) =>
  proposalDto(await chatRepo.updateProposal(tx, id, { ops, status, resolvedAt: status === "pending" ? null : now }));

async function applySetTripDetails(
  tx: Tx,
  trip: TripRow & { owner_name: string | null },
  op: Extract<ai.ProposalOp, { kind: "set_trip_details" }>,
  override: ai.ApplyProposalRequest["override"],
) {
  const src = override?.tripDetails ?? op;
  const curBudget =
    trip.budget_amount !== null && trip.budget_currency
      ? { amount: trimAmount(trip.budget_amount), currency: trip.budget_currency }
      : null;
  const curAtlas =
    trip.atlas_latitude !== null && trip.atlas_longitude !== null && trip.atlas_source
      ? { latitude: Number(trip.atlas_latitude), longitude: Number(trip.atlas_longitude) }
      : null;
  const parsed = tripFieldsSchema.safeParse({
    title: src.title ?? trip.title,
    destination: src.destination ?? trip.destination,
    startDate: src.startDate ?? trip.start_date,
    endDate: src.endDate ?? trip.end_date,
    timeZone: src.timeZone ?? trip.time_zone,
    budget: src.budget !== undefined ? src.budget : curBudget,
    atlasLocation: curAtlas,
  });
  if (!parsed.success) throw invalid(toFieldErrors(parsed.error));
  if (parsed.data.timeZone !== trip.time_zone) await applyTimeZoneChange(tx, trip, parsed.data.timeZone, true, {});
  let [lat, lon, atlasSrc] = [trip.atlas_latitude, trip.atlas_longitude, trip.atlas_source];
  if (parsed.data.destination !== trip.destination && atlasSrc !== "owner") {
    const m = matchDestination(parsed.data.destination);
    [lat, lon, atlasSrc] = m ? [String(m.latitude), String(m.longitude), "catalog"] : [null, null, null];
  }
  const nextCurr = parsed.data.budget?.currency ?? null;
  const updatedTrip = await updateTripRow(tx, trip.id, trip.version, {
    title: parsed.data.title,
    destination: parsed.data.destination,
    start_date: parsed.data.startDate,
    end_date: parsed.data.endDate,
    time_zone: parsed.data.timeZone,
    budget_amount: parsed.data.budget?.amount ?? null,
    budget_currency: nextCurr,
    atlas_latitude: lat,
    atlas_longitude: lon,
    atlas_source: atlasSrc,
  });
  if (!updatedTrip) return null;
  if (nextCurr !== trip.budget_currency) await pruneStaleExchangeRatesForBudget(tx, trip.id, nextCurr);
  if (override?.tripDetails) {
    for (const k of ["title", "destination", "startDate", "endDate", "timeZone", "budget"] as const) {
      if (override.tripDetails[k] !== undefined) (op as Record<string, unknown>)[k] = override.tripDetails[k];
      else delete (op as Record<string, unknown>)[k];
    }
  }
  op.status = "applied";
  return { ...updatedTrip, owner_name: trip.owner_name };
}

export async function applyProposal(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  proposalId: string,
  body: ai.ApplyProposalRequest = {},
  now = new Date(),
  later?: Later,
): Promise<ai.ApplyProposalResponse> {
  const lookupIds: string[] = [];
  let aiItemsCreated = 0;

  const response = await db.transaction().execute(async (tx) => {
    const access = await requireTripEditor(tx, actor, tripId, true);
    let trip = access.trip;
    const proposalRow = await chatRepo.loadProposalForUpdate(tx, trip.id, proposalId);
    const ops = parseProposalOps(proposalRow.ops_json);
    assertCreatorAccess(ops, proposalRow.created_by_user_id, actor.userId);

    const targets = selectTargetOps(ops, body);
    const override = body.override;
    const overrides = body.overrides;
    if (override !== undefined && overrides !== undefined)
      throw invalidField("overrides", "invalid", "Specify either override or overrides, not both.");
    if (!targets.length) {
      if (overrides !== undefined && Object.keys(overrides).length > 0) {
        for (const key of Object.keys(overrides)) {
          if (!ops.some((op) => op.opId === key))
            throw invalidField(
              `overrides.${key}`,
              "invalid",
              "Each override key must match a selected pending operation.",
            );
        }
      }
      return { proposal: proposalDto(proposalRow), appliedItemIds: [], appliedItems: [], conflicts: [] };
    }
    if (targets.some((op) => op.kind === "set_trip_details") && !canManage(access.role)) throw forbidden();

    if (override !== undefined) validateOverride(override, targets[0]!);
    if (overrides !== undefined) {
      const targetsById = new Map(targets.map((op) => [op.opId, op]));
      for (const [key, ov] of Object.entries(overrides)) {
        const target = targetsById.get(key);
        if (!target)
          throw invalidField(
            `overrides.${key}`,
            "invalid",
            "Each override key must match a selected pending operation.",
          );
        validateOverride(ov, target, `overrides.${key}`);
      }
    }

    await itemsRepo.purgeExpired(tx, trip.id);
    let liveCount = await itemsRepo.liveCount(tx, trip.id);
    const [appliedItemIds, appliedItems, conflicts] = [
      [] as string[],
      [] as PlanItemDTO[],
      [] as ai.ApplyProposalConflict[],
    ];
    let [tripUpdated, itemsMutated] = [false, false];

    const recordNewItem = async (source: "ai" | "manual", values: ItemValues) => {
      const inserted = await itemsRepo.insertItem(tx, trip.id, source, values);
      liveCount += 1;
      if (source === "ai") aiItemsCreated += 1;
      appliedItemIds.push(inserted.id);
      const dto = itemDto(inserted, trip.time_zone, dateInZone(trip.time_zone, now.getTime()));
      appliedItems.push(dto);
      if (wantsLookup(dto)) lookupIds.push(inserted.id);
    };

    for (const op of [...targets].sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind])) {
      const opOverride = override ?? overrides?.[op.opId];
      if (op.kind === "set_trip_details") {
        const nextTrip = await applySetTripDetails(tx, trip, op, opOverride);
        if (!nextTrip)
          conflicts.push({ opId: op.opId, message: "Trip details changed elsewhere. Reload and try again." });
        else {
          trip = nextTrip;
          tripUpdated = true;
        }
      } else if (op.kind === "delete_item") {
        const row = await loadLiveOpItem(tx, trip.id, op, "already deleted", conflicts);
        if (!row) continue;
        await itemsRepo.softDelete(tx, row.id);
        liveCount = Math.max(0, liveCount - 1);
        appliedItemIds.push(row.id);
        op.status = "applied";
        itemsMutated = true;
      } else if (op.kind === "update_item") {
        const row = await loadLiveOpItem(tx, trip.id, op, "deleted", conflicts);
        if (!row) continue;
        const today = dateInZone(trip.time_zone, now.getTime());
        const beforeDto = itemDto(row, trip.time_zone, today);
        const effPatch = opOverride?.patch ?? op.patch;
        const { hasVerified, verifiedBooking, confirmQuote } = resolveVerifiedState(op, opOverride);
        const failOrConflict = (errs: FieldError[], fallback: string) => {
          if (opOverride) throw invalid(errs);
          conflicts.push({ opId: op.opId, message: errs[0]?.message ?? fallback });
        };

        const applied = applyAiPatch(beforeDto, effPatch, verifiedBooking);
        if ("errors" in applied) {
          failOrConflict(applied.errors, `"${op.itemTitle}" can no longer be updated with this proposal.`);
          continue;
        }
        const checked = validateItemForSave(applied.input, row, trip.time_zone, confirmQuote);
        if (!checked.ok) {
          failOrConflict(checked.errors, `"${op.itemTitle}" has invalid fields.`);
          continue;
        }
        applyPaidAndPrice(checked.values, checked.data, confirmQuote, today, opOverride, {
          row,
          beforeDto,
          patchPrice: effPatch.plannedPrice,
        });
        if (hasVerified && row.source === "ai") checked.values.reviewed_at = now;
        else if (
          row.source === "ai" &&
          row.reviewed_at !== null &&
          JSON.stringify(checked.data) !== JSON.stringify(itemInputSchema.parse(itemInputOf(beforeDto)))
        )
          checked.values.reviewed_at = null;

        const updated = await itemsRepo.updateItemRow(tx, row.id, row.version, checked.values);
        if (!updated) {
          conflicts.push({ opId: op.opId, message: `"${op.itemTitle}" was edited since this proposal was created.` });
          continue;
        }
        const updatedDto = itemDto(updated, trip.time_zone, today);
        if ((placeChanged(checked.data, row) && wantsAutoPin(updatedDto)) || hoursPlace(updatedDto))
          lookupIds.push(updated.id);
        appliedItemIds.push(updated.id);
        appliedItems.push(updatedDto);
        if (opOverride?.patch) op.patch = opOverride.patch;
        syncVerifiedOnOp(op, opOverride, hasVerified);
        op.status = "applied";
        itemsMutated = true;
      } else if (op.kind === "add_item") {
        if (liveCount >= ITEM_CAP) throw new HttpError(409, "item_cap", `A trip can have at most ${ITEM_CAP} events.`);
        const effItem = opOverride?.item ?? op.item;
        const { hasVerified, verifiedBooking, confirmQuote } = resolveVerifiedState(op, opOverride);
        if (verifiedBooking?.bookingStatus === "booked" && effItem.type === "flight" && !flightReadyToBook(effItem))
          throw invalidField(
            "bookingStatus",
            "flight_incomplete",
            "Add departure and arrival airports, local times, and time zones before marking a flight Booked.",
          );
        if (verifiedBooking?.priceLabel === "quote" && !effItem.plannedPrice)
          throw invalidField("plannedPrice", "invalid", "A confirmed quote requires a planned price.");

        const checked = validateItemForSave(
          ai.proposedItemToItemInput(effItem, verifiedBooking),
          null,
          trip.time_zone,
          confirmQuote,
        );
        if (!checked.ok) throw invalid(checked.errors);
        applyPaidAndPrice(
          checked.values,
          checked.data,
          confirmQuote,
          dateInZone(trip.time_zone, now.getTime()),
          opOverride,
        );
        if (hasVerified) checked.values.reviewed_at = now;
        await recordNewItem("ai", checked.values);
        if (opOverride?.item) op.item = opOverride.item;
        syncVerifiedOnOp(op, opOverride, hasVerified);
        op.status = "applied";
        itemsMutated = true;
      } else if (op.kind === "promote_idea") {
        const idea = await ideasRepo.loadOptionalIdeaForUpdate(tx, trip.id, op.ideaId);
        if (!idea) {
          op.status = "dismissed";
          conflicts.push({
            opId: op.opId,
            message: `"${op.ideaTitle}" was already removed or added to a day since this proposal was created.`,
          });
          continue;
        }
        if (liveCount >= ITEM_CAP) throw new HttpError(409, "item_cap", `A trip can have at most ${ITEM_CAP} events.`);
        const promoOv = opOverride?.promoteIdea;
        const nextLocalDate = promoOv?.localDate !== undefined ? promoOv.localDate : op.localDate;
        const promoInput = promoOv
          ? {
              localDate: nextLocalDate,
              localTime:
                nextLocalDate === null ? null : promoOv.localTime !== undefined ? promoOv.localTime : op.localTime,
              durationMinutes: promoOv.durationMinutes !== undefined ? promoOv.durationMinutes : op.durationMinutes,
              bookingStatus: promoOv.bookingStatus ?? op.bookingStatus,
            }
          : op;
        const checked = validateItemForSave(buildPromoteIdeaCandidate(idea, promoInput), null, trip.time_zone, false);
        if (!checked.ok) {
          if (promoOv) throw invalid(checked.errors);
          conflicts.push({
            opId: op.opId,
            message: checked.errors[0]?.message ?? `"${op.ideaTitle}" has invalid fields.`,
          });
          continue;
        }
        if (checked.data.plannedPrice) checked.values.price_source = idea.source === "ai" ? "ai" : "owner";
        await recordNewItem(idea.source, checked.values);
        await ideasRepo.deleteIdeaRow(tx, trip.id, idea.id);
        if (promoOv) {
          op.localDate = promoInput.localDate ?? null;
          op.localTime = promoInput.localTime ?? null;
          op.durationMinutes = promoInput.durationMinutes ?? null;
          op.bookingStatus = promoInput.bookingStatus ?? op.bookingStatus;
        }
        op.status = "applied";
        itemsMutated = true;
      } else if (op.kind === "add_ideas") {
        const effIdeas = opOverride?.ideas ?? op.items;
        if ((await ideasRepo.countIdeas(tx, trip.id)) + effIdeas.length > MAX_TRIP_IDEAS)
          throw invalidField("ops", "ideas_cap", `A trip can have at most ${MAX_TRIP_IDEAS} saved ideas.`);
        const ideaRows = effIdeas.map((x) => ({
          type: x.type,
          title: x.title,
          location: x.location,
          notes: x.notes,
          links: [],
          estimated_amount: x.estimatedPrice?.amount ?? null,
          estimated_currency: x.estimatedPrice?.currency ?? null,
          source: "ai" as const,
        }));
        await ideasRepo.insertIdeas(tx, trip.id, ideaRows);
        if (opOverride?.ideas) op.items = opOverride.ideas;
        op.status = "applied";
        itemsMutated = true;
      } else if (op.kind === "add_checklist_items") {
        const effItems = opOverride?.checklistItems ?? op.items;
        const existing = await checklistRepo.listChecklistItems(tx, trip.id);
        const keyOf = (c: string, l: string) => `${c}\u0000${l.trim().toLowerCase()}`;
        const seen = new Set(existing.map((r) => keyOf(r.category, r.label)));
        const unique = effItems.filter((x) => {
          const k = keyOf(x.category, x.label);
          return !seen.has(k) && Boolean(seen.add(k));
        });
        if (existing.length + unique.length > MAX_CHECKLIST_ITEMS)
          throw invalidField("ops", "checklist_cap", `A trip can have at most ${MAX_CHECKLIST_ITEMS} checklist items.`);
        if (unique.length) {
          const base = (await checklistRepo.maxChecklistSortOrder(tx, trip.id)) + 1;
          const rows = unique.map((x, idx) => ({ ...x, source: "ai" as const, sort_order: base + idx }));
          await checklistRepo.insertChecklistItems(tx, trip.id, rows);
          itemsMutated = true;
        }
        if (opOverride?.checklistItems) op.items = opOverride.checklistItems;
        op.status = "applied";
      }
    }

    if (itemsMutated && !tripUpdated) await bumpTripVersion(tx, trip.id);
    return { proposal: await saveProposal(tx, proposalRow.id, ops, now), appliedItemIds, appliedItems, conflicts };
  });

  if (aiItemsCreated > 0) await countUsage(db, [{ name: "ai_item_created", count: aiItemsCreated }]);
  if (later && lookupIds.length) later(() => lookUpPlaces(db, tripId, lookupIds));
  return response;
}

export const dismissProposal = (
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  proposalId: string,
  body: ai.DismissProposalRequest = {},
  now = new Date(),
): Promise<ai.DismissProposalResponse> =>
  db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    const row = await chatRepo.loadProposalForUpdate(tx, trip.id, proposalId);
    const ops = parseProposalOps(row.ops_json);
    assertCreatorAccess(ops, row.created_by_user_id, actor.userId);
    const target = selectTargetOps(ops, body);
    for (const op of target) op.status = "dismissed";
    const status: ProposalStatus =
      body.opId === undefined && body.opIds === undefined ? "discarded" : nextProposalStatus(ops);
    if (target.length) await bumpTripVersion(tx, trip.id);
    return { proposal: await saveProposal(tx, row.id, ops, now, status) };
  });
