import "server-only";
import type { Kysely } from "kysely";
import type { Tx } from "@/server/core/db/client";
import type { DB, PlanItemRow, TripRow } from "@/server/core/db/schema";
import { conflict, fieldConflict, HttpError, invalid } from "@/server/core/http/errors";
import type { Actor } from "@/server/auth/actor";
import { requireTripEditor, requireTripRead } from "@/server/auth/access";
import { validatePaidByUserId } from "@/server/modules/trips/expenses.service";
import { bumpTripVersion } from "@/server/modules/trips/trips.repository";
import type { PlanItemDTO } from "@/shared/dto";
import { mergeItemFields } from "@/shared/fields";
import { PAID_AMOUNT_PATTERN, trimAmount } from "@/shared/money";
import {
  itemInputSchema,
  toFieldErrors,
  type ItemBookingInput,
  type ItemFieldsPatch,
  type ItemInput,
  type ItemReview,
} from "@/shared/schemas";
import { dateInZone, resolveLocal } from "@/shared/time";
import { itemDto } from "./items.mapper";
import * as repo from "./items.repository";
import { canMarkBooked, contentChanged, placeChanged, scheduleErrors, toValues } from "./items.rules";
import type { Later } from "@/server/core/later";
import { autoPin, wantsAutoPin } from "@/server/modules/places/auto-pin.service";
import { applyAiPatch, itemInputOf, priceChanged, type AiItemPatch } from "./items.ai";
import { countUsage } from "@/server/modules/usage/usage.service";
import type { UsageEvent } from "@/server/modules/usage/usage.rules";

export const ITEM_CAP = 250;
export const RESTORE_WINDOW_MS = 10 * 60 * 1000;

/*
 * Plan item actions (TRIP-8, TRIP-9, PLAN-3). Each runs in one transaction that locks the trip,
 * checks the owner, purges expired deletions and bumps the trip version.
 */

const dto = (row: PlanItemRow, zone: string, now: Date): PlanItemDTO =>
  itemDto(row, zone, dateInZone(zone, now.getTime()));
const capError = () => new HttpError(409, "item_cap", `A trip can have at most ${ITEM_CAP} events.`);
const restoreExpired = () =>
  new HttpError(410, "restore_expired", "This event was deleted more than 10 minutes ago and can't be restored.");

export async function createItem(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  input: ItemInput,
  now = new Date(),
  later?: Later,
): Promise<PlanItemDTO> {
  const created = await db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    await repo.purgeExpired(tx, trip.id);
    if ((await repo.liveCount(tx, trip.id)) >= ITEM_CAP) throw capError();
    const errs = scheduleErrors(input, trip.time_zone);
    if (errs.length) throw invalid(errs);
    if (input.paidPrice?.paidByUserId) {
      await validatePaidByUserId(tx, trip.id, input.paidPrice.paidByUserId, "paidPrice.paidByUserId");
    }
    const values = toValues(input, null);
    if ("path" in values) throw invalid([values]);
    const row = await repo.insertItem(tx, trip.id, "manual", values);
    await bumpTripVersion(tx, trip.id);
    return dto(row, trip.time_zone, now);
  });
  await countUsage(db, [{ name: "manual_item_created" }, ...bookingUsage(null, created)]);
  // MAP-2: a place name without a map link is looked up, and pinned on a clear match, after the response.
  if (later && wantsAutoPin(created)) later(async () => void (await autoPin(db, tripId, [created.id])));
  return created;
}

/** Pilot measures for a saved item: a new or changed book-by date, and a move to Booked. */
function bookingUsage(
  before: { booking_due_date: string | null; booking_status: string } | null,
  after: PlanItemDTO,
): UsageEvent[] {
  const events: UsageEvent[] = [];
  if (after.bookingDueDate && after.bookingDueDate !== before?.booking_due_date) events.push({ name: "due_date_set" });
  if (after.bookingStatus === "booked" && before?.booking_status !== "booked") events.push({ name: "item_booked" });
  return events;
}

