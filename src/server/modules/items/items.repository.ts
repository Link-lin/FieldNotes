import "server-only";
import { sql, type Updateable } from "kysely";
import type { Conn, Tx } from "@/server/core/db/client";
import type { PlanItemRow, PlanItemsTable } from "@/server/core/db/schema";
import { notFound } from "@/server/core/http/errors";
import { isUuid } from "@/server/core/http/request";
import type { ItemOutcome } from "@/shared/dto";
import type { Values } from "./items.rules";

/** The SQL form of `isInPlan`, for a `plan_items` table or its alias. */
export const inPlan = (table = "plan_items") => sql<boolean>`${sql.ref(`${table}.outcome`)} is distinct from 'skipped'`;

const UNSET_PAYMENT_FIELDS = {
  booking_due_date: null,
  paid_amount: null,
  paid_currency: null,
  paid_date: null,
  paid_by_user_id: null,
  confirmation_ref: null,
};
const UNDATED_COLS =
  "reviewed_at outcome person_edited_at local_date local_time time_zone time_disambiguation duration_minutes planned_departure_date airline flight_number departure_airport_code departure_local_datetime departure_time_zone departure_disambiguation arrival_airport_code arrival_local_datetime arrival_time_zone arrival_disambiguation planned_amount planned_currency price_label price_source";
const UNDATED_CLEAN_DEFAULTS = {
  ...Object.fromEntries(UNDATED_COLS.split(" ").map((k) => [k, null])),
  source: "manual" as const,
  is_copy: false,
  booking_status: "not_required" as const,
  ...UNSET_PAYMENT_FIELDS,
};

async function bumpItemRow(tx: Tx, itemId: string, set: Updateable<PlanItemsTable>, expectedVersion?: number) {
  let q = tx
    .updateTable("plan_items")
    .set({ ...set, version: sql`version + 1`, updated_at: sql`now()` })
    .where("id", "=", itemId);
  if (expectedVersion !== undefined) q = q.where("version", "=", expectedVersion);
  return q.returningAll().executeTakeFirst();
}

async function fetchOneItem(
  conn: Conn,
  tripId: string,
  itemId: string,
  opts: { lock?: boolean; includeDeleted?: boolean } = {},
) {
  if (!isUuid(itemId)) throw notFound();
  let q = conn.selectFrom("plan_items").selectAll().where("id", "=", itemId).where("trip_id", "=", tripId);
  if (!opts.includeDeleted) q = q.where("deleted_at", "is", null);
  if (opts.lock) q = q.forUpdate();
  const row = await q.executeTakeFirst();
  if (!row) throw notFound();
  return row;
}

export const purgeExpired = (tx: Tx, tripId: string) =>
  tx
    .deleteFrom("plan_items")
    .where("trip_id", "=", tripId)
    .where("deleted_at", "<", sql<Date>`now() - interval '10 minutes'`)
    .execute()
    .then(() => undefined);

export async function liveCount(tx: Tx, tripId: string): Promise<number> {
  const r = await tx
    .selectFrom("plan_items")
    .select((eb) => eb.fn.countAll<number>().as("n"))
    .where("trip_id", "=", tripId)
    .where("deleted_at", "is", null)
    .executeTakeFirst();
  return Number(r?.n ?? 0);
}

export const loadItemForUpdate = (tx: Tx, tripId: string, itemId: string, includeDeleted = false) =>
  fetchOneItem(tx, tripId, itemId, { lock: true, includeDeleted });

/** An event of the trip, deleted or not. */
export const findItem = (conn: Conn, tripId: string, itemId: string) =>
  conn.selectFrom("plan_items").selectAll().where("id", "=", itemId).where("trip_id", "=", tripId).executeTakeFirst();

export const findItemsForUpdate = (tx: Tx, tripId: string, itemIds: string[]): Promise<PlanItemRow[]> =>
  tx
    .selectFrom("plan_items")
    .selectAll()
    .where("trip_id", "=", tripId)
    .where("id", "in", itemIds)
    .where("deleted_at", "is", null)
    .forUpdate()
    .execute();

export async function loadItemsForUpdate(tx: Tx, tripId: string, itemIds: string[]): Promise<PlanItemRow[]> {
  if (!itemIds.length || !itemIds.every(isUuid)) throw notFound();
  const rows = await findItemsForUpdate(tx, tripId, itemIds);
  if (rows.length !== new Set(itemIds).size) throw notFound();
  return rows;
}

export const setReviewed = (tx: Tx, itemIds: string[], reviewedAt: Date | null) =>
  tx
    .updateTable("plan_items")
    .set({ reviewed_at: reviewedAt, version: sql`version + 1`, updated_at: sql`now()` })
    .where("id", "in", itemIds)
    .returningAll()
    .execute();

export const setOutcome = (tx: Tx, itemId: string, expectedVersion: number, outcome: ItemOutcome | null) =>
  bumpItemRow(tx, itemId, { outcome }, expectedVersion);

export const liveItem = (db: Conn, tripId: string, itemId: string) => fetchOneItem(db, tripId, itemId);
export const liveItems = (db: Conn, tripId: string): Promise<PlanItemRow[]> =>
  db.selectFrom("plan_items").selectAll().where("trip_id", "=", tripId).where("deleted_at", "is", null).execute();
