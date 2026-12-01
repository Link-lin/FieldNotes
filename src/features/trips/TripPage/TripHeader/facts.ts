import type { TripDetailDTO } from "@/shared/dto";
import { dateRangeLabel, plural, STATUS_LABEL } from "@/lib/format";
import { ROLE_LABEL } from "@/shared/roles";

export type TripHeaderFactsInput = Pick<
  TripDetailDTO["trip"],
  "destination" | "startDate" | "endDate" | "dayCount" | "timeZone" | "status" | "role" | "primaryOwner" | "ownerName"
>;

export type TripHeaderFacts = {
  destination: string | null;
  /** Present schedule facts in display order (date range, day count, time zone). */
  schedule: string[];
  status: TripDetailDTO["trip"]["status"];
  statusLabel: string;
  roleLabel: string;
};

/**
 * Assemble the header facts line from only the parts present on the trip so separators are never
 * emitted before a missing piece or left dangling at the end of a wrapped line.
 */
export function tripHeaderFacts(trip: TripHeaderFactsInput): TripHeaderFacts {
  const destination = trip.destination.trim() || null;
  const dateRange = dateRangeLabel(trip);
  const days = trip.dayCount > 0 ? plural(trip.dayCount, "day") : "";
  const timeZone = trip.timeZone.trim();
  const schedule = [dateRange, days, timeZone].filter(Boolean);
  const roleBase = ROLE_LABEL[trip.role];
  const ownerName = trip.ownerName?.trim();
  const roleLabel = !trip.primaryOwner && ownerName ? `${roleBase}, shared by ${ownerName}` : roleBase;

  return {
    destination,
    schedule,
    status: trip.status,
    statusLabel: STATUS_LABEL[trip.status],
    roleLabel,
  };
}