export async function updateItem(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  itemId: string,
  body: { item: ItemInput; expectedVersion: number; confirmTypeChange?: boolean; confirmPrice?: boolean },
  now = new Date(),
  later?: Later,
): Promise<PlanItemDTO> {
  let before: PlanItemRow | null = null;
  let usage: UsageEvent[] = [];
  const saved = await db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    await repo.purgeExpired(tx, trip.id);
    const current = await repo.loadItemForUpdate(tx, trip.id, itemId);
    if (current.version !== body.expectedVersion) throw conflict();
    before = current;
    const written = await writeItem(tx, trip, current, body.item, body, now);
    usage = written.usage;
    return written.item;
  });
  await afterEdit(db, tripId, before, body.item, saved, usage, later);
  return saved;
}

/**
 * TRIP-10: change some of an event's fields from its view. Each changed field must still hold the value it had when the
 * edit began; a newer version of the event that left them alone is no clash. The merged event passes the same checks as
 * a full edit (schema, schedule, the flight-type confirmation, price and map rules) and counts the same.
 */
export async function updateItemFields(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  itemId: string,
  body: ItemFieldsPatch,
  now = new Date(),
  later?: Later,
): Promise<PlanItemDTO> {
  let before: PlanItemRow | null = null;
  let input: ItemInput | null = null;
  let usage: UsageEvent[] = [];
  const saved = await db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    await repo.purgeExpired(tx, trip.id);
    const current = await repo.loadItemForUpdate(tx, trip.id, itemId);
    const { merged, conflicts } = mergeItemFields(
      itemInputOf(dto(current, trip.time_zone, now)),
      body.changes,
      body.base,
    );
    if (conflicts.length) throw fieldConflict(conflicts);
    const parsed = itemInputSchema.safeParse(merged);
    if (!parsed.success) throw invalid(toFieldErrors(parsed.error));
    before = current;
    input = parsed.data;
    const written = await writeItem(tx, trip, current, parsed.data, body, now);
    usage = written.usage;
    return written.item;
  });
  await afterEdit(db, tripId, before, input!, saved, usage, later);
  return saved;
}

/** The checks and write a person's edit shares, full or field-level, with the AI item counts it earns. */
async function writeItem(
  tx: Tx,
  trip: TripRow,
  current: PlanItemRow,
  input: ItemInput,
  opts: { confirmTypeChange?: boolean; confirmPrice?: boolean },
  now: Date,
): Promise<{ item: PlanItemDTO; usage: UsageEvent[] }> {
  const crossesFlight = (current.type === "flight") !== (input.type === "flight");
  if (crossesFlight && !opts.confirmTypeChange) {
    throw new HttpError(
      409,
      "type_change_confirmation_required",
      "Changing to or from a flight clears the schedule fields. Confirm to continue.",
    );
  }
  const errs = scheduleErrors(input, trip.time_zone);
  if (errs.length) throw invalid(errs);
  const nextPaidBy = input.paidPrice?.paidByUserId ?? null;
  if (nextPaidBy !== null && nextPaidBy !== current.paid_by_user_id) {
    await validatePaidByUserId(tx, trip.id, nextPaidBy, "paidPrice.paidByUserId");
  }
  const values = toValues(input, current, opts.confirmPrice === true);
  if ("path" in values) throw invalid([values]);
  const row = await repo.updateItemRow(tx, current.id, current.version, values);
  if (!row) throw conflict();
  const usage = await recordAiEdit(tx, current, row, now);
  await bumpTripVersion(tx, trip.id);
  return { item: dto(row, trip.time_zone, now), usage };
}

/** An AI item the pilot counts: from an import or a connected chat, not a copy a person made of one. */
const countedAiItem = (row: PlanItemRow) => row.source === "ai" && !row.is_copy;

