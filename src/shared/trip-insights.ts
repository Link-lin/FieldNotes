import type { BookingStatus, PlanItemDTO, TripSummaryDTO } from "./dto";
import { haversineKm } from "./map-links";
import { addDays, dateRange, isDate, isTime, resolveLocal } from "./time";

/**
 * Pure shared itinerary insights engine (PLAN-6 nightly lodging spans, PLAN-8 sanity checks,
 * IDEA-3 daylight free-window detection). Runs identically in browser and server with zero locale/ICU divergence.
 */

export const MAX_LODGING_NIGHTS = 60;

/** Timeline order (PLAN-1): by date, timed items by instant, then untimed; creation order breaks ties. */
export function comparePlanItems(a: PlanItemDTO, b: PlanItemDTO): number {
  const da = a.timelineDate ?? "9999-99-99";
  const dbb = b.timelineDate ?? "9999-99-99";
  if (da !== dbb) return da < dbb ? -1 : 1;
  if (a.sortInstant && b.sortInstant && a.sortInstant !== b.sortInstant) return a.sortInstant < b.sortInstant ? -1 : 1;
  if (a.sortInstant && !b.sortInstant) return -1;
  if (!a.sortInstant && b.sortInstant) return 1;
  return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0;
}
const TIGHT_TRANSFER_MAX_GAP_MS = 45 * 60_000;
const TIGHT_TRANSFER_MIN_KM = 25;

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

