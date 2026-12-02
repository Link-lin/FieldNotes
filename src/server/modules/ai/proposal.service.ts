import "server-only";
import type { Kysely } from "kysely";
import { requireTripEditor } from "@/server/auth/access";
import type { Actor } from "@/server/auth/actor";
import type { Tx } from "@/server/core/db/client";
import type { DB, PlanItemRow, ProposalStatus } from "@/server/core/db/schema";
import { forbidden, HttpError, invalid, notFound } from "@/server/core/http/errors";
import { isUuid } from "@/server/core/http/request";
import type { Later } from "@/server/core/later";
import { applyAiPatch, itemInputOf, priceChanged } from "@/server/modules/items/items.ai";
import { itemDto } from "@/server/modules/items/items.mapper";
import * as itemsRepo from "@/server/modules/items/items.repository";
import { placeChanged, scheduleErrors, toValues } from "@/server/modules/items/items.rules";
import { ITEM_CAP } from "@/server/modules/items/items.service";
import { autoPin, wantsAutoPin } from "@/server/modules/places/auto-pin.service";
import { matchDestination } from "@/server/modules/places/catalog";
import { applyTimeZoneChange } from "@/server/modules/trips/time-zone.service";
import { bumpTripVersion, updateTripRow } from "@/server/modules/trips/trips.repository";
import { countUsage } from "@/server/modules/usage/usage.service";
import {
  proposedItemToItemInput,
  type ApplyProposalConflict,
  type ApplyProposalRequest,
  type ApplyProposalResponse,
  type DismissProposalRequest,
  type DismissProposalResponse,
  type ProposalOp,
} from "@/shared/ai-chat";
import { trimAmount } from "@/shared/money";
import { canManage } from "@/shared/roles";
import { itemInputSchema, toFieldErrors, tripFieldsSchema } from "@/shared/schemas";
import { dateInZone } from "@/shared/time";
import { parseProposalOps, proposalDto } from "./chat.mapper";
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

    let targets: ProposalOp[];
    if (body.opId !== undefined) {
      const found = ops.find((op) => op.opId === body.opId);
      if (!found) throw notFound();
      if (found.status !== "pending") {
        return { proposal: proposalDto(proposalRow), appliedItemIds: [], conflicts: [] };
      }
      targets = [found];
    } else {
      targets = ops.filter((op) => op.status === "pending");
      if (targets.length === 0) {
        return { proposal: proposalDto(proposalRow), appliedItemIds: [], conflicts: [] };
      }
    }

    // Only trip owners can apply set_trip_details (CHAT-5).
    if (targets.some((op) => op.kind === "set_trip_details") && !canManage(access.role)) {
      throw forbidden();
    }

    await itemsRepo.purgeExpired(tx, currentTrip.id);
    let liveCount = await itemsRepo.liveCount(tx, currentTrip.id);

    const appliedItemIds: string[] = [];
    const conflicts: ApplyProposalConflict[] = [];
    let tripUpdated = false;
    let itemsMutated = false;

    // Order execution safely: trip details first (so new time zone applies), deletions before additions (frees item cap).
    const orderedTargets: ProposalOp[] = [
      ...targets.filter((op) => op.kind === "set_trip_details"),
      ...targets.filter((op) => op.kind === "delete_item"),
      ...targets.filter((op) => op.kind === "update_item"),
      ...targets.filter((op) => op.kind === "add_item"),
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

        const merged = {
          title: op.title ?? currentTrip.title,
          destination: op.destination ?? currentTrip.destination,
          startDate: op.startDate ?? currentTrip.start_date,
          endDate: op.endDate ?? currentTrip.end_date,
          timeZone: op.timeZone ?? currentTrip.time_zone,
          budget: op.budget !== undefined ? op.budget : currentBudget,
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

        const updatedTrip = await updateTripRow(tx, currentTrip.id, currentTrip.version, {
          title: parsed.data.title,
          destination: parsed.data.destination,
          start_date: parsed.data.startDate,
          end_date: parsed.data.endDate,
          time_zone: parsed.data.timeZone,
          budget_amount: parsed.data.budget?.amount ?? null,
          budget_currency: parsed.data.budget?.currency ?? null,
          atlas_latitude: lat,
          atlas_longitude: lon,
          atlas_source: src,
        });
        if (!updatedTrip) {
          conflicts.push({ opId: op.opId, message: "Trip details changed elsewhere. Reload and try again." });
          continue;
        }
        currentTrip = { ...updatedTrip, owner_name: currentTrip.owner_name };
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
        const applied = applyAiPatch(beforeDto, op.patch);
        if ("errors" in applied) {
          conflicts.push({
            opId: op.opId,
            message: applied.errors[0]?.message ?? `"${op.itemTitle}" can no longer be updated with this proposal.`,
          });
          continue;
        }
        const parsed = itemInputSchema.safeParse(applied.input);
        if (!parsed.success) {
          conflicts.push({
            opId: op.opId,
            message: toFieldErrors(parsed.error)[0]?.message ?? `"${op.itemTitle}" has invalid fields.`,
          });
          continue;
        }
        const schedErrs = scheduleErrors(parsed.data, currentTrip.time_zone);
        if (schedErrs.length) {
          conflicts.push({ opId: op.opId, message: schedErrs[0]!.message });
          continue;
        }
        const values = toValues(parsed.data, row);
        if ("path" in values) {
          conflicts.push({ opId: op.opId, message: values.message });
          continue;
        }
        if (priceChanged(beforeDto.plannedPrice, parsed.data.plannedPrice)) {
          values.price_source = "ai";
        }
        if (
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
        op.status = "applied";
        itemsMutated = true;
        continue;
      }

      if (op.kind === "add_item") {
        if (liveCount >= ITEM_CAP) {
          throw new HttpError(409, "item_cap", `A trip can have at most ${ITEM_CAP} events.`);
        }
        const input = proposedItemToItemInput(op.item);
        const parsed = itemInputSchema.safeParse(input);
        if (!parsed.success) throw invalid(toFieldErrors(parsed.error));
        const schedErrs = scheduleErrors(parsed.data, currentTrip.time_zone);
        if (schedErrs.length) throw invalid(schedErrs);
        const values = toValues(parsed.data, null);
        if ("path" in values) throw invalid([values]);
        if (parsed.data.plannedPrice) values.price_source = "ai";

        const inserted = await itemsRepo.insertItem(tx, currentTrip.id, "ai", values);
        liveCount += 1;
        aiItemsCreated += 1;
        appliedItemIds.push(inserted.id);
        const today = dateInZone(currentTrip.time_zone, now.getTime());
        if (wantsAutoPin(itemDto(inserted, currentTrip.time_zone, today))) {
          autoPinCandidates.push(inserted.id);
        }
        op.status = "applied";
        itemsMutated = true;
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

    let status: ProposalStatus;
    if (body.opId !== undefined) {
      const found = ops.find((op) => op.opId === body.opId);
      if (!found) throw notFound();
      if (found.status === "pending") {
        found.status = "dismissed";
      }
      status = nextProposalStatus(ops);
    } else {
      for (const op of ops) {
        if (op.status === "pending") op.status = "dismissed";
      }
      status = "discarded";
    }

    const updated = await chatRepo.updateProposal(tx, proposalRow.id, {
      ops,
      status,
      resolvedAt: status === "pending" ? null : now,
    });

    return { proposal: proposalDto(updated) };
  });
}
