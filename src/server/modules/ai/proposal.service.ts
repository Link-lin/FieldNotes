import "server-only";
import type { Kysely } from "kysely";
import { requireTripEditor } from "@/server/auth/access";
import type { Actor } from "@/server/auth/actor";
import type { Tx } from "@/server/core/db/client";
import type { DB, PlanItemRow, ProposalStatus } from "@/server/core/db/schema";
import { forbidden, HttpError, invalid, notFound } from "@/server/core/http/errors";
import { isUuid } from "@/server/core/http/request";
import type { Later } from "@/server/core/later";
import * as checklistRepo from "@/server/modules/checklist/checklist.repository";
import { MAX_CHECKLIST_ITEMS } from "@/server/modules/checklist/checklist.service";
import * as ideasRepo from "@/server/modules/ideas/ideas.repository";
import { MAX_TRIP_IDEAS } from "@/server/modules/ideas/ideas.service";
import { applyAiPatch, itemInputOf, priceChanged } from "@/server/modules/items/items.ai";
import { itemDto } from "@/server/modules/items/items.mapper";
import * as itemsRepo from "@/server/modules/items/items.repository";
import { canMarkBooked, placeChanged, scheduleErrors, toValues } from "@/server/modules/items/items.rules";
import { ITEM_CAP } from "@/server/modules/items/items.service";
import { autoPin, wantsAutoPin } from "@/server/modules/places/auto-pin.service";
import { matchDestination } from "@/server/modules/places/catalog";
import { applyTimeZoneChange } from "@/server/modules/trips/time-zone.service";
import { pruneStaleExchangeRatesForBudget } from "@/server/modules/trips/exchange-rates.repository";
import { bumpTripVersion, updateTripRow } from "@/server/modules/trips/trips.repository";
import { countUsage } from "@/server/modules/usage/usage.service";
import {
  hasVerifiedBookingEvidence,
  proposedItemToItemInput,
  type ApplyProposalConflict,
  type ApplyProposalRequest,
  type ApplyProposalResponse,
  type DismissProposalRequest,
  type DismissProposalResponse,
  type EmailVerifiedBooking,
  type ProposalOp,
} from "@/shared/ai-chat";
import { flightReadyToBook } from "@/shared/booking";
import { firstPinnableMapUrl } from "@/shared/map-links";
import { PAID_AMOUNT_PATTERN, trimAmount } from "@/shared/money";
import { canManage } from "@/shared/roles";
import { itemInputSchema, toFieldErrors, tripFieldsSchema } from "@/shared/schemas";
import { dateInZone } from "@/shared/time";
import { parseProposalOps, proposalDto, proposalHasEmailEvidence, proposalHasVerifiedEvidence } from "./chat.mapper";
import * as chatRepo from "./chat.repository";

/*
 * Proposal application and dismissal (CHAT-4, CHAT-5).
 * Runs atomically under the trip row lock, enforces owner role for set_trip_details,
 * checks baseVersion on every update/delete so manual edits are never silently overwritten,
 * marks AI items source='ai' with estimate prices, and schedules autoPin after commit.
 */

async function loadOptionalItemForUpdate(tx: Tx, tripId: string, itemId: string): Promise<PlanItemRow | undefined> {
  if (!isUuid(itemId)) return undefined;
  return tx
    .selectFrom("plan_items")
    .selectAll()
    .where("id", "=", itemId)
    .where("trip_id", "=", tripId)
    .forUpdate()
    .executeTakeFirst();
}

function nextProposalStatus(ops: ProposalOp[]): ProposalStatus {
  if (ops.some((op) => op.status === "pending")) return "pending";
  if (ops.some((op) => op.status === "applied")) return "applied";
  return "discarded";
}

