import type { FlightEndpointDTO, ItemType, LatLon, MoneyDTO, PlanItemDTO } from "./dto";
import type { ItemInput } from "./schemas";

export const ITEM_FIELDS = [
  "type",
  "title",
  "location",
  "notes",
  "links",
  "mapUrl",
  "bookingStatus",
  "bookingDueDate",
  "plannedPrice",
  "paidPrice",
  "confirmationRef",
  "localDate",
  "localTime",
  "timeZone",
  "timeDisambiguation",
  "durationMinutes",
  "plannedDepartureDate",
  "airline",
  "flightNumber",
  "departure",
  "arrival",
] as const;
export type ItemField = (typeof ITEM_FIELDS)[number];

export const TRIP_FIELDS = [
  "title",
  "destination",
  "startDate",
  "endDate",
  "timeZone",
  "budget",
  "atlasLocation",
] as const;
export type TripField = (typeof TRIP_FIELDS)[number];
export type TripFields = {
  title: string;
  destination: string;
  startDate: string;
  endDate: string;
  timeZone: string;
  budget: MoneyDTO | null;
  atlasLocation: LatLon | null;
};

const SCHEDULE: Record<"flight" | "other", ItemField[]> = {
  flight: ["plannedDepartureDate", "airline", "flightNumber", "departure", "arrival"],
  other: ["localDate", "localTime", "timeZone", "timeDisambiguation", "durationMinutes"],
};
const EMPTY_EP = { airportCode: null, localDateTime: null, timeZone: null, timeDisambiguation: null };
const EMPTY_SCHEDULE: Record<"flight" | "other", Record<string, unknown>> = {
  flight: { plannedDepartureDate: null, airline: null, flightNumber: null, departure: EMPTY_EP, arrival: EMPTY_EP },
  other: { localDate: null, localTime: null, timeZone: null, timeDisambiguation: null, durationMinutes: null },
};
const kind = (type: unknown): "flight" | "other" => (type === "flight" ? "flight" : "other");
const epOf = (e: FlightEndpointDTO) => ({
  airportCode: e.airportCode,
  localDateTime: e.localDateTime,
  timeZone: e.timeZone,
  timeDisambiguation: e.timeDisambiguation,
});

export function itemInputOf(dto: PlanItemDTO): ItemInput {
  const base = {
    title: dto.title,
    location: dto.location,
    notes: dto.notes,
    links: dto.links,
    mapUrl: dto.mapUrl,
    bookingStatus: dto.bookingStatus,
    bookingDueDate: dto.bookingDueDate,
    plannedPrice: dto.plannedPrice
      ? { amount: dto.plannedPrice.amount, currency: dto.plannedPrice.currency, label: dto.plannedPrice.label }
      : null,
    paidPrice: dto.paidPrice
      ? {
          amount: dto.paidPrice.amount,
          currency: dto.paidPrice.currency,
          paidDate: dto.paidPrice.paidDate,
          ...(dto.paidPrice.paidByUserId ? { paidByUserId: dto.paidPrice.paidByUserId } : {}),
        }
      : null,
    confirmationRef: dto.confirmationRef,
  };
  if (dto.type === "flight") {
    const f = dto.flightDetails!;
    return {
      ...base,
      type: "flight",
      plannedDepartureDate: f.plannedDepartureDate,
      airline: f.airline,
      flightNumber: f.flightNumber,
      departure: epOf(f.departure),
      arrival: epOf(f.arrival),
    };
  }
  return {
    ...base,
    type: dto.type as Exclude<ItemType, "flight">,
    localDate: dto.localDate,
    localTime: dto.localTime,
    timeZone: dto.timeZone,
    timeDisambiguation: dto.timeDisambiguation,
    durationMinutes: dto.durationMinutes,
  };
}

export const tripFieldsOf = (t: TripFields): TripFields => ({
  title: t.title,
  destination: t.destination,
  startDate: t.startDate,
  endDate: t.endDate,
  timeZone: t.timeZone,
  budget: t.budget ? { amount: t.budget.amount, currency: t.budget.currency } : null,
  atlasLocation: t.atlasLocation ? { latitude: t.atlasLocation.latitude, longitude: t.atlasLocation.longitude } : null,
});

function stable(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === "object")
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, stable((v as Record<string, unknown>)[k])]),
    );
  return v === undefined ? null : v;
}

export const sameValue = (a: unknown, b: unknown) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));

export function mergeFields<T extends object>(
  current: T,
  changes: Record<string, unknown>,
  base: Record<string, unknown>,
) {
  const now = current as Record<string, unknown>;
  const conflicts = Object.keys(changes).filter((k) => !sameValue(base[k], now[k]));
  return { merged: conflicts.length ? { ...now } : { ...now, ...changes }, conflicts };
}

export function mergeItemFields(current: ItemInput, changes: Record<string, unknown>, base: Record<string, unknown>) {
  const result = mergeFields(current, changes, base);
  if (result.conflicts.length) return result;
  const [from, to] = [kind(current.type), kind(result.merged.type)];
  if (from === to) return result;
  const merged = { ...result.merged };
  for (const key of SCHEDULE[from]) delete merged[key];
  for (const [key, empty] of Object.entries(EMPTY_SCHEDULE[to])) if (!(key in changes)) merged[key] = empty;
  return { merged, conflicts: [] };
}
