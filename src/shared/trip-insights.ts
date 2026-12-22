import type { PlanItemDTO, TripSummaryDTO } from "./dto";
import { haversineKm } from "./map-links";
import {
  dayHoursText,
  eventHours,
  hoursClaim,
  listingFor,
  placeMark,
  type ListedProblem,
  type OpeningHoursDTO,
} from "./opening-hours";
import { isInPlan } from "./outcome";
import { addDays, dateRange, isDate, isTime, resolveLocal } from "./time";

export const MAX_LODGING_NIGHTS = 60;
const [WEEKDAYS, MONTHS] = [
  ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
  ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
];
const sortAscii = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function comparePlanItems(a: PlanItemDTO, b: PlanItemDTO): number {
  const [da, db] = [a.timelineDate ?? "9999-99-99", b.timelineDate ?? "9999-99-99"];
  if (da !== db) return da < db ? -1 : 1;
  if (a.sortInstant && b.sortInstant && a.sortInstant !== b.sortInstant) return a.sortInstant < b.sortInstant ? -1 : 1;
  return a.sortInstant !== b.sortInstant ? (a.sortInstant ? -1 : 1) : sortAscii(a.createdAt, b.createdAt);
}

export function formatShortDay(date: string): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return `${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${d} ${MONTHS[m - 1]}`;
}

export type LodgingNight = Pick<PlanItemDTO, "title" | "location" | "bookingStatus"> & {
  itemId: string;
  nightIndex: number;
  totalNights: number;
  isCheckInDay: boolean;
};

export const lodgingNightsCount = (mins: number | null): number =>
  mins === null || mins <= 0 ? 1 : Math.min(MAX_LODGING_NIGHTS, Math.max(1, Math.round(mins / 1440)));

export function durationText(type: string, durationMinutes: number | null): string | null {
  if (!durationMinutes) return null;
  if (type !== "lodging") {
    const [h, m] = [Math.floor(durationMinutes / 60), durationMinutes % 60];
    return [h ? `${h} h` : "", m ? `${m} min` : ""].filter(Boolean).join(" ");
  }
  const nights = lodgingNightsCount(durationMinutes);
  return `${nights} ${nights === 1 ? "night" : "nights"}`;
}

export function computeLodgingByNight(items: readonly PlanItemDTO[]): Map<string, LodgingNight[]> {
  const byNight = new Map<string, LodgingNight[]>();
  for (const item of items.filter(isInPlan)) {
    if (item.type !== "lodging" || !item.timelineDate || !isDate(item.timelineDate)) continue;
    const totalNights = lodgingNightsCount(item.durationMinutes);
    for (let i = 0; i < totalNights; i++) {
      const date = i === 0 ? item.timelineDate : addDays(item.timelineDate, i);
      const { id: itemId, title, location, bookingStatus } = item;
      const entry = { itemId, title, location, bookingStatus, nightIndex: i + 1, totalNights, isCheckInDay: i === 0 };
      byNight.set(date, [...(byNight.get(date) ?? []), entry]);
    }
  }
  return byNight;
}

export const continuingLodgingForDate = (byNight: ReadonlyMap<string, readonly LodgingNight[]>, date: string) =>
  (byNight.get(date) ?? []).filter((stay) => stay.nightIndex > 1);

export type TripSanityWarningKind = "closed" | "overlap" | "missing_lodging" | "tight_transfer";
export type TripSanityWarning = {
  id: string;
  kind: TripSanityWarningKind;
  date: string;
  title: string;
  detail: string;
  itemIds: string[];
  /** PLAN-13: what the event's own row and the sky card say of it too. */
  listed?: ListedProblem;
};

export function resolveFlightArrivalMs(item: PlanItemDTO): number | null {
  const a = item.type === "flight" ? item.flightDetails?.arrival : null;
  if (!a?.localDateTime || !a.timeZone) return null;
  const r = resolveLocal(a.localDateTime.slice(0, 10), a.localDateTime.slice(11, 16), a.timeZone, a.timeDisambiguation);
  return r.ok ? r.epochMs : null;
}

/** Resolves display duration in minutes or arrival epoch for timeline/free-window sizing. */
export function resolveItemEndMs(
  item: PlanItemDTO,
  startMs: number,
  maxLodgingMins: number,
  maxOtherMins = 360,
): { endMs: number; mins: number | null } {
  if (item.type === "flight") {
    const arrMs = resolveFlightArrivalMs(item);
    return arrMs !== null && arrMs > startMs ? { endMs: arrMs, mins: null } : { endMs: startMs + 3_600_000, mins: 60 };
  }
  const raw = item.durationMinutes && item.durationMinutes > 0 ? item.durationMinutes : 60;
  const mins = item.type === "lodging" ? (maxLodgingMins === 60 || raw >= 720 ? 60 : raw) : Math.min(raw, maxOtherMins);
  return { endMs: startMs + mins * 60_000, mins };
}

