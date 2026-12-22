import "server-only";
import type { Insertable } from "kysely";
import type { PlanItemRow, PlanItemsTable } from "@/server/core/db/schema";
import { flightReadyToBook } from "@/shared/booking";
import type { FieldError } from "@/shared/dto";
import { cleanMapUrl, coordinatesFromMapUrl, mapLinkFromInput } from "@/shared/map-links";
import { trimAmount } from "@/shared/money";
import { itemInputSchema, toFieldErrors, type ItemInput } from "@/shared/schemas";
import { resolveLocal } from "@/shared/time";

export type Values = Omit<Insertable<PlanItemsTable>, "trip_id" | "source">;

/** Domain checks that need time-zone data: gaps, repeated times, arrival after departure. */
export function scheduleErrors(input: ItemInput, tripZone: string): FieldError[] {
  const errors: FieldError[] = [];
  const check = (date: string, time: string, zone: string, choice: "earlier" | "later" | null, path: string) => {
    const r = resolveLocal(date, time, zone, choice);
    if (!r.ok && r.reason === "gap")
      errors.push({
        path,
        code: "nonexistent_local_time",
        message: `${time} doesn't exist on ${date} in ${zone} (clocks change). Pick another time.`,
      });
    if (!r.ok && r.reason === "ambiguous")
      errors.push({
        path: path.replace(/local(Date)?Time$/, "timeDisambiguation"),
        code: "ambiguous_local_time",
        message: `${time} happens twice on ${date} in ${zone}. Choose the earlier or later one.`,
      });
    return r.ok ? r.epochMs : null;
  };
  if (input.type === "flight") {
    const [dep, arr] = ([input.departure, input.arrival] as const).map((ep, idx) =>
      ep.localDateTime && ep.timeZone
        ? check(
            ep.localDateTime.slice(0, 10),
            ep.localDateTime.slice(11),
            ep.timeZone,
            ep.timeDisambiguation,
            `${idx ? "arrival" : "departure"}.localDateTime`,
          )
        : null,
    );
    if (dep !== null && arr !== null && arr! <= dep!)
      errors.push({
        path: "arrival.localDateTime",
        code: "arrival_before_departure",
        message: "Arrival must be after departure.",
      });
  } else if (input.localDate && input.localTime) {
    check(input.localDate, input.localTime, input.timeZone ?? tripZone, input.timeDisambiguation, "localTime");
  }
  return errors;
}

type FlightCols =
  | "type"
  | "departure_airport_code"
  | "departure_local_datetime"
  | "departure_time_zone"
  | "arrival_airport_code"
  | "arrival_local_datetime"
  | "arrival_time_zone";

export const canMarkBooked = (r: Pick<PlanItemRow, FlightCols>): boolean =>
  r.type !== "flight" ||
  flightReadyToBook({
    departure: {
      airportCode: r.departure_airport_code,
      localDateTime: r.departure_local_datetime,
      timeZone: r.departure_time_zone,
    },
    arrival: {
      airportCode: r.arrival_airport_code,
      localDateTime: r.arrival_local_datetime,
      timeZone: r.arrival_time_zone,
    },
  });

type MapColumns = {
  map_url: string | null;
  latitude: string | null;
  longitude: string | null;
  pin_source: "lookup" | null;
};
const NO_PIN: MapColumns = { map_url: null, latitude: null, longitude: null, pin_source: null };

function mapFields(input: ItemInput, cur: PlanItemRow | null): MapColumns | FieldError {
  const kept = cur
    ? { map_url: cur.map_url, latitude: cur.latitude, longitude: cur.longitude, pin_source: cur.pin_source }
    : null;
  if (kept && (input.mapUrl ?? null) === kept.map_url) return kept;
  if (!input.mapUrl) return NO_PIN;
  const clean = cleanMapUrl(mapLinkFromInput(input.mapUrl));
  if (!clean)
    return {
      path: "mapUrl",
      code: "invalid_url",
      message:
        "Use a full https link (at most 2048 characters) without a user name, or coordinates such as 35.0116, 135.7681.",
    };
  if (kept && clean === kept.map_url) return kept;
  const c = coordinatesFromMapUrl(clean);
  return {
    map_url: clean,
    latitude: c ? c[0].toFixed(5) : null,
    longitude: c ? c[1].toFixed(5) : null,
    pin_source: null,
  };
}

const BOOKKEEPING = new Set([
  "id",
  "trip_id",
  "version",
  "created_at",
  "updated_at",
  "deleted_at",
  "reviewed_at",
  "outcome",
  "person_edited_at",
  "is_copy",
]);

export const contentChanged = (before: PlanItemRow, after: PlanItemRow): boolean =>
  (Object.keys(after) as Array<keyof PlanItemRow>).some(
    (k) => !BOOKKEEPING.has(k) && JSON.stringify(before[k]) !== JSON.stringify(after[k]),
  );

export const placeChanged = (
  input: Pick<ItemInput, "location">,
  current: Pick<PlanItemRow, "location"> | null,
): boolean => !current || (input.location ?? "").trim() !== (current.location ?? "").trim();

