import "server-only";
import { sql, type Updateable } from "kysely";
import type { Conn, Tx } from "@/server/core/db/client";
import type { TripChecklistItemRow, TripChecklistItemsTable } from "@/server/core/db/schema";
import { isUuid } from "@/server/core/http/request";
import type { ChecklistCategory } from "@/shared/dto";

/** SQL for per-trip packing and pre-trip checklist items (PREP-1). Services enforce access checks first. */

export async function listChecklistItems(db: Conn, tripId: string): Promise<TripChecklistItemRow[]> {
  return db
    .selectFrom("trip_checklist_items")
    .selectAll()
    .where("trip_id", "=", tripId)
    .orderBy("category", "asc")
    .orderBy("sort_order", "asc")
    .orderBy("created_at", "asc")
    .execute();
}

export async function countChecklistItems(db: Conn, tripId: string): Promise<number> {
  const row = await db
    .selectFrom("trip_checklist_items")
    .select((eb) => eb.fn.countAll<number>().as("n"))
    .where("trip_id", "=", tripId)
    .executeTakeFirst();
  return Number(row?.n ?? 0);
}

export async function maxChecklistSortOrder(tx: Tx, tripId: string): Promise<number> {
  const row = await tx
    .selectFrom("trip_checklist_items")
    .select((eb) => eb.fn.max<number>("sort_order").as("m"))
    .where("trip_id", "=", tripId)
    .executeTakeFirst();
  return row?.m ?? -1;
}

export async function insertChecklistItems(
  tx: Tx,
  tripId: string,
  items: ReadonlyArray<{
    category: ChecklistCategory;
    label: string;
    note: string | null;
    source: "manual" | "ai";
    sort_order: number;
  }>,
): Promise<TripChecklistItemRow[]> {
  if (items.length === 0) return [];
  return tx
    .insertInto("trip_checklist_items")
    .values(
      items.map((item) => ({
        trip_id: tripId,
        category: item.category,
        label: item.label,
        note: item.note,
        packed: false,
        source: item.source,
        sort_order: item.sort_order,
      })),
    )
    .returningAll()
    .execute();
}

export async function updateChecklistItemRow(
  tx: Tx,
  tripId: string,
  itemId: string,
  patch: Pick<Updateable<TripChecklistItemsTable>, "category" | "label" | "note" | "packed" | "sort_order">,
): Promise<TripChecklistItemRow | undefined> {
  if (!isUuid(itemId)) return undefined;
  return tx
    .updateTable("trip_checklist_items")
    .set({ ...patch, updated_at: sql`now()` })
    .where("id", "=", itemId)
    .where("trip_id", "=", tripId)
    .returningAll()
    .executeTakeFirst();
}

export async function deleteChecklistItemRow(tx: Tx, tripId: string, itemId: string): Promise<boolean> {
  if (!isUuid(itemId)) return false;
  const deleted = await tx
    .deleteFrom("trip_checklist_items")
    .where("id", "=", itemId)
    .where("trip_id", "=", tripId)
    .returning("id")
    .executeTakeFirst();
  return Boolean(deleted);
}
