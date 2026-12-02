import "server-only";
import type { TripChecklistItemRow } from "@/server/core/db/schema";
import type { ChecklistItemDTO } from "@/shared/dto";

const iso = (v: Date | string) => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());

export function checklistItemDto(row: TripChecklistItemRow): ChecklistItemDTO {
  return {
    id: row.id,
    category: row.category,
    label: row.label,
    note: row.note,
    packed: row.packed,
    source: row.source,
    sortOrder: row.sort_order,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}