type TimedSlot = { item: PlanItemDTO; startMs: number; endMs: number | null };
const compareSlots = (a: TimedSlot, b: TimedSlot) =>
  a.startMs - b.startMs || sortAscii(a.item.createdAt, b.item.createdAt) || sortAscii(a.item.id, b.item.id);
const KIND_ORDER: Record<TripSanityWarningKind, number> = {
  closed: 0,
  overlap: 1,
  tight_transfer: 2,
  missing_lodging: 3,
};

const startMsOf = (item: PlanItemDTO): number | null => {
  const ms = item.sortInstant ? Date.parse(item.sortInstant) : NaN;
  return Number.isFinite(ms) ? ms : null;
};

export function computeTripSanityChecks(
  trip: Pick<TripSummaryDTO, "startDate" | "endDate">,
  items: readonly PlanItemDTO[],
  options?: {
    routedDriveMinutes?: ReadonlyMap<string, number>;
    /** PLAN-13: the listed hours, checked for the events still to come at `nowMs`. */
    listed?: { hours: OpeningHoursDTO; today: string; nowMs: number };
  },
): TripSanityWarning[] {
  const warnings: TripSanityWarning[] = [];
  const [overlapByDate, nonFlightByDate, flightStarts] = [
    new Map<string, TimedSlot[]>(),
    new Map<string, TimedSlot[]>(),
    [] as number[],
  ];
  const push = (m: Map<string, TimedSlot[]>, d: string, item: PlanItemDTO, startMs: number, endMs: number | null) =>
    m.set(d, [...(m.get(d) ?? []), { item, startMs, endMs }]);
  const warn = (
    id: string,
    kind: TripSanityWarningKind,
    date: string,
    title: string,
    detail: string,
    itemIds: string[] = [],
    listed?: ListedProblem,
  ) => warnings.push({ id, kind, date, title, detail, itemIds, listed });

  for (const item of items.filter(isInPlan)) {
    const s = item.timelineDate && isDate(item.timelineDate) ? startMsOf(item) : null;
    if (s === null) continue;
    if (item.type === "flight") {
      flightStarts.push(s);
      const arr = resolveFlightArrivalMs(item);
      push(overlapByDate, item.timelineDate!, item, s, arr !== null && arr > s ? arr : null);
    } else {
      const end = item.durationMinutes && item.durationMinutes > 0 ? s + item.durationMinutes * 60_000 : null;
      push(nonFlightByDate, item.timelineDate!, item, s, end);
      if (item.type !== "lodging") push(overlapByDate, item.timelineDate!, item, s, end);
    }
  }

  if (options?.listed) {
    const { hours, today, nowMs } = options.listed;
    for (const item of items) {
      const { id, localDate: date, localTime: time } = item;
      const started = time !== null && (startMsOf(item) ?? nowMs) < nowMs;
      const said = date && date >= today && !started ? eventHours(hours, item) : null;
      if (!said) continue;
      const { name, note } = said;
      const day = formatShortDay(date!);
      const listing = listingFor(hours, item)!;
      const listed = listing.days[date!]!;
      warn(
        `closed:${date}:${time ?? ""}:${id}:${placeMark(listing.place)}`,
        "closed",
        date!,
        note.kind === "closes" ? hoursClaim(name, note) : `${name} looks closed ${time ? `at ${time}` : `on ${day}`}`,
        `OpenStreetMap lists ${listed.length ? dayHoursText(listed) : "it as closed"} on ${day}. That can be out of date, so check with the place.`,
        [id],
        said,
      );
    }
  }

  for (const [date, slots] of overlapByDate) {
    slots.sort(compareSlots);
    for (let i = 0; i < slots.length; i++) {
      const a = slots[i]!;
      for (let j = i + 1; j < slots.length; j++) {
        const b = slots[j]!;
        const same = a.startMs === b.startMs;
        if (!same && !(a.endMs !== null && b.startMs < a.endMs)) continue;
        const end = b.endMs !== null ? Math.min(a.endMs!, b.endMs) : a.endMs!;
        const ovMin = Math.max(1, Math.round((end - b.startMs) / 60_000));
        const [ta, tb] = [a.item.title, b.item.title];
        const detail = same
          ? `"${ta}" and "${tb}" start at the same time.`
          : `"${ta}" overlaps with "${tb}" by ${ovMin} min.`;
        warn(`overlap:${date}:${a.item.id}:${b.item.id}`, "overlap", date, `Overlap: ${ta} & ${tb}`, detail, [
          a.item.id,
          b.item.id,
        ]);
      }
    }
  }

  if (isDate(trip.startDate) && isDate(trip.endDate) && trip.startDate < trip.endDate) {
    const lodgingByNight = computeLodgingByNight(items);
    dateRange(trip.startDate, addDays(trip.endDate, -1)).forEach((date, idx) => {
      if (lodgingByNight.get(date)?.length) return;
      const label = formatShortDay(date);
      warn(
        `missing_lodging:${date}`,
        "missing_lodging",
        date,
        `No lodging planned for Night ${idx + 1} (${label})`,
        `No stay covers the night of ${label}.`,
      );
    });
  }

  for (const [date, slots] of nonFlightByDate) {
    slots.sort(compareSlots);
    for (let i = 0; i < slots.length - 1; i++) {
      const [a, b] = [slots[i]!, slots[i + 1]!];
      const [ca, cb] = [a.item.coordinates, b.item.coordinates];
      if (!ca || !cb || a.endMs === null) continue;
      const gapMs = b.startMs - a.endMs;
      if (gapMs < 0 || flightStarts.some((d) => d >= a.endMs! && d <= b.startMs)) continue;
      const gapMin = Math.round(gapMs / 60_000);
      const km = haversineKm([ca.latitude, ca.longitude], [cb.latitude, cb.longitude]);
      const routed = options?.routedDriveMinutes?.get(`${a.item.id}->${b.item.id}`);
      const [ta, tb] = [a.item.title, b.item.title];
      const between = `between "${ta}" and "${tb}".`;
      let msg: [string, string] | null = null;
      if (routed !== undefined && Number.isFinite(routed) && routed >= 0) {
        const dMin = Math.round(routed);
        if ((dMin >= 15 || km >= 10) && (dMin > gapMin || (gapMin < 45 && dMin >= gapMin - 5)))
          msg = [
            `~${dMin} min drive in ${gapMin} min`,
            `Estimated ~${dMin} min drive ${gapMin === 0 ? "with no buffer" : `in a ${gapMin} min gap`} ${between}`,
          ];
      } else if (gapMs < 45 * 60_000 && km >= 25) {
        const rKm = Math.round(km);
        msg = [
          `~${rKm} km in ${gapMin} min`,
          `Straight-line distance is ~${rKm} km with ${gapMin === 0 ? "no buffer" : `${gapMin} min`} ${between}`,
        ];
      }
      if (msg)
        warn(
          `tight_transfer:${date}:${a.item.id}:${b.item.id}`,
          "tight_transfer",
          date,
          `Tight transfer: ${msg[0]} between ${ta} and ${tb}`,
          msg[1],
          [a.item.id, b.item.id],
        );
    }
  }
  return warnings.sort(
    (a, b) => sortAscii(a.date, b.date) || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || sortAscii(a.id, b.id),
  );
}

