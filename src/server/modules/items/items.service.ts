import "server-only";
import type { Kysely } from "kysely";
import { requireTripEditor, requireTripRead } from "@/server/auth/access";
import type { Actor } from "@/server/auth/actor";
import type { Tx } from "@/server/core/db/client";
import type { DB, PlanItemRow, TripRow } from "@/server/core/db/schema";
import { conflict, fieldConflict, HttpError, invalid } from "@/server/core/http/errors";
import type { Later } from "@/server/core/later";
import { wantsAutoPin } from "@/server/modules/places/auto-pin.service";
import { lookUpPlaces, wantsLookup } from "@/server/modules/places/lookups.service";
import { hoursPlace } from "@/shared/opening-hours";
import { alreadySaved, claimDeviceId } from "@/server/modules/trips/device-ids";
import { validatePaidByUserId } from "@/server/modules/trips/expenses.service";
import { bumpTripVersion } from "@/server/modules/trips/trips.repository";
import type { UsageEvent } from "@/server/modules/usage/usage.rules";
import { countUsage } from "@/server/modules/usage/usage.service";
import type { PlanItemDTO } from "@/shared/dto";
import { mergeItemFields } from "@/shared/fields";
import { replanStep } from "@/shared/live-day";
import { PAID_AMOUNT_PATTERN, trimAmount } from "@/shared/money";
import * as schemas from "@/shared/schemas";
import { dateInZone, resolveLocal } from "@/shared/time";
import * as ai from "./items.ai";
import { itemDto } from "./items.mapper";
import * as repo from "./items.repository";
import * as rules from "./items.rules";

type Db = Kysely<DB>;
export const [ITEM_CAP, RESTORE_WINDOW_MS] = [250, 10 * 60 * 1000];

const dto = (row: PlanItemRow, zone: string, now: Date): PlanItemDTO =>
  itemDto(row, zone, dateInZone(zone, now.getTime()));
const invalidOne = (path: string, code: string, message: string) => invalid([{ path, code, message }]);
const err409 = (code: string, msg: string) => new HttpError(409, code, msg);
const capError = () => err409("item_cap", `A trip can have at most ${ITEM_CAP} events.`);
const restoreExpired = () =>
  new HttpError(410, "restore_expired", "This event was deleted more than 10 minutes ago and can't be restored.");

const bookingUsage = (
  b: { booking_due_date: string | null; booking_status: string } | null,
  a: PlanItemDTO,
): UsageEvent[] => [
  ...(a.bookingDueDate && a.bookingDueDate !== b?.booking_due_date ? [{ name: "due_date_set" as const }] : []),
  ...(a.bookingStatus === "booked" && b?.booking_status !== "booked" ? [{ name: "item_booked" as const }] : []),
];

const withEditorTx = <T>(db: Db, actor: Actor, tripId: string, fn: (tx: Tx, trip: TripRow) => Promise<T>) =>
  db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    await repo.purgeExpired(tx, trip.id);
    return fn(tx, trip);
  });

const withLockedItem = <T>(
  db: Db,
  actor: Actor,
  tripId: string,
  itemId: string,
  ver: number | null,
  fn: (tx: Tx, trip: TripRow, cur: PlanItemRow) => Promise<T>,
) =>
  withEditorTx(db, actor, tripId, async (tx, trip) => {
    const cur = await repo.loadItemForUpdate(tx, trip.id, itemId);
    if (ver !== null && cur.version !== ver) throw conflict();
    return fn(tx, trip, cur);
  });

const checkPaidBy = (tx: Tx, tripId: string, uid: string | null | undefined, cur: string | null, path: string) =>
  uid && uid !== cur ? validatePaidByUserId(tx, tripId, uid, path) : Promise.resolve(uid ?? null);

/** The event an earlier send of the same create made, as it is now. */
export async function sentBefore(tx: Tx, trip: TripRow, itemId: string, now: Date) {
  const row = await repo.findItem(tx, trip.id, itemId);
  if (!row) throw alreadySaved();
  return dto(row, trip.time_zone, now);
}

