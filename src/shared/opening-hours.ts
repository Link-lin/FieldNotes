import type { PlanItemDTO } from "./dto";
import { isOpen } from "./outcome";
import { placeWords } from "./places";
import { addDays, dateRange } from "./time";

/**
 * PLAN-13: one stretch a place is listed as open, in minutes from the midnight its day starts at. Past 1440 it runs on
 * into the next morning. `sure` is false where the listing does not say when it ends.
 */
export type OpenStretch = { from: number; to: number; sure: boolean };
/** The listed hours of one event's place. A date that is missing is not known. */
export type ListingDTO = { place: string; url: string; days: Record<string, OpenStretch[]> };
/** By event id. */
export type OpeningHoursDTO = Record<string, ListingDTO>;

/** What a listing has against a time. `closes` is the one where the place is open when the event starts. */
export type HoursNote =
  | { kind: "closedDay" }
  | { kind: "opens"; at: number }
  | { kind: "between"; from: number; to: number }
  | { kind: "closedFrom"; at: number }
  | { kind: "closes"; at: number };

const DAY_MIN = 24 * 60;
/** How late into the next morning a day's hours can run on. */
export const NIGHT_ENDS_MIN = 6 * 60;
/** Closing this long before an event is over is worth saying. */
const SHORT_BY_MIN = 15;

type Placed = Pick<PlanItemDTO, "type" | "location" | "coordinates" | "localDate" | "outcome">;

/**
 * The place an event's hours are looked up for: meals and activities with a pin, a place name and a date. A street
 * address names no place, and the title stays here: it can name a person. `key` changes with the name and the pin.
 */
export function hoursPlace(item: Placed) {
  const at = item.coordinates;
  const name = item.location?.split(",")[0]?.trim();
  if ((item.type !== "meal" && item.type !== "activity") || !at || !name || !item.localDate || !isOpen(item))
    return null;
  if (/^\d/.test(name)) return null;
  const key = `${placeWords(name).join(" ")}|${at.latitude.toFixed(4)}|${at.longitude.toFixed(4)}`;
  return { name, latitude: at.latitude, longitude: at.longitude, key };
}

/** The listing that still speaks of this event: not one looked up before it was renamed or moved elsewhere. */
export function listingFor(listings: OpeningHoursDTO, item: Placed & Pick<PlanItemDTO, "id">) {
  const place = hoursPlace(item);
  const listing = listings[item.id];
  return place && listing?.place === place.key ? { ...listing, name: place.name } : null;
}

/** How far ahead every place's hours are carried: a trip can be over a year long, and no one swaps days that far. */
const AHEAD_DAYS = 60;

/** The dates a trip's listings are needed for, with the one before the first, whose night may run into it. */
export function listedDates({ startDate, endDate }: { startDate: string; endDate: string }, today: string) {
  const first = today > startDate ? today : startDate;
  const [end, far] = [addDays(endDate, 1), addDays(first, AHEAD_DAYS)];
  return dateRange(addDays(first, -1), end < far ? end : far);
}

/** Stretches that meet or overlap are one. */
function joined(stretches: readonly OpenStretch[]): OpenStretch[] {
  const all: OpenStretch[] = [];
  for (const next of [...stretches].sort((a, b) => a.from - b.from || a.to - b.to)) {
    const last = all.at(-1);
    if (!last || next.from > last.to) all.push({ ...next });
    else if (next.to >= last.to) {
      last.to = next.to;
      last.sure = next.sure;
    }
  }
  return all;
}

/**
 * What the listed hours of a place have against being there at `time` on `date` for `length` minutes, or null: when it
 * is listed as open, or nothing is known. Without a time only a day without hours counts.
 */
export function hoursNote(
  { days }: Pick<ListingDTO, "days">,
  date: string,
  time: string | null,
  length: number | null,
): HoursNote | null {
  const own = days[date];
  if (!own) return null;
  if (time === null) return own.length ? null : { kind: "closedDay" };
  const at = Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
  const around = [-1, 0, 1].flatMap((offset) =>
    (days[offset ? addDays(date, offset) : date] ?? []).map((s) => ({
      ...s,
      from: s.from + offset * DAY_MIN,
      to: s.to + offset * DAY_MIN,
    })),
  );
  const open = joined(around).find((s) => s.from <= at && at < s.to);
  if (open) {
    const short = open.sure && length !== null && at + length - open.to >= SHORT_BY_MIN;
    return short ? { kind: "closes", at: open.to } : null;
  }
  // In the small hours the night before may still be running, and nothing is known of it.
  if (at < NIGHT_ENDS_MIN && !days[addDays(date, -1)]) return null;
  if (!own.length) return { kind: "closedDay" };
  const before = own.findLast((s) => s.to <= at);
  const after = own.find((s) => s.from > at);
  if (before && after) return { kind: "between", from: before.to, to: after.from };
  if (before) return { kind: "closedFrom", at: before.to };
  return after ? { kind: "opens", at: after.from } : null;
}

type Timed = Placed & Pick<PlanItemDTO, "id" | "localTime" | "durationMinutes">;

/** What a place's listing has against an event there. */
export type ListedProblem = { name: string; note: HoursNote };

/** What to say of an event, at its own date and time or a proposed one. */
export function eventHours(
  listings: OpeningHoursDTO,
  item: Timed,
  at: { date: string | null; time: string | null } = { date: item.localDate, time: item.localTime },
): ListedProblem | null {
  const listing = listingFor(listings, item);
  const note = listing && at.date ? hoursNote(listing, at.date, at.time, item.durationMinutes) : null;
  return note && { name: listing!.name, note };
}

/** A time of day; the midnight a day ends on is 24:00. */
const clock = (minutes: number) => {
  const of = minutes === DAY_MIN ? DAY_MIN : minutes % DAY_MIN;
  return `${String(Math.floor(of / 60)).padStart(2, "0")}:${String(of % 60).padStart(2, "0")}`;
};

function phrase(note: HoursNote): string {
  switch (note.kind) {
    case "closedDay":
      return "listed as closed that day";
    case "opens":
      return `listed to open at ${clock(note.at)}`;
    case "between":
      return `listed as closed ${clock(note.from)} to ${clock(note.to)}`;
    case "closedFrom":
      return `listed as closed from ${clock(note.at)}`;
    case "closes":
      return `listed to close at ${clock(note.at)}`;
  }
}

/** "Listed to open at 17:00", for where the place is already named. */
export const hoursText = (note: HoursNote) => `L${phrase(note).slice(1)}`;
/** "Kauaʻi Museum is listed to close at 16:00" */
export const hoursClaim = (name: string, note: HoursNote) => `${name} is ${phrase(note)}`;
export const hoursSentence = (name: string, note: HoursNote) => `${hoursClaim(name, note)}.`;

/** A day's listed hours: "11:00 to 14:00 and 17:00 to 22:00". */
export function dayHoursText(stretches: readonly OpenStretch[]): string {
  if (!stretches.length) return "closed";
  if (stretches.some((s) => s.sure && s.from === 0 && s.to >= DAY_MIN)) return "open 24 hours";
  return stretches.map((s) => (s.sure ? `${clock(s.from)} to ${clock(s.to)}` : `from ${clock(s.from)}`)).join(" and ");
}

/** A short mark of the place a listing is for, to tell one place from another inside an id. */
export function placeMark(key: string): string {
  let hash = 0x811c9dc5;
  for (const char of key) hash = Math.imul(hash ^ char.codePointAt(0)!, 0x01000193);
  return (hash >>> 0).toString(36);
}