function priceFields(input: ItemInput, cur: PlanItemRow | null, confirmPrice: boolean) {
  const p = input.plannedPrice;
  if (!p) return { planned_amount: null, planned_currency: null, price_label: null, price_source: null };
  const unchangedAi =
    cur?.price_source === "ai" &&
    cur.planned_amount !== null &&
    trimAmount(cur.planned_amount) === trimAmount(p.amount) &&
    cur.planned_currency === p.currency &&
    cur.price_label === p.label;
  return {
    planned_amount: p.amount,
    planned_currency: p.currency,
    price_label: p.label,
    price_source: unchangedAi && !confirmPrice ? ("ai" as const) : ("owner" as const),
  };
}

const NULL_NON_FLIGHT = {
  local_date: null,
  local_time: null,
  time_zone: null,
  time_disambiguation: null,
  duration_minutes: null,
};
const NULL_FLIGHT = {
  planned_departure_date: null,
  airline: null,
  flight_number: null,
  departure_airport_code: null,
  departure_local_datetime: null,
  departure_time_zone: null,
  departure_disambiguation: null,
  arrival_airport_code: null,
  arrival_local_datetime: null,
  arrival_time_zone: null,
  arrival_disambiguation: null,
};

const minuteOf = (v: string | null | undefined) => (v ? v.replace(" ", "T").slice(0, v.includes("-") ? 16 : 5) : null);
const START_COLUMNS = ["local_date", "local_time", "planned_departure_date", "departure_local_datetime"] as const;

/** PLAN-11: giving a done or skipped event a new date or time puts it back in the plan. */
export const outcomeAfter = (current: PlanItemRow, next: Pick<Values, (typeof START_COLUMNS)[number]>) =>
  START_COLUMNS.every((k) => minuteOf(current[k]) === minuteOf(next[k])) ? current.outcome : null;

export function toValues(input: ItemInput, current: PlanItemRow | null, confirmPrice = false): Values | FieldError {
  const values = columnValues(input, current, confirmPrice);
  if ("path" in values || !current) return values;
  return { ...values, outcome: outcomeAfter(current, values) };
}

function columnValues(input: ItemInput, current: PlanItemRow | null, confirmPrice: boolean): Values | FieldError {
  let map = mapFields(input, current);
  if ("path" in map) return map;
  if (current && map.pin_source === "lookup" && placeChanged(input, current)) map = NO_PIN;
  const base = {
    type: input.type,
    title: input.title,
    location: input.location,
    notes: input.notes,
    links: JSON.stringify(input.links),
    ...map,
    booking_status: input.bookingStatus,
    booking_due_date: input.bookingStatus === "needs_booking" ? input.bookingDueDate : null,
    ...priceFields(input, current, confirmPrice),
    paid_amount: input.paidPrice ? input.paidPrice.amount : null,
    paid_currency: input.paidPrice ? input.paidPrice.currency : null,
    paid_date: input.paidPrice ? input.paidPrice.paidDate : null,
    paid_by_user_id: input.paidPrice ? (input.paidPrice.paidByUserId ?? null) : null,
    confirmation_ref: input.confirmationRef ?? null,
  };
  if (input.type === "flight") {
    return {
      ...base,
      ...NULL_NON_FLIGHT,
      planned_departure_date: input.departure.localDateTime ? null : input.plannedDepartureDate,
      airline: input.airline,
      flight_number: input.flightNumber,
      departure_airport_code: input.departure.airportCode,
      departure_local_datetime: input.departure.localDateTime,
      departure_time_zone: input.departure.timeZone,
      departure_disambiguation: input.departure.localDateTime ? input.departure.timeDisambiguation : null,
      arrival_airport_code: input.arrival.airportCode,
      arrival_local_datetime: input.arrival.localDateTime,
      arrival_time_zone: input.arrival.timeZone,
      arrival_disambiguation: input.arrival.localDateTime ? input.arrival.timeDisambiguation : null,
    };
  }
  return {
    ...base,
    ...NULL_FLIGHT,
    local_date: input.localDate,
    local_time: input.localDate ? input.localTime : null,
    time_zone: input.timeZone,
    time_disambiguation: input.localTime ? input.timeDisambiguation : null,
    duration_minutes: input.durationMinutes,
  };
}

export function validateItemValues(
  candidate: unknown,
  tripZone: string,
  current: PlanItemRow | null = null,
  confirmPrice = false,
): { ok: true; data: ItemInput; values: Values } | { ok: false; errors: FieldError[] } {
  const parsed = itemInputSchema.safeParse(candidate);
  if (!parsed.success) return { ok: false, errors: toFieldErrors(parsed.error) };
  const errs = scheduleErrors(parsed.data, tripZone);
  if (errs.length) return { ok: false, errors: errs };
  const values = toValues(parsed.data, current, confirmPrice);
  return "path" in values ? { ok: false, errors: [values] } : { ok: true, data: parsed.data, values };
}
