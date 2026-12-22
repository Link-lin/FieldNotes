import type { PlanItemDTO, TripSummaryDTO } from "./dto";
import { isInPlan } from "./outcome";

/** The dated flights as one route line, "SFO → HNL → OGG"; a gap between segments starts a new run. */
export function flightRoute(items: PlanItemDTO[]): string | null {
  const runs: string[][] = [];
  for (const i of items.filter(isInPlan)) {
    const dep = i.flightDetails?.departure.airportCode;
    const arr = i.flightDetails?.arrival.airportCode;
    if (!i.timelineDate || !dep || !arr) continue;
    const run = runs[runs.length - 1];
    if (run && run[run.length - 1] === dep) run.push(arr);
    else runs.push([dep, arr]);
  }
  return runs.length ? runs.map((run) => run.join(" → ")).join(" · ") : null;
}

/** DASH-7 / TRIP-5: ongoing trip (earliest start), else next upcoming trip (earliest start), else null. */
export function selectStatusTrip(trips: TripSummaryDTO[]): TripSummaryDTO | null {
  const byStart = (a: TripSummaryDTO, b: TripSummaryDTO) =>
    a.startDate < b.startDate ? -1 : a.startDate > b.startDate ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  const ongoing = trips.filter((t) => t.status === "ongoing").sort(byStart)[0];
  if (ongoing) return ongoing;
  return trips.filter((t) => t.status === "upcoming").sort(byStart)[0] ?? null;
}