export type DayFreeWindow = {
  afterItemId: string;
  beforeItemId: string;
  startLocalTime: string;
  endLocalTime: string;
  gapMinutes: number;
};
const toMins = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const toHhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const hmMins = (t: string | null | undefined) => (t && isTime(t) ? toMins(t) : null);

export function computeDayFreeWindows(dayItems: readonly PlanItemDTO[], minGapMinutes = 180): DayFreeWindow[] {
  const slots = dayItems.filter(isInPlan).flatMap((item) => {
    const startMs = startMsOf(item);
    if (startMs === null) return [];
    const fd = item.type === "flight" ? item.flightDetails : null;
    const startLocalMin = hmMins(fd ? fd.departure.localDateTime?.slice(11, 16) : item.localTime);
    const { endMs, mins } = resolveItemEndMs(item, startMs, 60, 360);
    const arrDt = fd && mins === null ? fd.arrival.localDateTime : null;
    const endLocalMin =
      startLocalMin !== null && mins !== null
        ? startLocalMin + mins
        : arrDt?.slice(0, 10) === item.timelineDate
          ? hmMins(arrDt?.slice(11, 16))
          : null;
    return [{ item, startMs, endMs, startLocalMin, endLocalMin }];
  });
  if (slots.length < 2) return [];
  slots.sort(compareSlots);

  const windows: DayFreeWindow[] = [];
  let cur = slots[0]!;
  for (const next of slots.slice(1)) {
    if (next.startMs < cur.endMs) {
      if (next.endMs > cur.endMs) cur = next;
      continue;
    }
    const gapMinutes = Math.round((next.startMs - cur.endMs) / 60_000);
    const [endM, startM] = [cur.endLocalMin, next.startLocalMin];
    const [oStart, oEnd] = endM !== null && startM !== null ? [Math.max(endM, 480), Math.min(startM, 1260)] : [0, 0];
    const ok =
      gapMinutes >= minGapMinutes && endM !== null && endM < 1440 && startM! > endM && oEnd - oStart >= minGapMinutes;
    if (ok) {
      windows.push({
        afterItemId: cur.item.id,
        beforeItemId: next.item.id,
        startLocalTime: toHhmm(endM),
        endLocalTime: toHhmm(startM!),
        gapMinutes,
      });
    }
    cur = next;
  }
  return windows;
}