/**
 * A person's save to a counted AI item, inside its transaction: every save that changes what the item says counts, and
 * the first one per item counts once more and is recorded. A save that changes nothing (a title re-trimmed) counts nothing.
 */
async function recordAiEdit(tx: Tx, before: PlanItemRow, after: PlanItemRow, now: Date): Promise<UsageEvent[]> {
  if (!countedAiItem(before) || !contentChanged(before, after)) return [];
  if (before.person_edited_at !== null) return [{ name: "ai_item_edited" }];
  await repo.markPersonEdited(tx, after.id, now);
  return [{ name: "ai_item_edited" }, { name: "ai_item_first_edited" }];
}

/** After a person's edit: its pilot counts, and a new place name looked up for a pin (MAP-2). */
async function afterEdit(
  db: Kysely<DB>,
  tripId: string,
  prior: PlanItemRow | null,
  input: ItemInput,
  saved: PlanItemDTO,
  usage: UsageEvent[],
  later?: Later,
) {
  await countUsage(db, [...usage, ...bookingUsage(prior, saved)]);
  // Only a new place name is looked up: a pin the person removed on purpose doesn't come back on the next save.
  if (later && placeChanged(input, prior) && wantsAutoPin(saved))
    later(async () => void (await autoPin(db, tripId, [saved.id])));
}

/** TRIP-10: save an event's notes from its side panel. Same owner, version and trip-version rules as a full edit. */
export async function updateItemNotes(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  itemId: string,
  body: { notes: string | null; expectedVersion: number; baseNotes?: string | null },
  now = new Date(),
): Promise<PlanItemDTO> {
  let usage: UsageEvent[] = [];
  const saved = await db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    await repo.purgeExpired(tx, trip.id);
    const current = await repo.loadItemForUpdate(tx, trip.id, itemId);
    // Only the notes are written, so a newer version is no clash when its notes are still the ones this edit started from
    // (a connected chat moved the event meanwhile, TRIP-11). Notes changed elsewhere are.
    const sameNotes = body.baseNotes !== undefined && (current.notes ?? "") === (body.baseNotes ?? "").trim();
    if (current.version !== body.expectedVersion && !sameNotes) throw conflict();
    const notes = body.notes?.trim() || null;
    const row = await repo.updateNotes(tx, current.id, current.version, notes);
    if (!row) throw conflict();
    usage = await recordAiEdit(tx, current, row, now);
    await bumpTripVersion(tx, trip.id);
    return dto(row, trip.time_zone, now);
  });
  await countUsage(db, usage);
  return saved;
}

/**
 * BOOK-3, BOOK-4, BOOK-8: from a booking list, mark an event Booked (which clears its book-by date
 * and can atomically confirm confirmation #, quote price, and paid status), restore via Undo, or set/
 * change/clear the book-by date. A flight can be Booked only with its FLIGHT-2 fields.
 */
