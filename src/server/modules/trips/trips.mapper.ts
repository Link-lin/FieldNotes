import "server-only";
import type { TripDayNoteRow, TripExchangeRateRow, TripRow } from "@/server/core/db/schema";
import type { Role, TripCoverDTO, TripDayNoteDTO, TripExchangeRateDTO, TripSummaryDTO } from "@/shared/dto";
import {
  budgetComparisonOf,
  convertedBudgetComparisonOf,
  paidTotalsOf,
  plannedTotalsOf,
  trimAmount,
} from "@/shared/money";
import { dateInZone, daysBetween, tripStatus } from "@/shared/time";
import { isCityPoint } from "@/server/modules/places/catalog";

export { budgetComparisonOf, convertedBudgetComparisonOf, paidTotalsOf, plannedTotalsOf };

const iso = (v: Date | string) => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());

/** BUDGET-10: maps a trip exchange rate row to its DTO with trimmed decimal rate string. */
export function exchangeRateDto(row: TripExchangeRateRow): TripExchangeRateDTO {
  return {
    fromCurrency: row.from_currency,
    toCurrency: row.to_currency,
    rate: trimAmount(row.rate),
    source: row.source,
    fetchedAt: row.fetched_at ? iso(row.fetched_at) : null,
    updatedAt: iso(row.updated_at),
  };
}

/** PLAN-7: maps day note rows to a date-keyed DTO record. */
export function dayNotesDto(rows: readonly TripDayNoteRow[]): Record<string, TripDayNoteDTO> {
  const out: Record<string, TripDayNoteDTO> = {};
  for (const row of rows) {
    if (row.title !== null || row.note !== null) {
      out[row.local_date] = { title: row.title, note: row.note };
    }
  }
  return out;
}

/** DASH-8: a cover's version, the first 16 hex characters of its stored image's hash ("" for no cover). */
export const coverVersion = (hash: string | null): string => (hash ? hash.slice(0, 16) : "");

function coverDto(trip: TripRow): TripCoverDTO | null {
  if (!trip.cover_hash || !trip.cover_width || !trip.cover_height) return null;
  const version = coverVersion(trip.cover_hash);
  const at = (size: "full" | "small") => `/api/trips/${trip.id}/cover?size=${size}&v=${version}`;
  return { version, full: at("full"), small: at("small"), width: trip.cover_width, height: trip.cover_height };
}

export function atlasLocationOf(
  trip: Pick<TripRow, "atlas_latitude" | "atlas_longitude" | "atlas_source">,
): TripSummaryDTO["atlasLocation"] {
  if (trip.atlas_latitude === null || trip.atlas_longitude === null || !trip.atlas_source) return null;
  const [latitude, longitude] = [Number(trip.atlas_latitude), Number(trip.atlas_longitude)];
  const city = isCityPoint(latitude, longitude) ? { city: true as const } : {};
  return { latitude, longitude, source: trip.atlas_source, ...city };
}

/**
 * Trip row to the summary every screen uses. Day counts are computed in the trip's own time zone.
 * `access` is the viewer's role and whether they created the trip.
 */
export function tripSummary(
  trip: TripRow & { owner_name?: string | null },
  access: { role: Role; primaryOwner: boolean },
  now: Date,
): TripSummaryDTO {
  const today = dateInZone(trip.time_zone, now.getTime());
  const status = tripStatus(trip.start_date, trip.end_date, today);
  return {
    id: trip.id,
    title: trip.title,
    destination: trip.destination,
    startDate: trip.start_date,
    endDate: trip.end_date,
    timeZone: trip.time_zone,
    status,
    daysToStart: status === "upcoming" ? daysBetween(today, trip.start_date) : null,
    dayIndex: status === "ongoing" ? daysBetween(trip.start_date, today) + 1 : null,
    daysSinceEnd: status === "past" ? daysBetween(trip.end_date, today) : null,
    dayCount: daysBetween(trip.start_date, trip.end_date) + 1,
    role: access.role,
    primaryOwner: access.primaryOwner,
    ownerName: access.primaryOwner ? null : (trip.owner_name ?? null),
    creatorGone: trip.owner_user_id === null,
    atlasLocation: atlasLocationOf(trip),
    cover: coverDto(trip),
  };
}