export async function createItem(
  db: Db,
  actor: Actor,
  tripId: string,
  input: schemas.ItemCreate,
  now = new Date(),
  later?: Later,
) {
  const { id, ...values } = input;
  const { item: created, repeat } = await withEditorTx(db, actor, tripId, async (tx, trip) => {
    if (id && (await claimDeviceId(tx, trip.id, "event", id)))
      return { item: await sentBefore(tx, trip, id, now), repeat: true };
    if ((await repo.liveCount(tx, trip.id)) >= ITEM_CAP) throw capError();
    const res = rules.validateItemValues(values, trip.time_zone, null);
    if (!res.ok) throw invalid(res.errors);
    await checkPaidBy(tx, trip.id, values.paidPrice?.paidByUserId, null, "paidPrice.paidByUserId");
    const row = await repo.insertItem(tx, trip.id, "manual", res.values, id);
    await bumpTripVersion(tx, trip.id);
    return { item: dto(row, trip.time_zone, now), repeat: false };
  });
  if (repeat) return created;
  await countUsage(db, [{ name: "manual_item_created" }, ...bookingUsage(null, created)]);
  if (later && wantsLookup(created)) later(() => lookUpPlaces(db, tripId, [created.id]));
  return created;
}

async function recordAiEdit(tx: Tx, before: PlanItemRow, after: PlanItemRow, now: Date): Promise<UsageEvent[]> {
  if (!(before.source === "ai" && !before.is_copy) || !rules.contentChanged(before, after)) return [];
  if (before.person_edited_at !== null) return [{ name: "ai_item_edited" }];
  await repo.markPersonEdited(tx, after.id, now);
  return [{ name: "ai_item_edited" }, { name: "ai_item_first_edited" }];
}

type UpdateOpts = {
  expectedVersion?: number | null;
  confirmTypeChange?: boolean;
  confirmPrice?: boolean;
  aiMode?: boolean;
};
type UpdateBody = Omit<UpdateOpts, "expectedVersion" | "aiMode"> & { item: schemas.ItemInput; expectedVersion: number };
type BuildResult = { raw: unknown; beforeDto?: PlanItemDTO; clearedPin?: boolean };

async function saveItemUpdate(
  db: Db,
  actor: Actor,
  tripId: string,
  itemId: string,
  opts: UpdateOpts,
  build: (trip: TripRow, cur: PlanItemRow) => BuildResult,
  now: Date,
  later?: Later,
) {
  const res = await withLockedItem(db, actor, tripId, itemId, opts.expectedVersion ?? null, async (tx, trip, cur) => {
    const built = build(trip, cur);
    const checked = rules.validateItemValues(built.raw, trip.time_zone, cur, opts.confirmPrice === true);
    if (!checked.ok) throw invalid(checked.errors);
    const { data: input, values } = checked;
    if (!opts.aiMode && (cur.type === "flight") !== (input.type === "flight") && !opts.confirmTypeChange)
      throw err409(
        "type_change_confirmation_required",
        "Changing to or from a flight clears the schedule fields. Confirm to continue.",
      );
    await checkPaidBy(tx, trip.id, input.paidPrice?.paidByUserId, cur.paid_by_user_id, "paidPrice.paidByUserId");
    if (opts.aiMode && built.beforeDto) {
      if (ai.priceChanged(built.beforeDto.plannedPrice, input.plannedPrice)) values.price_source = "ai";
      const prevJson = JSON.stringify(schemas.itemInputSchema.parse(ai.itemInputOf(built.beforeDto)));
      if (cur.source === "ai" && cur.reviewed_at !== null && JSON.stringify(input) !== prevJson)
        values.reviewed_at = null;
    }
    const row = await repo.updateItemRow(tx, cur.id, cur.version, values);
    if (!row) throw conflict();
    const usage = opts.aiMode ? [] : await recordAiEdit(tx, cur, row, now);
    await bumpTripVersion(tx, trip.id);
    return { prior: cur, input, item: dto(row, trip.time_zone, now), usage, clearedPin: built.clearedPin ?? false };
  });
  if (!opts.aiMode) await countUsage(db, [...res.usage, ...bookingUsage(res.prior, res.item)]);
  if (later && ((rules.placeChanged(res.input, res.prior) && wantsAutoPin(res.item)) || hoursPlace(res.item)))
    later(() => lookUpPlaces(db, tripId, [res.item.id]));
  return res;
}

export const updateItem = async (
  db: Db,
  actor: Actor,
  tripId: string,
  itemId: string,
  body: UpdateBody,
  now = new Date(),
  later?: Later,
) => (await saveItemUpdate(db, actor, tripId, itemId, body, () => ({ raw: body.item }), now, later)).item;

type NotesBody = { notes: string | null; expectedVersion: number; baseNotes?: string | null };