export const insertItem = (
  tx: Tx,
  tripId: string,
  source: "manual" | "ai",
  values: Values,
  id?: string,
): Promise<PlanItemRow> =>
  tx
    .insertInto("plan_items")
    .values({ ...values, ...(id && { id }), trip_id: tripId, source })
    .returningAll()
    .executeTakeFirstOrThrow();

export type UndatedCleanItemValues = {
  type: "lodging" | "transport" | "meal" | "activity" | "other";
  title: string;
  location: string | null;
  notes: string | null;
  links: Array<{ label: string; url: string }>;
  map_url: string | null;
  latitude: string | null;
  longitude: string | null;
  pin_source: "lookup" | null;
};

/** DASH-9: batch-inserts sanitized undated manual items into a newly duplicated trip. */
export async function insertUndatedCleanItems(tx: Tx, tripId: string, items: readonly UndatedCleanItemValues[]) {
  if (!items.length) return;
  const rows = items.map((item) => ({
    ...UNDATED_CLEAN_DEFAULTS,
    trip_id: tripId,
    ...item,
    links: JSON.stringify(item.links),
  }));
  await tx.insertInto("plan_items").values(rows).execute();
}

export const updateItemRow = (tx: Tx, itemId: string, expectedVersion: number, values: Values) =>
  bumpItemRow(tx, itemId, values, expectedVersion);
export const updateNotes = (tx: Tx, itemId: string, expectedVersion: number, notes: string | null) =>
  bumpItemRow(tx, itemId, { notes }, expectedVersion);
export const markPersonEdited = (tx: Tx, itemId: string, at: Date) =>
  tx
    .updateTable("plan_items")
    .set({ person_edited_at: at })
    .where("id", "=", itemId)
    .execute()
    .then(() => undefined);

export type BookingUpdateExtra = Partial<{
  confirmation_ref: string | null;
  planned_amount: string | null;
  planned_currency: string | null;
  price_label: "estimate" | "quote" | null;
  price_source: "ai" | "owner" | null;
  paid_amount: string | null;
  paid_currency: string | null;
  paid_date: string | null;
  paid_by_user_id: string | null;
}>;

export const updateBooking = (
  tx: Tx,
  itemId: string,
  expectedVersion: number,
  status: "needs_booking" | "booked",
  dueDate: string | null,
  extra: BookingUpdateExtra = {},
) => bumpItemRow(tx, itemId, { booking_status: status, booking_due_date: dueDate, ...extra }, expectedVersion);

export async function clearOverdueDueDates(tx: Tx, tripId: string, today: string) {
  const overdue = await tx
    .selectFrom("plan_items")
    .select(["id", "booking_due_date"])
    .where("trip_id", "=", tripId)
    .where("deleted_at", "is", null)
    .where("booking_status", "=", "needs_booking")
    .where(inPlan())
    .where("booking_due_date", "is not", null)
    .where("booking_due_date", "<", today)
    .forUpdate()
    .execute();
  const prevById = new Map(overdue.filter((r) => r.booking_due_date).map((r) => [r.id, r.booking_due_date!]));
  if (!prevById.size) return [];
  const updated = await tx
    .updateTable("plan_items")
    .set({ booking_due_date: null, version: sql`version + 1`, updated_at: sql`now()` })
    .where("trip_id", "=", tripId)
    .where("id", "in", [...prevById.keys()])
    .returning(["id", "version"])
    .execute();
  return updated.map((u) => ({ itemId: u.id, previousDueDate: prevById.get(u.id)!, version: u.version }));
}

export const softDelete = (tx: Tx, id: string) =>
  bumpItemRow(tx, id, { deleted_at: sql`now()` as unknown as Date }).then(() => undefined);
export const undelete = (tx: Tx, id: string) => bumpItemRow(tx, id, { deleted_at: null });

export async function copyItem(tx: Tx, src: PlanItemRow): Promise<PlanItemRow> {
  const row: Record<string, unknown> = {
    ...src,
    links: JSON.stringify(src.links),
    ...UNSET_PAYMENT_FIELDS,
    booking_status: src.booking_status === "booked" ? "needs_booking" : src.booking_status,
    outcome: null,
    is_copy: true,
  };
  for (const k of ["id", "version", "created_at", "updated_at", "deleted_at", "person_edited_at"]) delete row[k];
  return tx
    .insertInto("plan_items")
    .values(row as Values & { trip_id: string; source: "manual" | "ai" })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export const inheritedTimedItems = (db: Conn, tripId: string) =>
  db
    .selectFrom("plan_items")
    .select(["id", "title", "local_date", "local_time", "time_disambiguation"])
    .where("trip_id", "=", tripId)
    .where("deleted_at", "is", null)
    .where("type", "<>", "flight")
    .where("time_zone", "is", null)
    .where("local_time", "is not", null)
    .execute();

export const setTimeDisambiguation = (tx: Tx, id: string, value: "earlier" | "later" | null) =>
  bumpItemRow(tx, id, { time_disambiguation: value }).then(() => undefined);

export async function openBookingItems(db: Conn, tripIds: string[], withDueDateOnly = false) {
  if (!tripIds.length) return [];
  let q = db
    .selectFrom("plan_items")
    .select(["id", "trip_id", "title", "booking_due_date"])
    .where("trip_id", "in", tripIds)
    .where("booking_status", "=", "needs_booking")
    .where(inPlan())
    .where("deleted_at", "is", null);
  if (withDueDateOnly) q = q.where("booking_due_date", "is not", null).orderBy("booking_due_date");
  return q.execute();
}