export async function updateItemBooking(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  itemId: string,
  body: ItemBookingInput,
  now = new Date(),
): Promise<PlanItemDTO> {
  let before: PlanItemRow | null = null;
  const saved = await db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    await repo.purgeExpired(tx, trip.id);
    const current = await repo.loadItemForUpdate(tx, trip.id, itemId);
    if (current.version !== body.expectedVersion) throw conflict();
    if (body.bookingStatus === "booked" && !canMarkBooked(current)) {
      throw invalid([
        {
          path: "bookingStatus",
          code: "flight_incomplete",
          message: "Add both airports, their local times and time zones before marking this flight booked.",
        },
      ]);
    }

    const extra: repo.BookingUpdateExtra = {};
    const today = dateInZone(trip.time_zone, now.getTime());

    if (body.bookingStatus === "booked") {
      if (body.confirmationRef !== undefined) {
        extra.confirmation_ref = body.confirmationRef;
      }
      if (body.plannedPrice !== undefined) {
        if (body.plannedPrice === null) {
          extra.planned_amount = null;
          extra.planned_currency = null;
          extra.price_label = null;
          extra.price_source = null;
        } else {
          extra.planned_amount = body.plannedPrice.amount;
          extra.planned_currency = body.plannedPrice.currency;
          extra.price_label = body.plannedPrice.label ?? "quote";
          extra.price_source = "owner";
        }
      }
      if (body.recordPaid === true) {
        if (current.paid_amount !== null) {
          throw invalid([
            {
              path: "recordPaid",
              code: "invalid",
              message: "This item already has a recorded payment.",
            },
          ]);
        }
        const effectivePrice =
          body.plannedPrice !== undefined
            ? body.plannedPrice
            : current.planned_amount !== null && current.planned_currency !== null
              ? { amount: current.planned_amount, currency: current.planned_currency }
              : null;
        if (!effectivePrice) {
          throw invalid([
            {
              path: "recordPaid",
              code: "invalid",
              message: "Recording as paid requires a planned price.",
            },
          ]);
        }
        const paidAmt = trimAmount(effectivePrice.amount);
        if (!PAID_AMOUNT_PATTERN.test(paidAmt)) {
          throw invalid([
            {
              path: "recordPaid",
              code: "invalid",
              message: "Paid amount must have at most 12 integer digits and 2 decimal places.",
            },
          ]);
        }
        extra.paid_amount = paidAmt;
        extra.paid_currency = effectivePrice.currency;
        extra.paid_date = today;
        extra.paid_by_user_id = await validatePaidByUserId(tx, trip.id, body.paidByUserId ?? null, "paidByUserId");
      }
    } else if (body.restoreSnapshot !== undefined) {
      const snap = body.restoreSnapshot;
      if (snap.confirmationRef !== undefined) {
        extra.confirmation_ref = snap.confirmationRef;
      }
      if (snap.plannedPrice === null) {
        extra.planned_amount = null;
        extra.planned_currency = null;
        extra.price_label = null;
        extra.price_source = null;
      } else {
        extra.planned_amount = snap.plannedPrice.amount;
        extra.planned_currency = snap.plannedPrice.currency;
        extra.price_label = snap.plannedPrice.label;
        extra.price_source = snap.priceSource ?? "owner";
      }
      if (snap.paidPrice === null) {
        extra.paid_amount = null;
        extra.paid_currency = null;
        extra.paid_date = null;
        extra.paid_by_user_id = null;
      } else {
        extra.paid_amount = snap.paidPrice.amount;
        extra.paid_currency = snap.paidPrice.currency;
        extra.paid_date = snap.paidPrice.paidDate;
        const nextPaidBy = snap.paidPrice.paidByUserId ?? null;
        extra.paid_by_user_id =
          nextPaidBy !== null && nextPaidBy !== current.paid_by_user_id
            ? await validatePaidByUserId(tx, trip.id, nextPaidBy, "restoreSnapshot.paidPrice.paidByUserId")
            : nextPaidBy;
      }
    }

    before = current;
    const row = await repo.updateBooking(
      tx,
      current.id,
      body.expectedVersion,
      body.bookingStatus,
      body.bookingStatus === "needs_booking" ? body.bookingDueDate : null,
      extra,
    );
    if (!row) throw conflict();
    await bumpTripVersion(tx, trip.id);
    return dto(row, trip.time_zone, now);
  });
  await countUsage(db, bookingUsage(before as PlanItemRow | null, saved));
  return saved;
}

/**
 * BOOK-8: atomically clears past-due book-by dates (`booking_due_date < today`) on all live
 * `needs_booking` items for a trip.
 */
export async function clearOverdueBookingDueDates(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  now = new Date(),
): Promise<{ cleared: Array<{ itemId: string; previousDueDate: string; version: number }> }> {
  return db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    await repo.purgeExpired(tx, trip.id);
    const today = dateInZone(trip.time_zone, now.getTime());
    const cleared = await repo.clearOverdueDueDates(tx, trip.id, today);
    if (cleared.length > 0) {
      await bumpTripVersion(tx, trip.id);
    }
    return { cleared };
  });
}