/** TRIP-10: change some of an event's fields from its view. */
export async function updateItemFields(
  db: Db,
  actor: Actor,
  tripId: string,
  itemId: string,
  body: schemas.ItemFieldsPatch,
  now = new Date(),
  later?: Later,
) {
  const build = (trip: TripRow, cur: PlanItemRow) => {
    const base = ai.itemInputOf(dto(cur, trip.time_zone, now));
    const { merged, conflicts } = mergeItemFields(base, body.changes, body.base);
    if (conflicts.length) throw fieldConflict(conflicts);
    return { raw: merged };
  };
  return (await saveItemUpdate(db, actor, tripId, itemId, body, build, now, later)).item;
}

/** TRIP-10: save an event's notes from its side panel. */
export async function updateItemNotes(
  db: Db,
  actor: Actor,
  tripId: string,
  itemId: string,
  body: NotesBody,
  now = new Date(),
) {
  const res = await withLockedItem(db, actor, tripId, itemId, null, async (tx, trip, cur) => {
    const same = body.baseNotes !== undefined && (cur.notes ?? "") === (body.baseNotes ?? "").trim();
    if (cur.version !== body.expectedVersion && !same) throw conflict();
    const row = await repo.updateNotes(tx, cur.id, cur.version, body.notes?.trim() || null);
    if (!row) throw conflict();
    const usage = await recordAiEdit(tx, cur, row, now);
    await bumpTripVersion(tx, trip.id);
    return { item: dto(row, trip.time_zone, now), usage };
  });
  await countUsage(db, res.usage);
  return res.item;
}

async function bookingExtra(tx: Tx, tripId: string, cur: PlanItemRow, b: schemas.ItemBookingInput, today: string) {
  const extra: repo.BookingUpdateExtra = {};
  const setPaid = (amt: string | null, curr: string | null, date: string | null, by: string | null) =>
    Object.assign(extra, { paid_amount: amt, paid_currency: curr, paid_date: date, paid_by_user_id: by });
  const setPrice = (
    p: { amount: string; currency: string; label?: "estimate" | "quote" } | null,
    src: "ai" | "owner",
  ) =>
    Object.assign(
      extra,
      p === null
        ? { planned_amount: null, planned_currency: null, price_label: null, price_source: null }
        : {
            planned_amount: p.amount,
            planned_currency: p.currency,
            price_label: p.label ?? "quote",
            price_source: src,
          },
    );
  const errPaid = (m: string) => invalidOne("recordPaid", "invalid", m);
  if (b.bookingStatus === "booked") {
    if (b.confirmationRef !== undefined) extra.confirmation_ref = b.confirmationRef;
    if (b.plannedPrice !== undefined) setPrice(b.plannedPrice, "owner");
    if (b.recordPaid === true) {
      if (cur.paid_amount !== null) throw errPaid("This item already has a recorded payment.");
      const curP = cur.planned_amount !== null && cur.planned_currency;
      const eff = b.plannedPrice ?? (curP ? { amount: cur.planned_amount!, currency: cur.planned_currency! } : null);
      if (!eff) throw errPaid("Recording as paid requires a planned price.");
      const amt = trimAmount(eff.amount);
      if (!PAID_AMOUNT_PATTERN.test(amt))
        throw errPaid("Paid amount must have at most 12 integer digits and 2 decimal places.");
      setPaid(amt, eff.currency, today, await checkPaidBy(tx, tripId, b.paidByUserId, null, "paidByUserId"));
    }
  } else if (b.restoreSnapshot !== undefined) {
    const { confirmationRef, plannedPrice, priceSource, paidPrice: pp } = b.restoreSnapshot;
    if (confirmationRef !== undefined) extra.confirmation_ref = confirmationRef;
    setPrice(plannedPrice, priceSource ?? "owner");
    const by = await checkPaidBy(
      tx,
      tripId,
      pp?.paidByUserId,
      cur.paid_by_user_id,
      "restoreSnapshot.paidPrice.paidByUserId",
    );
    setPaid(pp?.amount ?? null, pp?.currency ?? null, pp?.paidDate ?? null, by);
  }
  return extra;
}

/** BOOK-3, BOOK-4, BOOK-8: booking-list update with optional quick-confirm or Undo snapshot restore. */
export async function updateItemBooking(
  db: Db,
  actor: Actor,
  tripId: string,
  itemId: string,
  body: schemas.ItemBookingInput,
  now = new Date(),
) {
  const lockFn = async (tx: Tx, trip: TripRow, cur: PlanItemRow) => {
    if (body.bookingStatus === "booked" && !rules.canMarkBooked(cur)) {
      const msg = "Add both airports, their local times and time zones before marking this flight booked.";
      throw invalidOne("bookingStatus", "flight_incomplete", msg);
    }
    const extra = await bookingExtra(tx, trip.id, cur, body, dateInZone(trip.time_zone, now.getTime()));
    const due = body.bookingStatus === "needs_booking" ? body.bookingDueDate : null;
    const row = await repo.updateBooking(tx, cur.id, body.expectedVersion, body.bookingStatus, due, extra);
    if (!row) throw conflict();
    await bumpTripVersion(tx, trip.id);
    return { before: cur, saved: dto(row, trip.time_zone, now) };
  };
  const { before, saved } = await withLockedItem(db, actor, tripId, itemId, body.expectedVersion, lockFn);
  await countUsage(db, bookingUsage(before, saved));
  return saved;
}

