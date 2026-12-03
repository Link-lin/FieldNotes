import "server-only";
import type { TripIdeaRow } from "@/server/core/db/schema";
import type { TripIdeaDTO } from "@/shared/dto";
import { trimAmount } from "@/shared/money";

const iso = (v: Date | string) => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());

export function ideaDto(row: TripIdeaRow & { star_count?: number; starred_by_me?: boolean }): TripIdeaDTO {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    location: row.location,
    notes: row.notes,
    links: row.links ?? [],
    estimatedPrice:
      row.estimated_amount !== null && row.estimated_currency
        ? { amount: trimAmount(row.estimated_amount), currency: row.estimated_currency }
        : null,
    source: row.source,
    starCount: row.star_count ?? 0,
    starredByMe: row.starred_by_me ?? false,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}