/** TRIP-8: immediate soft delete; restorable for 10 minutes. */
export async function deleteItem(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  itemId: string,
  expectedVersion: number,
): Promise<void> {
  const counted = await db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    await repo.purgeExpired(tx, trip.id);
    const current = await repo.loadItemForUpdate(tx, trip.id, itemId);
    if (current.version !== expectedVersion) throw conflict();
    await repo.softDelete(tx, current.id);
    await bumpTripVersion(tx, trip.id);
    return countedAiItem(current);
  });
  if (counted) await countUsage(db, [{ name: "ai_item_deleted" }]);
}

/** Undo within 10 minutes: the same row comes back, if the cap allows and its time still exists. */
export async function restoreItem(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  itemId: string,
  now = new Date(),
): Promise<PlanItemDTO> {
  return db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    const current = await repo.loadItemForUpdate(tx, trip.id, itemId, true);
    if (!current.deleted_at) return dto(current, trip.time_zone, now);
    if (now.getTime() - new Date(current.deleted_at).getTime() > RESTORE_WINDOW_MS) throw restoreExpired();
    if ((await repo.liveCount(tx, trip.id)) >= ITEM_CAP) throw capError();
    // The trip time zone may have changed since the delete; the restored time must still exist.
    if (current.type !== "flight" && current.local_date && current.local_time && !current.time_zone) {
      const r = resolveLocal(
        current.local_date,
        current.local_time.slice(0, 5),
        trip.time_zone,
        current.time_disambiguation,
      );
      if (!r.ok) {
        throw new HttpError(
          409,
          "restore_time_invalid",
          `This event's time ${current.local_time.slice(0, 5)} ${r.reason === "gap" ? "doesn't exist" : "happens twice"} on ${current.local_date} in ${trip.time_zone}, so it can't be restored. Add it again with a new time.`,
        );
      }
    }
    // The purge uses the database clock. If it is ahead of this server's, it may remove this row
    // after the check above passed; that is still an expired restore, not a server error.
    await repo.purgeExpired(tx, trip.id);
    const row = await repo.undelete(tx, current.id);
    if (!row) throw restoreExpired();
    await bumpTripVersion(tx, trip.id);
    return dto(row, trip.time_zone, now);
  });
}

/** PLAN-3: duplicate; a booked item becomes "needs booking" with no due date. */
export async function duplicateItem(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  itemId: string,
  expectedVersion: number,
  now = new Date(),
): Promise<PlanItemDTO> {
  return db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    const src = await repo.loadItemForUpdate(tx, trip.id, itemId);
    if (src.version !== expectedVersion) throw conflict();
    await repo.purgeExpired(tx, trip.id);
    if ((await repo.liveCount(tx, trip.id)) >= ITEM_CAP) throw capError();
    const row = await repo.copyItem(tx, src);
    await bumpTripVersion(tx, trip.id);
    return dto(row, trip.time_zone, now);
  });
}

/**
 * CHAT-5: an owner or editor marks AI drafts reviewed (or, to undo, unreviewed), all in one go or not at all. Each event
 * must be an AI draft of the trip at the version the person saw, so nothing they haven't seen is swept in. An event
 * already in the asked-for state is left as it is.
 */
