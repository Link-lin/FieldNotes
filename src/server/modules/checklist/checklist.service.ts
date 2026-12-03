import "server-only";
import type { Kysely } from "kysely";
import { requireTripEditor } from "@/server/auth/access";
import type { Actor } from "@/server/auth/actor";
import type { DB } from "@/server/core/db/schema";
import { invalid, notFound } from "@/server/core/http/errors";
import { bumpTripVersion } from "@/server/modules/trips/trips.repository";
import type { ChecklistItemDTO } from "@/shared/dto";
import type { ChecklistCreateInput, ChecklistPatchInput } from "@/shared/schemas";
import { checklistItemDto } from "./checklist.mapper";
import * as repo from "./checklist.repository";

/** PREP-1: maximum packing & pre-trip checklist items per trip. */
export const MAX_CHECKLIST_ITEMS = 200;

/** PREP-1, PREP-2: add one or a batch (up to 40) checklist items under the trip lock, bumping trips.version. */
export async function createChecklistItems(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  input: ChecklistCreateInput,
): Promise<{ items: ChecklistItemDTO[] }> {
  const incoming = "items" in input ? input.items : [input];
  return db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    const existingCount = await repo.countChecklistItems(tx, trip.id);
    if (existingCount + incoming.length > MAX_CHECKLIST_ITEMS) {
      throw invalid([
        {
          path: "items",
          code: "checklist_cap",
          message: `A trip can have at most ${MAX_CHECKLIST_ITEMS} checklist items.`,
        },
      ]);
    }
    const baseOrder = (await repo.maxChecklistSortOrder(tx, trip.id)) + 1;
    const rows = await repo.insertChecklistItems(
      tx,
      trip.id,
      incoming.map((item, idx) => ({
        category: item.category,
        label: item.label,
        note: item.note,
        source: "manual" as const,
        sort_order: baseOrder + idx,
      })),
    );
    await bumpTripVersion(tx, trip.id);
    return { items: rows.map(checklistItemDto) };
  });
}

/** PREP-1, PREP-2: toggle packed or edit label/category/note/sortOrder on one checklist item belonging to tripId. */
export async function updateChecklistItem(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  itemId: string,
  patch: ChecklistPatchInput,
): Promise<ChecklistItemDTO> {
  return db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    const row = await repo.updateChecklistItemRow(tx, trip.id, itemId, {
      ...(patch.category !== undefined ? { category: patch.category } : {}),
      ...(patch.label !== undefined ? { label: patch.label } : {}),
      ...(patch.note !== undefined ? { note: patch.note } : {}),
      ...(patch.packed !== undefined ? { packed: patch.packed } : {}),
      ...(patch.sortOrder !== undefined ? { sort_order: patch.sortOrder } : {}),
    });
    if (!row) throw notFound();
    await bumpTripVersion(tx, trip.id);
    return checklistItemDto(row);
  });
}

/** PREP-1, PREP-2: remove one checklist item belonging to tripId and bump trips.version. */
export async function deleteChecklistItem(db: Kysely<DB>, actor: Actor, tripId: string, itemId: string): Promise<void> {
  await db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    const deleted = await repo.deleteChecklistItemRow(tx, trip.id, itemId);
    if (!deleted) throw notFound();
    await bumpTripVersion(tx, trip.id);
  });
}
