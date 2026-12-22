import type { PlanItemDTO, TripDetailDTO } from "@/shared/dto";
import { isInPlan } from "@/shared/outcome";
import { dateInZone, dateRange } from "@/shared/time";
import { straightLineKm, tripDays, tripStops } from "../trip-days";

export type TripStory = {
  /** Planned before the trip began, and how many of those were done. */
  planned: number;
  done: number;
  /** Added from the first day on, and done. */
  found: number;
  days: number;
  places: number;
  km: number;
  skipped: PlanItemDTO[];
};

/** Getting there and sleeping are not things someone did. */
const isThing = (item: PlanItemDTO) =>
  item.type !== "flight" && item.type !== "lodging" && (item.timelineDate !== null || item.outcome !== null);

/**
 * TRIP-19: the trip as it turned out. An event with no outcome counts as done. Null when there was nothing to do, so
 * there is no story to tell.
 */
export function tripStory(trip: TripDetailDTO["trip"], items: PlanItemDTO[]): TripStory | null {
  const things = items.filter(isThing);
  if (!things.length) return null;
  const isFound = (item: PlanItemDTO) => dateInZone(trip.timeZone, Date.parse(item.createdAt)) >= trip.startDate;
  const planned = things.filter((i) => !isFound(i));
  const { byDate, days } = tripDays(trip, items);
  const stops = tripStops(trip, byDate, days);
  return {
    planned: planned.length,
    done: planned.filter(isInPlan).length,
    found: things.filter((i) => isFound(i) && isInPlan(i)).length,
    days: dateRange(trip.startDate, trip.endDate).length,
    places: new Set(stops.map((s) => `${s.lat.toFixed(3)},${s.lon.toFixed(3)}`)).size,
    km: straightLineKm(stops),
    skipped: things.filter((i) => !isInPlan(i)),
  };
}

const things = (n: number) => (n === 1 ? "1 thing" : `${n} things`);

/** "You did 14 of 17 things, and found 3 along the way." */
export function storyLine({ planned, done, found }: TripStory): string {
  if (!planned) return found ? `You found ${things(found)} to do along the way.` : "You took it as it came.";
  const did =
    done !== planned
      ? `${done} of ${things(planned)}`
      : planned === 1
        ? "the one thing you planned"
        : `all ${things(planned)}`;
  return `You did ${did}${found ? `, and found ${found} along the way` : ""}.`;
}