export async function reviewItems(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  body: ItemReview,
  now = new Date(),
): Promise<PlanItemDTO[]> {
  return db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    await repo.purgeExpired(tx, trip.id);
    const rows = new Map(
      (
        await repo.loadItemsForUpdate(
          tx,
          trip.id,
          body.items.map((i) => i.id),
        )
      ).map((r) => [r.id, r]),
    );
    body.items.forEach(({ id, expectedVersion }, index) => {
      const row = rows.get(id)!;
      if (row.version !== expectedVersion) throw conflict();
      if (row.source !== "ai")
        throw invalid([
          { path: `items[${index}].id`, code: "not_ai_draft", message: "Only an AI draft can be marked reviewed." },
        ]);
    });
    const toChange = body.items
      .map((i) => rows.get(i.id)!)
      .filter((r) => (r.reviewed_at !== null) !== body.reviewed)
      .map((r) => r.id);
    if (toChange.length) {
      for (const row of await repo.setReviewed(tx, toChange, body.reviewed ? now : null)) rows.set(row.id, row);
      await bumpTripVersion(tx, trip.id);
    }
    return body.items.map((i) => dto(rows.get(i.id)!, trip.time_zone, now));
  });
}

/** CHAT-5: read one item in full. Any role that can read the trip. */
export async function getItem(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  itemId: string,
  now = new Date(),
): Promise<PlanItemDTO> {
  const { trip } = await requireTripRead(db, actor, tripId);
  const row = await repo.liveItem(db, trip.id, itemId);
  return dto(row, trip.time_zone, now);
}

/**
 * CHAT-5: the in-app AI planner changes some fields of an item. The change merges onto the item as it
 * stands under the trip lock and goes through the same schema and schedule checks as an edit in the app, so a field it
 * does not name is never overwritten. `source` is kept; a new or changed price becomes an AI estimate; a place change
 * clears the map pin; and an AI draft the person had reviewed becomes a draft again once its content changes. The edit
 * counts nothing in the pilot totals, which measure people correcting AI output.
 */
export async function updateItemByAi(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  itemId: string,
  patch: AiItemPatch,
  now = new Date(),
  later?: Later,
): Promise<{ item: PlanItemDTO; clearedPin: boolean }> {
  const result = await db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    await repo.purgeExpired(tx, trip.id);
    const current = await repo.loadItemForUpdate(tx, trip.id, itemId);
    const before = dto(current, trip.time_zone, now);
    const applied = applyAiPatch(before, patch);
    if ("errors" in applied) throw invalid(applied.errors);
    const parsed = itemInputSchema.safeParse(applied.input);
    if (!parsed.success) throw invalid(toFieldErrors(parsed.error));
    const errs = scheduleErrors(parsed.data, trip.time_zone);
    if (errs.length) throw invalid(errs);
    const values = toValues(parsed.data, current);
    if ("path" in values) throw invalid([values]);
    if (priceChanged(before.plannedPrice, parsed.data.plannedPrice)) values.price_source = "ai";
    // What the person reviewed was the item as it was; a change the chat makes needs reviewing again.
    if (
      current.source === "ai" &&
      current.reviewed_at !== null &&
      JSON.stringify(parsed.data) !== JSON.stringify(itemInputSchema.parse(itemInputOf(before)))
    )
      values.reviewed_at = null;
    const row = await repo.updateItemRow(tx, current.id, current.version, values);
    if (!row) throw conflict();
    await bumpTripVersion(tx, trip.id);
    return {
      item: dto(row, trip.time_zone, now),
      clearedPin: applied.clearedPin,
      moved: placeChanged(parsed.data, current),
    };
  });
  // A new place name gets its pin once the chat has its answer (MAP-2).
  if (later && result.moved && wantsAutoPin(result.item))
    later(async () => void (await autoPin(db, tripId, [result.item.id])));
  return { item: result.item, clearedPin: result.clearedPin };
}

/** CHAT-5: the in-app AI planner deletes an item; it can be restored for 10 minutes (TRIP-8). Not counted in the pilot. */
export async function deleteItemByAi(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  itemId: string,
): Promise<{ title: string }> {
  return db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    await repo.purgeExpired(tx, trip.id);
    const current = await repo.loadItemForUpdate(tx, trip.id, itemId);
    await repo.softDelete(tx, current.id);
    await bumpTripVersion(tx, trip.id);
    return { title: current.title };
  });
}