/** BOOK-8: atomically clears past-due book-by dates on all live `needs_booking` items for a trip. */
export const clearOverdueBookingDueDates = (db: Db, actor: Actor, tripId: string, now = new Date()) =>
  withEditorTx(db, actor, tripId, async (tx, trip) => {
    const cleared = await repo.clearOverdueDueDates(tx, trip.id, dateInZone(trip.time_zone, now.getTime()));
    if (cleared.length) await bumpTripVersion(tx, trip.id);
    return { cleared };
  });

/** TRIP-8: immediate soft delete; restorable for 10 minutes. */
export async function deleteItem(db: Db, actor: Actor, tripId: string, itemId: string, expectedVersion: number) {
  const counted = await withLockedItem(db, actor, tripId, itemId, expectedVersion, async (tx, trip, current) => {
    await repo.softDelete(tx, current.id);
    await bumpTripVersion(tx, trip.id);
    return current.source === "ai" && !current.is_copy;
  });
  if (counted) await countUsage(db, [{ name: "ai_item_deleted" }]);
}

/** Undo within 10 minutes: the same row comes back, if the cap allows and its time still exists. */
export const restoreItem = (db: Db, actor: Actor, tripId: string, itemId: string, now = new Date()) =>
  db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    const cur = await repo.loadItemForUpdate(tx, trip.id, itemId, true);
    if (!cur.deleted_at) return dto(cur, trip.time_zone, now);
    if (now.getTime() - new Date(cur.deleted_at).getTime() > RESTORE_WINDOW_MS) throw restoreExpired();
    if ((await repo.liveCount(tx, trip.id)) >= ITEM_CAP) throw capError();
    if (cur.type !== "flight" && cur.local_date && cur.local_time && !cur.time_zone) {
      const hm = cur.local_time.slice(0, 5);
      const r = resolveLocal(cur.local_date, hm, trip.time_zone, cur.time_disambiguation);
      if (!r.ok) {
        const why = r.reason === "gap" ? "doesn't exist" : "happens twice";
        throw err409(
          "restore_time_invalid",
          `This event's time ${hm} ${why} on ${cur.local_date} in ${trip.time_zone}, so it can't be restored. Add it again with a new time.`,
        );
      }
    }
    await repo.purgeExpired(tx, trip.id);
    const row = await repo.undelete(tx, cur.id);
    if (!row) throw restoreExpired();
    await bumpTripVersion(tx, trip.id);
    return dto(row, trip.time_zone, now);
  });

/** PLAN-3: duplicate; a booked item becomes "needs booking" with no due date. */
export const duplicateItem = (db: Db, actor: Actor, tripId: string, itemId: string, ver: number, now = new Date()) =>
  withLockedItem(db, actor, tripId, itemId, ver, async (tx, trip, src) => {
    if ((await repo.liveCount(tx, trip.id)) >= ITEM_CAP) throw capError();
    const row = await repo.copyItem(tx, src);
    await bumpTripVersion(tx, trip.id);
    return dto(row, trip.time_zone, now);
  });

/** CHAT-5: an owner or editor marks AI drafts reviewed (or unreviewed). */
export const reviewItems = (db: Db, actor: Actor, tripId: string, body: schemas.ItemReview, now = new Date()) =>
  withEditorTx(db, actor, tripId, async (tx, trip) => {
    const ids = body.items.map((i) => i.id);
    const rows = new Map((await repo.loadItemsForUpdate(tx, trip.id, ids)).map((r) => [r.id, r]));
    const toChange: string[] = [];
    body.items.forEach(({ id, expectedVersion }, idx) => {
      const row = rows.get(id)!;
      if (row.version !== expectedVersion) throw conflict();
      if (row.source !== "ai")
        throw invalidOne(`items[${idx}].id`, "not_ai_draft", "Only an AI draft can be marked reviewed.");
      if ((row.reviewed_at !== null) !== body.reviewed) toChange.push(row.id);
    });
    if (toChange.length) {
      for (const row of await repo.setReviewed(tx, toChange, body.reviewed ? now : null)) rows.set(row.id, row);
      await bumpTripVersion(tx, trip.id);
    }
    return body.items.map((i) => dto(rows.get(i.id)!, trip.time_zone, now));
  });