export async function applyProposal(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  proposalId: string,
  body: ApplyProposalRequest = {},
  now = new Date(),
  later?: Later,
): Promise<ApplyProposalResponse> {
  const autoPinCandidates: string[] = [];
  let aiItemsCreated = 0;

  const response = await db.transaction().execute(async (tx) => {
    const access = await requireTripEditor(tx, actor, tripId, true);
    let currentTrip = access.trip;
    const proposalRow = await chatRepo.loadProposalForUpdate(tx, currentTrip.id, proposalId);
    const ops = parseProposalOps(proposalRow.ops_json);

    // GMAIL-5, BOOK-7: pending email- or upload-backed proposals belong strictly to their creator.
    if (proposalHasVerifiedEvidence(ops) && proposalRow.created_by_user_id !== actor.userId) {
      throw new HttpError(
        403,
        "forbidden",
        proposalHasEmailEvidence(ops)
          ? "Only the person whose Gmail was scanned can review or apply this email proposal."
          : "Only the person who attached this booking can review or apply this proposal.",
      );
    }

    if (body.opId !== undefined && body.opIds !== undefined) {
      throw invalid([{ path: "opIds", code: "invalid", message: "Specify either opId or opIds, not both." }]);
    }

    let targets: ProposalOp[];
    if (body.opId !== undefined) {
      const found = ops.find((op) => op.opId === body.opId);
      if (!found) throw notFound();
      if (found.status !== "pending") {
        return { proposal: proposalDto(proposalRow), appliedItemIds: [], conflicts: [] };
      }
      targets = [found];
    } else if (body.opIds !== undefined) {
      if (body.override !== undefined) {
        throw invalid([{ path: "opId", code: "invalid", message: "An override requires a single opId." }]);
      }
      const idSet = new Set(body.opIds);
      const matching = ops.filter((op) => idSet.has(op.opId));
      if (matching.length === 0) throw notFound();
      targets = matching.filter((op) => op.status === "pending");
      if (targets.length === 0) {
        return { proposal: proposalDto(proposalRow), appliedItemIds: [], conflicts: [] };
      }
    } else {
      if (body.override !== undefined) {
        throw invalid([{ path: "opId", code: "invalid", message: "An override requires a single opId." }]);
      }
      targets = ops.filter((op) => op.status === "pending");
      if (targets.length === 0) {
        return { proposal: proposalDto(proposalRow), appliedItemIds: [], conflicts: [] };
      }
    }

    // Only trip owners can apply set_trip_details (CHAT-5).
    if (targets.some((op) => op.kind === "set_trip_details") && !canManage(access.role)) {
      throw forbidden();
    }

    // Validate override kind matches the targeted single op before mutating anything.
    const override = body.override;
    if (override !== undefined) {
      const target = targets[0]!;
      if (
        target.kind === "delete_item" ||
        target.kind === "add_checklist_items" ||
        target.kind === "add_ideas" ||
        target.kind === "promote_idea"
      ) {
        throw invalid([
          { path: "override", code: "invalid", message: `Overrides are not supported for ${target.kind}.` },
        ]);
      }
      if (target.kind === "add_item" && (override.patch !== undefined || override.tripDetails !== undefined)) {
        throw invalid([{ path: "override", code: "invalid", message: "Override must provide item for add_item." }]);
      }
      if (target.kind === "update_item" && (override.item !== undefined || override.tripDetails !== undefined)) {
        throw invalid([{ path: "override", code: "invalid", message: "Override must provide patch for update_item." }]);
      }
      if (target.kind === "set_trip_details" && override.tripDetails === undefined) {
        throw invalid([
          { path: "override", code: "invalid", message: "Override must provide tripDetails for set_trip_details." },
        ]);
      }
      if (
        override.emailVerifiedBooking !== undefined &&
        ((target.kind !== "add_item" && target.kind !== "update_item") || !hasVerifiedBookingEvidence(target))
      ) {
        throw invalid([
          {
            path: "override.emailVerifiedBooking",
            code: "invalid",
            message: "Only email- or booking-verified proposals can set Booked or confirmed quote.",
          },
        ]);
      }
      if (
        override.recordPaid === true &&
        ((target.kind !== "add_item" && target.kind !== "update_item") || !hasVerifiedBookingEvidence(target))
      ) {
        throw invalid([
          {
            path: "override.recordPaid",
            code: "invalid",
            message: "Only verified quote proposals can be recorded as paid on apply.",
          },
        ]);
      }
    }

    await itemsRepo.purgeExpired(tx, currentTrip.id);
    let liveCount = await itemsRepo.liveCount(tx, currentTrip.id);

    const appliedItemIds: string[] = [];
    const conflicts: ApplyProposalConflict[] = [];
    let tripUpdated = false;
    let itemsMutated = false;

    // Order execution safely: trip details first (so new time zone applies), deletions before additions/promotions (frees item cap), promotions before adding ideas (frees idea cap).
    const orderedTargets: ProposalOp[] = [
      ...targets.filter((op) => op.kind === "set_trip_details"),
      ...targets.filter((op) => op.kind === "delete_item"),
      ...targets.filter((op) => op.kind === "update_item"),
      ...targets.filter((op) => op.kind === "add_item"),
      ...targets.filter((op) => op.kind === "promote_idea"),
      ...targets.filter((op) => op.kind === "add_ideas"),
      ...targets.filter((op) => op.kind === "add_checklist_items"),
    ];

    for (const op of orderedTargets) {
      if (op.kind === "set_trip_details") {
        const currentBudget =
          currentTrip.budget_amount !== null && currentTrip.budget_currency
            ? { amount: trimAmount(currentTrip.budget_amount), currency: currentTrip.budget_currency }
            : null;
        const currentAtlas =
          currentTrip.atlas_latitude !== null && currentTrip.atlas_longitude !== null && currentTrip.atlas_source
            ? { latitude: Number(currentTrip.atlas_latitude), longitude: Number(currentTrip.atlas_longitude) }
            : null;

        const detailSource = override?.tripDetails ?? op;
        const merged = {
          title: detailSource.title ?? currentTrip.title,
          destination: detailSource.destination ?? currentTrip.destination,
          startDate: detailSource.startDate ?? currentTrip.start_date,
          endDate: detailSource.endDate ?? currentTrip.end_date,
          timeZone: detailSource.timeZone ?? currentTrip.time_zone,
          budget: detailSource.budget !== undefined ? detailSource.budget : currentBudget,
          atlasLocation: currentAtlas,
        };
        const parsed = tripFieldsSchema.safeParse(merged);
        if (!parsed.success) throw invalid(toFieldErrors(parsed.error));

        if (parsed.data.timeZone !== currentTrip.time_zone) {
          await applyTimeZoneChange(tx, currentTrip, parsed.data.timeZone, true, {});
        }

        let lat = currentTrip.atlas_latitude;
        let lon = currentTrip.atlas_longitude;
        let src = currentTrip.atlas_source;
        if (parsed.data.destination !== currentTrip.destination && src !== "owner") {
          const matched = matchDestination(parsed.data.destination);
          [lat, lon, src] = matched
            ? [String(matched.latitude), String(matched.longitude), "catalog"]
            : [null, null, null];
        }

        const prevBudgetCurrency = currentTrip.budget_currency;
        const nextBudgetCurrency = parsed.data.budget?.currency ?? null;
        const updatedTrip = await updateTripRow(tx, currentTrip.id, currentTrip.version, {
          title: parsed.data.title,
          destination: parsed.data.destination,
          start_date: parsed.data.startDate,
          end_date: parsed.data.endDate,
          time_zone: parsed.data.timeZone,
          budget_amount: parsed.data.budget?.amount ?? null,
          budget_currency: nextBudgetCurrency,
          atlas_latitude: lat,
          atlas_longitude: lon,
          atlas_source: src,
        });
        if (!updatedTrip) {
          conflicts.push({ opId: op.opId, message: "Trip details changed elsewhere. Reload and try again." });
          continue;
        }
        if (nextBudgetCurrency !== prevBudgetCurrency) {
          await pruneStaleExchangeRatesForBudget(tx, currentTrip.id, nextBudgetCurrency);
        }
        currentTrip = { ...updatedTrip, owner_name: currentTrip.owner_name };
        if (override?.tripDetails) {
          if (override.tripDetails.title !== undefined) op.title = override.tripDetails.title;
          else delete op.title;
          if (override.tripDetails.destination !== undefined) op.destination = override.tripDetails.destination;
          else delete op.destination;
          if (override.tripDetails.startDate !== undefined) op.startDate = override.tripDetails.startDate;
          else delete op.startDate;
          if (override.tripDetails.endDate !== undefined) op.endDate = override.tripDetails.endDate;
          else delete op.endDate;
          if (override.tripDetails.timeZone !== undefined) op.timeZone = override.tripDetails.timeZone;
          else delete op.timeZone;
          if (override.tripDetails.budget !== undefined) op.budget = override.tripDetails.budget;
          else delete op.budget;
        }
        op.status = "applied";
        tripUpdated = true;
        continue;
      }

      if (op.kind === "delete_item") {
        const row = await loadOptionalItemForUpdate(tx, currentTrip.id, op.itemId);
        if (!row || row.deleted_at !== null) {
          op.status = "dismissed";
          conflicts.push({
            opId: op.opId,
            message: `"${op.itemTitle}" was already deleted since this proposal was created.`,
          });
          continue;
        }
        if (row.version !== op.baseVersion) {
          conflicts.push({
            opId: op.opId,
            message: `"${op.itemTitle}" was edited since this proposal was created.`,
          });
          continue;
        }
        await itemsRepo.softDelete(tx, row.id);
        liveCount = Math.max(0, liveCount - 1);
        appliedItemIds.push(row.id);
        op.status = "applied";
        itemsMutated = true;
        continue;
      }

      if (op.kind === "update_item") {
        const row = await loadOptionalItemForUpdate(tx, currentTrip.id, op.itemId);
        if (!row || row.deleted_at !== null) {
          op.status = "dismissed";
          conflicts.push({
            opId: op.opId,
            message: `"${op.itemTitle}" was deleted since this proposal was created.`,
          });
          continue;
        }
        if (row.version !== op.baseVersion) {
          conflicts.push({
            opId: op.opId,
            message: `"${op.itemTitle}" was edited since this proposal was created.`,
          });
          continue;
        }
        const today = dateInZone(currentTrip.time_zone, now.getTime());
        const beforeDto = itemDto(row, currentTrip.time_zone, today);
        const effectivePatch = override?.patch ?? op.patch;
        const hasVerified = hasVerifiedBookingEvidence(op);
        const verifiedBooking: EmailVerifiedBooking | undefined = hasVerified
          ? override?.emailVerifiedBooking !== undefined
            ? override.emailVerifiedBooking
            : op.emailVerifiedBooking
          : undefined;
        const applied = applyAiPatch(beforeDto, effectivePatch, verifiedBooking);
        if ("errors" in applied) {
          if (override?.patch) throw invalid(applied.errors);
          conflicts.push({
            opId: op.opId,
            message: applied.errors[0]?.message ?? `"${op.itemTitle}" can no longer be updated with this proposal.`,
          });
          continue;
        }
        const parsed = itemInputSchema.safeParse(applied.input);
        if (!parsed.success) {
          const errs = toFieldErrors(parsed.error);
          if (override?.patch) throw invalid(errs);
          conflicts.push({
            opId: op.opId,
            message: errs[0]?.message ?? `"${op.itemTitle}" has invalid fields.`,
          });
          continue;
        }
        const schedErrs = scheduleErrors(parsed.data, currentTrip.time_zone);
        if (schedErrs.length) {
          if (override?.patch) throw invalid(schedErrs);
          conflicts.push({ opId: op.opId, message: schedErrs[0]!.message });
          continue;
        }
        const confirmQuote = Boolean(hasVerified && verifiedBooking?.priceLabel === "quote");
        const values = toValues(parsed.data, row, confirmQuote);
        if ("path" in values) {
          if (override?.patch) throw invalid([values]);
          conflicts.push({ opId: op.opId, message: values.message });
          continue;
        }
        if (
          values.booking_status === "booked" &&
          !canMarkBooked({
            type: values.type,
            departure_airport_code: values.departure_airport_code ?? null,
            departure_local_datetime: values.departure_local_datetime ?? null,
            departure_time_zone: values.departure_time_zone ?? null,
            arrival_airport_code: values.arrival_airport_code ?? null,
            arrival_local_datetime: values.arrival_local_datetime ?? null,
            arrival_time_zone: values.arrival_time_zone ?? null,
          })
        ) {
          const err = {
            path: "bookingStatus",
            code: "flight_incomplete",
            message: "Add departure and arrival airports, local times, and time zones before marking a flight Booked.",
          };
          if (override?.patch) throw invalid([err]);
          conflicts.push({ opId: op.opId, message: err.message });
          continue;
        }
        if (confirmQuote && parsed.data.plannedPrice) {
          values.price_source = "owner";
        } else if (priceChanged(beforeDto.plannedPrice, parsed.data.plannedPrice)) {
          values.price_source = "ai";
        }
        if (override?.recordPaid === true) {
          if (row.paid_amount !== null) {
            throw invalid([
              {
                path: "override.recordPaid",
                code: "invalid",
                message: "This item already has a recorded payment.",
              },
            ]);
          }
          if (effectivePatch.plannedPrice === null || effectivePatch.plannedPrice === undefined) {
            throw invalid([
              {
                path: "override.recordPaid",
                code: "invalid",
                message: "Recording as paid requires a confirmed quote price in the email proposal.",
              },
            ]);
          }
          if (!confirmQuote || !parsed.data.plannedPrice) {
            throw invalid([
              {
                path: "override.recordPaid",
                code: "invalid",
                message: "Only email-verified quote proposals with a planned price can be recorded as paid on apply.",
              },
            ]);
          }
          const paidAmt = trimAmount(parsed.data.plannedPrice.amount);
          if (!PAID_AMOUNT_PATTERN.test(paidAmt)) {
            throw invalid([
              {
                path: "override.recordPaid",
                code: "invalid",
                message: "Paid amount must have at most 12 integer digits and 2 decimal places.",
              },
            ]);
          }
          values.paid_amount = paidAmt;
          values.paid_currency = parsed.data.plannedPrice.currency;
          values.paid_date = today;
        }
        if (hasVerified && row.source === "ai") {
          values.reviewed_at = now;
        } else if (
          row.source === "ai" &&
          row.reviewed_at !== null &&
          JSON.stringify(parsed.data) !== JSON.stringify(itemInputSchema.parse(itemInputOf(beforeDto)))
        ) {
          values.reviewed_at = null;
        }
        const updated = await itemsRepo.updateItemRow(tx, row.id, row.version, values);
        if (!updated) {
          conflicts.push({
            opId: op.opId,
            message: `"${op.itemTitle}" was edited since this proposal was created.`,
          });
          continue;
        }
        const afterDto = itemDto(updated, currentTrip.time_zone, today);
        if (placeChanged(parsed.data, row) && wantsAutoPin(afterDto)) {
          autoPinCandidates.push(updated.id);
        }
        appliedItemIds.push(updated.id);
        if (override?.patch) op.patch = override.patch;
        if (override?.emailVerifiedBooking !== undefined && hasVerified) {
          if (
            override.emailVerifiedBooking.bookingStatus !== undefined ||
            override.emailVerifiedBooking.priceLabel !== undefined ||
            override.emailVerifiedBooking.confirmationRef !== undefined
          ) {
            op.emailVerifiedBooking = override.emailVerifiedBooking;
          } else {
            delete op.emailVerifiedBooking;
          }
        }
        op.status = "applied";
        itemsMutated = true;
        continue;
      }

      if (op.kind === "add_item") {
        if (liveCount >= ITEM_CAP) {
          throw new HttpError(409, "item_cap", `A trip can have at most ${ITEM_CAP} events.`);
        }
        const effectiveItem = override?.item ?? op.item;
        const hasVerified = hasVerifiedBookingEvidence(op);
        const verifiedBooking: EmailVerifiedBooking | undefined = hasVerified
          ? override?.emailVerifiedBooking !== undefined
            ? override.emailVerifiedBooking
            : op.emailVerifiedBooking
          : undefined;
        if (
          verifiedBooking?.bookingStatus === "booked" &&
          effectiveItem.type === "flight" &&
          !flightReadyToBook(effectiveItem)
        ) {
          throw invalid([
            {
              path: "bookingStatus",
              code: "flight_incomplete",
              message:
                "Add departure and arrival airports, local times, and time zones before marking a flight Booked.",
            },
          ]);
        }
        if (verifiedBooking?.priceLabel === "quote" && !effectiveItem.plannedPrice) {
          throw invalid([
            { path: "plannedPrice", code: "invalid", message: "A confirmed quote requires a planned price." },
          ]);
        }
        const input = proposedItemToItemInput(effectiveItem, verifiedBooking);
        const parsed = itemInputSchema.safeParse(input);
        if (!parsed.success) throw invalid(toFieldErrors(parsed.error));
        const schedErrs = scheduleErrors(parsed.data, currentTrip.time_zone);
        if (schedErrs.length) throw invalid(schedErrs);
        const confirmQuote = Boolean(hasVerified && verifiedBooking?.priceLabel === "quote");
        const values = toValues(parsed.data, null, confirmQuote);
        if ("path" in values) throw invalid([values]);
        if (
          values.booking_status === "booked" &&
          !canMarkBooked({
            type: values.type,
            departure_airport_code: values.departure_airport_code ?? null,
            departure_local_datetime: values.departure_local_datetime ?? null,
            departure_time_zone: values.departure_time_zone ?? null,
            arrival_airport_code: values.arrival_airport_code ?? null,
            arrival_local_datetime: values.arrival_local_datetime ?? null,
            arrival_time_zone: values.arrival_time_zone ?? null,
          })
        ) {
          throw invalid([
            {
              path: "bookingStatus",
              code: "flight_incomplete",
              message:
                "Add departure and arrival airports, local times, and time zones before marking a flight Booked.",
            },
          ]);
        }
        const today = dateInZone(currentTrip.time_zone, now.getTime());
        if (parsed.data.plannedPrice) {
          values.price_source = confirmQuote ? "owner" : "ai";
        }
        if (override?.recordPaid === true) {
          if (!confirmQuote || !parsed.data.plannedPrice) {
            throw invalid([
              {
                path: "override.recordPaid",
                code: "invalid",
                message: "Only email-verified quote proposals with a planned price can be recorded as paid on apply.",
              },
            ]);
          }
          const paidAmt = trimAmount(parsed.data.plannedPrice.amount);
          if (!PAID_AMOUNT_PATTERN.test(paidAmt)) {
            throw invalid([
              {
                path: "override.recordPaid",
                code: "invalid",
                message: "Paid amount must have at most 12 integer digits and 2 decimal places.",
              },
            ]);
          }
          values.paid_amount = paidAmt;
          values.paid_currency = parsed.data.plannedPrice.currency;
          values.paid_date = today;
        }
        if (hasVerified) {
          values.reviewed_at = now;
        }

        const inserted = await itemsRepo.insertItem(tx, currentTrip.id, "ai", values);
        liveCount += 1;
        aiItemsCreated += 1;
        appliedItemIds.push(inserted.id);
        if (wantsAutoPin(itemDto(inserted, currentTrip.time_zone, today))) {
          autoPinCandidates.push(inserted.id);
        }
        if (override?.item) op.item = override.item;
        if (override?.emailVerifiedBooking !== undefined && hasVerified) {
          if (
            override.emailVerifiedBooking.bookingStatus !== undefined ||
            override.emailVerifiedBooking.priceLabel !== undefined ||
            override.emailVerifiedBooking.confirmationRef !== undefined
          ) {
            op.emailVerifiedBooking = override.emailVerifiedBooking;
          } else {
            delete op.emailVerifiedBooking;
          }
        }
        op.status = "applied";
        itemsMutated = true;
        continue;
      }

      if (op.kind === "promote_idea") {
        const idea = await ideasRepo.loadOptionalIdeaForUpdate(tx, currentTrip.id, op.ideaId);
        if (!idea) {
          op.status = "dismissed";
          conflicts.push({
            opId: op.opId,
            message: `"${op.ideaTitle}" was already removed or promoted since this proposal was created.`,
          });
          continue;
        }
        if (liveCount >= ITEM_CAP) {
          throw new HttpError(409, "item_cap", `A trip can have at most ${ITEM_CAP} events.`);
        }
        const localDate = op.localDate ?? null;
        const localTime = localDate ? (op.localTime ?? null) : null;
        const links = idea.links ?? [];
        const candidate = {
          type: idea.type,
          title: idea.title,
          location: idea.location,
          notes: idea.notes,
          links,
          mapUrl: firstPinnableMapUrl(links),
          // AI-staged promote_idea can never set `booked` (CHAT-5, IDEA-2).
          bookingStatus: op.bookingStatus,
          bookingDueDate: null,
          plannedPrice:
            idea.estimated_amount !== null && idea.estimated_currency
              ? {
                  amount: trimAmount(idea.estimated_amount),
                  currency: idea.estimated_currency,
                  label: "estimate" as const,
                }
              : null,
          paidPrice: null,
          confirmationRef: null,
          localDate,
          localTime,
          timeZone: null,
          timeDisambiguation: null,
          durationMinutes: op.durationMinutes ?? null,
        };
        const parsed = itemInputSchema.safeParse(candidate);
        if (!parsed.success) {
          conflicts.push({
            opId: op.opId,
            message: toFieldErrors(parsed.error)[0]?.message ?? `"${op.ideaTitle}" has invalid fields.`,
          });
          continue;
        }
        const schedErrs = scheduleErrors(parsed.data, currentTrip.time_zone);
        if (schedErrs.length) {
          conflicts.push({ opId: op.opId, message: schedErrs[0]!.message });
          continue;
        }
        const values = toValues(parsed.data, null);
        if ("path" in values) {
          conflicts.push({ opId: op.opId, message: values.message });
          continue;
        }
        if (parsed.data.plannedPrice) {
          values.price_source = idea.source === "ai" ? "ai" : "owner";
        }
        const inserted = await itemsRepo.insertItem(tx, currentTrip.id, idea.source, values);
        await ideasRepo.deleteIdeaRow(tx, currentTrip.id, idea.id);
        liveCount += 1;
        if (idea.source === "ai") aiItemsCreated += 1;
        appliedItemIds.push(inserted.id);
        const today = dateInZone(currentTrip.time_zone, now.getTime());
        if (wantsAutoPin(itemDto(inserted, currentTrip.time_zone, today))) {
          autoPinCandidates.push(inserted.id);
        }
        op.status = "applied";
        itemsMutated = true;
        continue;
      }

      if (op.kind === "add_ideas") {
        const existingIdeaCount = await ideasRepo.countIdeas(tx, currentTrip.id);
        if (existingIdeaCount + op.items.length > MAX_TRIP_IDEAS) {
          throw invalid([
            {
              path: "ops",
              code: "ideas_cap",
              message: `A trip can have at most ${MAX_TRIP_IDEAS} saved ideas.`,
            },
          ]);
        }
        await ideasRepo.insertIdeas(
          tx,
          currentTrip.id,
          op.items.map((item) => ({
            type: item.type,
            title: item.title,
            location: item.location,
            notes: item.notes,
            links: [],
            estimated_amount: item.estimatedPrice?.amount ?? null,
            estimated_currency: item.estimatedPrice?.currency ?? null,
            source: "ai" as const,
          })),
        );
        op.status = "applied";
        itemsMutated = true;
        continue;
      }

      if (op.kind === "add_checklist_items") {
        const existingRows = await checklistRepo.listChecklistItems(tx, currentTrip.id);
        const seen = new Set(existingRows.map((r) => `${r.category}\u0000${r.label.trim().toLowerCase()}`));
        const unique = op.items.filter((item) => {
          const key = `${item.category}\u0000${item.label.trim().toLowerCase()}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        if (existingRows.length + unique.length > MAX_CHECKLIST_ITEMS) {
          throw invalid([
            {
              path: "ops",
              code: "checklist_cap",
              message: `A trip can have at most ${MAX_CHECKLIST_ITEMS} checklist items.`,
            },
          ]);
        }
        if (unique.length > 0) {
          const baseOrder = (await checklistRepo.maxChecklistSortOrder(tx, currentTrip.id)) + 1;
          await checklistRepo.insertChecklistItems(
            tx,
            currentTrip.id,
            unique.map((item, idx) => ({
              category: item.category,
              label: item.label,
              note: item.note,
              source: "ai" as const,
              sort_order: baseOrder + idx,
            })),
          );
          itemsMutated = true;
        }
        op.status = "applied";
      }
    }

    if (itemsMutated && !tripUpdated) {
      await bumpTripVersion(tx, currentTrip.id);
    }

    const status = nextProposalStatus(ops);
    const updatedProposal = await chatRepo.updateProposal(tx, proposalRow.id, {
      ops,
      status,
      resolvedAt: status === "pending" ? null : now,
    });

    return {
      proposal: proposalDto(updatedProposal),
      appliedItemIds,
      conflicts,
    };
  });

  if (aiItemsCreated > 0) {
    await countUsage(db, [{ name: "ai_item_created", count: aiItemsCreated }]);
  }
  if (later && autoPinCandidates.length > 0) {
    later(async () => void (await autoPin(db, tripId, autoPinCandidates)));
  }

  return response;
}

export async function dismissProposal(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  proposalId: string,
  body: DismissProposalRequest = {},
  now = new Date(),
): Promise<DismissProposalResponse> {
  return db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    const proposalRow = await chatRepo.loadProposalForUpdate(tx, trip.id, proposalId);
    const ops = parseProposalOps(proposalRow.ops_json);

    // GMAIL-5, BOOK-7: pending email- or upload-backed proposals belong strictly to their creator.
    if (proposalHasVerifiedEvidence(ops) && proposalRow.created_by_user_id !== actor.userId) {
      throw new HttpError(
        403,
        "forbidden",
        proposalHasEmailEvidence(ops)
          ? "Only the person whose Gmail was scanned can review or apply this email proposal."
          : "Only the person who attached this booking can review or apply this proposal.",
      );
    }

    if (body.opId !== undefined && body.opIds !== undefined) {
      throw invalid([{ path: "opIds", code: "invalid", message: "Specify either opId or opIds, not both." }]);
    }

    let status: ProposalStatus;
    let changed = false;
    if (body.opId !== undefined) {
      const found = ops.find((op) => op.opId === body.opId);
      if (!found) throw notFound();
      if (found.status === "pending") {
        found.status = "dismissed";
        changed = true;
      }
      status = nextProposalStatus(ops);
    } else if (body.opIds !== undefined) {
      const idSet = new Set(body.opIds);
      const matching = ops.filter((op) => idSet.has(op.opId));
      if (matching.length === 0) throw notFound();
      for (const op of matching) {
        if (op.status === "pending") {
          op.status = "dismissed";
          changed = true;
        }
      }
      status = nextProposalStatus(ops);
    } else {
      for (const op of ops) {
        if (op.status === "pending") {
          op.status = "dismissed";
          changed = true;
        }
      }
      status = "discarded";
    }

    if (changed) {
      await bumpTripVersion(tx, trip.id);
    }

    const updated = await chatRepo.updateProposal(tx, proposalRow.id, {
      ops,
      status,
      resolvedAt: status === "pending" ? null : now,
    });

    return { proposal: proposalDto(updated) };
  });
}