function formatShortDay(date: string): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${WEEKDAYS[wd]} ${d} ${MONTHS[m - 1]}`;
}

export type LodgingNight = {
  itemId: string;
  title: string;
  location: string | null;
  bookingStatus: BookingStatus;
  nightIndex: number; // 1-based
  totalNights: number;
  isCheckInDay: boolean;
};

/** Derives covered nights for a lodging item from its duration (default 1 night, capped at MAX_LODGING_NIGHTS). */
export function lodgingNightsCount(durationMinutes: number | null): number {
  if (durationMinutes === null || durationMinutes <= 0) return 1;
  return Math.min(MAX_LODGING_NIGHTS, Math.max(1, Math.round(durationMinutes / 1440)));
}

/** How a timeline line states an event's length: nights for a stay (PLAN-6), minutes otherwise. */
export function durationText(type: string, durationMinutes: number | null): string | null {
  if (!durationMinutes) return null;
  if (type !== "lodging") return `${durationMinutes} min`;
  const nights = lodgingNightsCount(durationMinutes);
  return `${nights} ${nights === 1 ? "night" : "nights"}`;
}

/**
 * PLAN-6: maps each covered night date (`YYYY-MM-DD`) to the lodging stay(s) covering that night.
 * Night 1 is the check-in day (`timelineDate`); Nights 2..N are continuing nights.
 */
export function computeLodgingByNight(items: readonly PlanItemDTO[]): Map<string, LodgingNight[]> {
  const byNight = new Map<string, LodgingNight[]>();
  for (const item of items) {
    if (item.type !== "lodging" || !item.timelineDate || !isDate(item.timelineDate)) continue;
    const totalNights = lodgingNightsCount(item.durationMinutes);
    for (let i = 0; i < totalNights; i++) {
      const date = i === 0 ? item.timelineDate : addDays(item.timelineDate, i);
      const entry: LodgingNight = {
        itemId: item.id,
        title: item.title,
        location: item.location,
        bookingStatus: item.bookingStatus,
        nightIndex: i + 1,
        totalNights,
        isCheckInDay: i === 0,
      };
      const existing = byNight.get(date);
      if (existing) existing.push(entry);
      else byNight.set(date, [entry]);
    }
  }
  return byNight;
}

/**
 * PLAN-6: returns continuing lodging stays (`nightIndex > 1`) for a date so Days 2..N show a quiet
 * "Staying at: …" indicator without duplicating the check-in card on Day 1.
 */
export function continuingLodgingForDate(
  lodgingByNight: ReadonlyMap<string, readonly LodgingNight[]>,
  date: string,
): LodgingNight[] {
  return (lodgingByNight.get(date) ?? []).filter((stay) => stay.nightIndex > 1);
}

export type TripSanityWarningKind = "overlap" | "missing_lodging" | "tight_transfer";

export type TripSanityWarning = {
  id: string;
  kind: TripSanityWarningKind;
  date: string;
  title: string;
  detail: string;
  itemIds: string[];
};

/** Resolves a flight's arrival instant in epoch milliseconds, or null when incomplete/invalid. */
export function resolveFlightArrivalMs(item: PlanItemDTO): number | null {
  if (item.type !== "flight" || !item.flightDetails) return null;
  const arr = item.flightDetails.arrival;
  if (!arr.localDateTime || !arr.timeZone) return null;
  const resolved = resolveLocal(
    arr.localDateTime.slice(0, 10),
    arr.localDateTime.slice(11, 16),
    arr.timeZone,
    arr.timeDisambiguation,
  );
  return resolved.ok ? resolved.epochMs : null;
}

type TimedSlot = {
  item: PlanItemDTO;
  startMs: number;
  endMs: number | null;
};

function compareSlots(a: TimedSlot, b: TimedSlot): number {
  if (a.startMs !== b.startMs) return a.startMs - b.startMs;
  if (a.item.createdAt !== b.item.createdAt) return a.item.createdAt < b.item.createdAt ? -1 : 1;
  return a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0;
}

const KIND_ORDER: Record<TripSanityWarningKind, number> = {
  overlap: 0,
  tight_transfer: 1,
  missing_lodging: 2,
};

/**
 * PLAN-8: detects non-blocking schedule warnings across a trip:
 * 1. `overlap`: timed non-lodging items on the same day with overlapping intervals or identical start instants.
 * 2. `missing_lodging`: uncovered nights (`startDate .. endDate - 1`) on multi-day trips.
 * 3. `tight_transfer`: consecutive timed non-flight items on the same day separated by an insufficient buffer
 *    (using routed drive minutes when supplied, or falling back to `< 45 min` and `>= 25 km` straight-line).
 */
export function computeTripSanityChecks(
  trip: Pick<TripSummaryDTO, "startDate" | "endDate">,
  items: readonly PlanItemDTO[],
  options?: { routedDriveMinutes?: ReadonlyMap<string, number> },
): TripSanityWarning[] {
  const warnings: TripSanityWarning[] = [];

  // Group timed items by timelineDate for overlap and tight-transfer checks.
  const overlapSlotsByDate = new Map<string, TimedSlot[]>();
  const nonFlightSlotsByDate = new Map<string, TimedSlot[]>();
  const flightStartMsAll: number[] = [];

  for (const item of items) {
    if (!item.timelineDate || !isDate(item.timelineDate) || !item.sortInstant) continue;
    const startMs = Date.parse(item.sortInstant);
    if (!Number.isFinite(startMs)) continue;

    if (item.type === "flight") {
      flightStartMsAll.push(startMs);
      const arrMs = resolveFlightArrivalMs(item);
      const endMs = arrMs !== null && arrMs > startMs ? arrMs : null;
      const list = overlapSlotsByDate.get(item.timelineDate);
      const slot: TimedSlot = { item, startMs, endMs };
      if (list) list.push(slot);
      else overlapSlotsByDate.set(item.timelineDate, [slot]);
      continue;
    }

    const endMs =
      item.durationMinutes !== null && item.durationMinutes > 0 ? startMs + item.durationMinutes * 60_000 : null;
    const slot: TimedSlot = { item, startMs, endMs };

    const nfList = nonFlightSlotsByDate.get(item.timelineDate);
    if (nfList) nfList.push(slot);
    else nonFlightSlotsByDate.set(item.timelineDate, [slot]);

    if (item.type !== "lodging") {
      const ovList = overlapSlotsByDate.get(item.timelineDate);
      if (ovList) ovList.push(slot);
      else overlapSlotsByDate.set(item.timelineDate, [slot]);
    }
  }

  // 1. Overlaps
  for (const [date, slots] of overlapSlotsByDate) {
    slots.sort(compareSlots);
    for (let i = 0; i < slots.length; i++) {
      const a = slots[i]!;
      for (let j = i + 1; j < slots.length; j++) {
        const b = slots[j]!;
        const exactSameStart = a.startMs === b.startMs;
        const intervalOverlap = a.endMs !== null && b.startMs < a.endMs;
        if (!exactSameStart && !intervalOverlap) continue;

        let detail: string;
        if (exactSameStart) {
          detail = `"${a.item.title}" and "${b.item.title}" start at the same time.`;
        } else {
          const overlapEnd = b.endMs !== null ? Math.min(a.endMs!, b.endMs) : a.endMs!;
          const overlapMin = Math.max(1, Math.round((overlapEnd - b.startMs) / 60_000));
          detail = `"${a.item.title}" overlaps with "${b.item.title}" by ${overlapMin} min.`;
        }
        warnings.push({
          id: `overlap:${date}:${a.item.id}:${b.item.id}`,
          kind: "overlap",
          date,
          title: `Overlap: ${a.item.title} & ${b.item.title}`,
          detail,
          itemIds: [a.item.id, b.item.id],
        });
      }
    }
  }

  // 2. Missing lodging nights (multi-day trips only)
  if (isDate(trip.startDate) && isDate(trip.endDate) && trip.startDate < trip.endDate) {
    const lodgingByNight = computeLodgingByNight(items);
    const nights = dateRange(trip.startDate, addDays(trip.endDate, -1));
    for (let i = 0; i < nights.length; i++) {
      const date = nights[i]!;
      const stays = lodgingByNight.get(date);
      if (!stays || stays.length === 0) {
        const label = formatShortDay(date);
        warnings.push({
          id: `missing_lodging:${date}`,
          kind: "missing_lodging",
          date,
          title: `No lodging planned for Night ${i + 1} (${label})`,
          detail: `No stay covers the night of ${label}.`,
          itemIds: [],
        });
      }
    }
  }

  // 3. Tight transfers between consecutive timed non-flight items (skipping pairs separated by a flight)
  for (const [date, slots] of nonFlightSlotsByDate) {
    slots.sort(compareSlots);
    for (let i = 0; i < slots.length - 1; i++) {
      const a = slots[i]!;
      const b = slots[i + 1]!;
      if (!a.item.coordinates || !b.item.coordinates) continue;
      if (a.endMs === null) continue;
      const gapMs = b.startMs - a.endMs;
      if (gapMs < 0) continue;
      if (flightStartMsAll.some((depMs) => depMs >= a.endMs! && depMs <= b.startMs)) continue;

      const gapMin = Math.round(gapMs / 60_000);
      const km = haversineKm(
        [a.item.coordinates.latitude, a.item.coordinates.longitude],
        [b.item.coordinates.latitude, b.item.coordinates.longitude],
      );
      const routedRaw = options?.routedDriveMinutes?.get(`${a.item.id}->${b.item.id}`);
      if (routedRaw !== undefined && Number.isFinite(routedRaw) && routedRaw >= 0) {
        const driveMin = Math.round(routedRaw);
        if ((driveMin >= 15 || km >= 10) && (driveMin > gapMin || (gapMin < 45 && driveMin >= gapMin - 5))) {
          const gapPhrase = gapMin === 0 ? "with no buffer" : `in a ${gapMin} min gap`;
          warnings.push({
            id: `tight_transfer:${date}:${a.item.id}:${b.item.id}`,
            kind: "tight_transfer",
            date,
            title: `Tight transfer: ~${driveMin} min drive in ${gapMin} min between ${a.item.title} and ${b.item.title}`,
            detail: `Estimated ~${driveMin} min drive ${gapPhrase} between "${a.item.title}" and "${b.item.title}".`,
            itemIds: [a.item.id, b.item.id],
          });
        }
        continue;
      }

      if (gapMs >= TIGHT_TRANSFER_MAX_GAP_MS) continue;
      if (km < TIGHT_TRANSFER_MIN_KM) continue;
      const roundedKm = Math.round(km);
      warnings.push({
        id: `tight_transfer:${date}:${a.item.id}:${b.item.id}`,
        kind: "tight_transfer",
        date,
        title: `Tight transfer: ~${roundedKm} km in ${gapMin} min between ${a.item.title} and ${b.item.title}`,
        detail: `Straight-line distance is ~${roundedKm} km with ${gapMin === 0 ? "no buffer" : `${gapMin} min`} between "${a.item.title}" and "${b.item.title}".`,
        itemIds: [a.item.id, b.item.id],
      });
    }
  }

  warnings.sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    if (KIND_ORDER[a.kind] !== KIND_ORDER[b.kind]) return KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  return warnings;
}

const DAYTIME_START_MIN = 8 * 60;
const DAYTIME_END_MIN = 21 * 60;
const DEFAULT_EVENT_DURATION_MIN = 60;
const MAX_NON_LODGING_WINDOW_MIN = 360;
const MAX_LODGING_CHECKIN_MIN = 60;

export type DayFreeWindow = {
  afterItemId: string;
  beforeItemId: string;
  startLocalTime: string;
  endLocalTime: string;
  gapMinutes: number;
  label: string;
};

function hhmmToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return h * 60 + m;
}

function minutesToHhmm(totalMinutes: number): string {
  return `${String(Math.floor(totalMinutes / 60)).padStart(2, "0")}:${String(totalMinutes % 60).padStart(2, "0")}`;
}

function formatWindowDuration(gapMinutes: number): string {
  const hours = Math.floor(gapMinutes / 60);
  const mins = gapMinutes % 60;
  return mins === 0 ? `${hours}h` : `${hours}h ${mins}m`;
}

function daytimePeriod(midpointMinutes: number): "morning" | "afternoon" | "evening" {
  if (midpointMinutes < 12 * 60) return "morning";
  if (midpointMinutes < 17 * 60) return "afternoon";
  return "evening";
}

/**
 * IDEA-3: detects open daytime windows (`>= minGapMinutes`, overlapping `08:00–21:00` local)
 * between consecutive timed items on the same day. Multi-night lodging check-ins are treated
 * as a 60-minute check-in window, and non-lodging durations cap at 360 minutes.
 */
export function computeDayFreeWindows(dayItems: readonly PlanItemDTO[], minGapMinutes = 180): DayFreeWindow[] {
  type WindowSlot = {
    item: PlanItemDTO;
    startMs: number;
    endMs: number;
    startLocalMin: number | null;
    endLocalMin: number | null;
  };

  const slots: WindowSlot[] = [];
  for (const item of dayItems) {
    if (!item.sortInstant) continue;
    const startMs = Date.parse(item.sortInstant);
    if (!Number.isFinite(startMs)) continue;

    if (item.type === "flight") {
      const depTime = item.flightDetails?.departure.localDateTime?.slice(11, 16) ?? null;
      const startLocalMin = depTime && isTime(depTime) ? hhmmToMinutes(depTime) : null;
      const arrMs = resolveFlightArrivalMs(item);
      if (arrMs !== null && arrMs > startMs) {
        const arrDt = item.flightDetails?.arrival.localDateTime ?? null;
        const arrDate = arrDt?.slice(0, 10) ?? null;
        const arrTime = arrDt?.slice(11, 16) ?? null;
        const sameDay = arrDate !== null && item.timelineDate !== null && arrDate === item.timelineDate;
        const endLocalMin = sameDay && arrTime && isTime(arrTime) ? hhmmToMinutes(arrTime) : null;
        slots.push({ item, startMs, endMs: arrMs, startLocalMin, endLocalMin });
      } else {
        const endMs = startMs + DEFAULT_EVENT_DURATION_MIN * 60_000;
        const endLocalMin = startLocalMin !== null ? startLocalMin + DEFAULT_EVENT_DURATION_MIN : null;
        slots.push({ item, startMs, endMs, startLocalMin, endLocalMin });
      }
      continue;
    }

    const startLocalMin = item.localTime && isTime(item.localTime) ? hhmmToMinutes(item.localTime) : null;
    const rawMins =
      item.durationMinutes !== null && item.durationMinutes > 0 ? item.durationMinutes : DEFAULT_EVENT_DURATION_MIN;
    const usedMins =
      item.type === "lodging"
        ? Math.min(rawMins, MAX_LODGING_CHECKIN_MIN)
        : Math.min(rawMins, MAX_NON_LODGING_WINDOW_MIN);
    const endMs = startMs + usedMins * 60_000;
    const endLocalMin = startLocalMin !== null ? startLocalMin + usedMins : null;
    slots.push({ item, startMs, endMs, startLocalMin, endLocalMin });
  }

  if (slots.length < 2) return [];

  slots.sort((a, b) =>
    compareSlots(
      { item: a.item, startMs: a.startMs, endMs: a.endMs },
      { item: b.item, startMs: b.startMs, endMs: b.endMs },
    ),
  );

  const windows: DayFreeWindow[] = [];
  let current = slots[0]!;

  for (let i = 1; i < slots.length; i++) {
    const next = slots[i]!;
    if (next.startMs < current.endMs) {
      if (next.endMs > current.endMs) current = next;
      continue;
    }

    const gapMinutes = Math.round((next.startMs - current.endMs) / 60_000);
    if (
      gapMinutes >= minGapMinutes &&
      current.endLocalMin !== null &&
      current.endLocalMin < 1440 &&
      next.startLocalMin !== null &&
      next.startLocalMin > current.endLocalMin
    ) {
      const overlapStart = Math.max(current.endLocalMin, DAYTIME_START_MIN);
      const overlapEnd = Math.min(next.startLocalMin, DAYTIME_END_MIN);
      if (overlapEnd - overlapStart >= minGapMinutes) {
        const startLocalTime = minutesToHhmm(current.endLocalMin);
        const endLocalTime = minutesToHhmm(next.startLocalMin);
        const period = daytimePeriod((overlapStart + overlapEnd) / 2);
        windows.push({
          afterItemId: current.item.id,
          beforeItemId: next.item.id,
          startLocalTime,
          endLocalTime,
          gapMinutes,
          label: `${formatWindowDuration(gapMinutes)} open ${period}`,
        });
      }
    }

    current = next;
  }

  return windows;
}