/**
 * PLAN-11: moves, skips or finishes several events at once, for a day that isn't going to plan. All or nothing;
 * a conflict names the events that someone else changed (see `replanStep`).
 */
export const replanItems = (db: Db, actor: Actor, tripId: string, body: schemas.ReplanInput, now = new Date()) =>
  withEditorTx(db, actor, tripId, async (tx, trip) => {
    const rows = await repo.findItemsForUpdate(
      tx,
      trip.id,
      body.changes.map((c) => c.id),
    );
    const byId = new Map(rows.map((r) => [r.id, r]));
    // Named rather than refused outright, so the rest of the change can be sent again without them.
    const gone = body.changes.filter((c) => !byId.has(c.id)).map((c) => c.id);
    if (gone.length) throw fieldConflict([], gone);
    const steps = body.changes.map((change, idx) => {
      const row = byId.get(change.id)!;
      if (row.type === "flight" && (change.localDate !== undefined || change.localTime !== undefined))
        throw invalidOne(`changes[${idx}].id`, "flight_fixed", "A flight's times are changed in the flight itself.");
      const item = dto(row, trip.time_zone, now);
      return { change, row, item, ...replanStep(item, change) };
    });
    const stale = steps.filter((s) => s.conflict).map((s) => s.change.id);
    if (stale.length) throw fieldConflict(stale);

    const saved: PlanItemDTO[] = [];
    const usage: UsageEvent[] = [];
    for (const [idx, { change, row, item, moves, marks }] of steps.entries()) {
      if (!moves && !marks) {
        saved.push(item);
        continue;
      }
      let written: PlanItemRow | undefined;
      if (moves) {
        const { localDate, localTime, timeDisambiguation = null } = change;
        const raw = {
          ...ai.itemInputOf(item),
          ...(localDate !== undefined && { localDate }),
          ...(localTime !== undefined && { localTime }),
          timeDisambiguation,
        };
        const checked = rules.validateItemValues(raw, trip.time_zone, row);
        if (!checked.ok) throw invalid(checked.errors.map((e) => ({ ...e, path: `changes[${idx}].${e.path}` })));
        const values = change.outcome === undefined ? checked.values : { ...checked.values, outcome: change.outcome };
        written = await repo.updateItemRow(tx, row.id, row.version, values);
        if (written) usage.push(...(await recordAiEdit(tx, row, written, now)));
      } else written = await repo.setOutcome(tx, row.id, row.version, change.outcome!);
      if (!written) throw conflict();
      saved.push(dto(written, trip.time_zone, now));
    }
    if (steps.some((s) => s.moves || s.marks)) await bumpTripVersion(tx, trip.id);
    return { saved, usage };
  }).then(async ({ saved, usage }) => {
    await countUsage(db, usage);
    return saved;
  });

/** CHAT-5: read one item in full. Any role that can read the trip. */
export async function getItem(db: Db, actor: Actor, tripId: string, itemId: string, now = new Date()) {
  const { trip } = await requireTripRead(db, actor, tripId);
  return dto(await repo.liveItem(db, trip.id, itemId), trip.time_zone, now);
}

/** CHAT-5: the in-app AI planner changes some fields of an item. */
export async function updateItemByAi(
  db: Db,
  actor: Actor,
  tripId: string,
  itemId: string,
  patch: ai.AiItemPatch,
  now = new Date(),
  later?: Later,
) {
  const build = (trip: TripRow, cur: PlanItemRow) => {
    const beforeDto = dto(cur, trip.time_zone, now);
    const applied = ai.applyAiPatch(beforeDto, patch);
    if ("errors" in applied) throw invalid(applied.errors);
    return { raw: applied.input, beforeDto, clearedPin: applied.clearedPin };
  };
  const { item, clearedPin } = await saveItemUpdate(db, actor, tripId, itemId, { aiMode: true }, build, now, later);
  return { item, clearedPin };
}

/** CHAT-5: the in-app AI planner deletes an item; restorable for 10 minutes. */
export const deleteItemByAi = (db: Db, actor: Actor, tripId: string, itemId: string) =>
  withLockedItem(db, actor, tripId, itemId, null, async (tx, trip, current) => {
    await repo.softDelete(tx, current.id);
    await bumpTripVersion(tx, trip.id);
    return { title: current.title };
  });
