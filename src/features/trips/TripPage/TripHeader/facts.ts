import type { TripDetailDTO } from "@/shared/dto";
import { dayRangeLabel, plural } from "@/lib/format";
import { ROLE_LABEL } from "@/shared/roles";

export type TripHeaderFactsInput = Pick<
  TripDetailDTO["trip"],
  "destination" | "startDate" | "endDate" | "dayCount" | "today" | "role" | "primaryOwner" | "ownerName"
>;

export type TripHeaderFacts = {
  /** Dates, days and place, leaving out what the trip does not have. */
  line: string[];
  /** Only for people who are not the trip's owner. */
  role: string | null;
};

/** TRIP-4: the facts under the trip's title. */
export function tripHeaderFacts(trip: TripHeaderFactsInput): TripHeaderFacts {
  const days = trip.dayCount > 0 ? plural(trip.dayCount, "day") : "";
  const line = [dayRangeLabel(trip, trip.today), days, trip.destination.trim()].filter(Boolean);
  const ownerName = trip.ownerName?.trim();
  const role = trip.primaryOwner
    ? null
    : ownerName
      ? `${ROLE_LABEL[trip.role]}, shared by ${ownerName}`
      : ROLE_LABEL[trip.role];
  return { line, role };
}
