export const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
export const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
export const LOCAL_DATETIME_PATTERN = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/;
const ZONE_NAME = /^(UTC|[A-Za-z]+(?:[/_+-][A-Za-z0-9]+)*(?:\/[A-Za-z0-9_+-]+)*)$/;

export type Disambiguation = "earlier" | "later";
export const isTime = (v: unknown): v is string => typeof v === "string" && TIME_PATTERN.test(v);

export function isDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_PATTERN.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

export const isLocalDateTime = (v: unknown): v is string =>
  typeof v === "string" && LOCAL_DATETIME_PATTERN.test(v) && isDate(v.slice(0, 10));

const zoneCache = new Map<string, boolean>();
export function isTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 100 || !ZONE_NAME.test(value)) return false;
  const hit = zoneCache.get(value);
  if (hit !== undefined) return hit;
  let ok = false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    ok = true;
  } catch {}
  if (zoneCache.size > 1000) zoneCache.clear();
  zoneCache.set(value, ok);
  return ok;
}

let zoneNames: Map<string, string> | null = null;
export function canonicalTimeZone(value: string): string {
  if (!zoneNames) {
    zoneNames = new Map([["utc", "UTC"]]);
    try {
      for (const z of Intl.supportedValuesOf("timeZone")) zoneNames.set(z.toLowerCase(), z);
    } catch {}
  }
  return zoneNames.get(value.toLowerCase()) ?? value;
}

const partsCache = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string): Intl.DateTimeFormat {
  let f = partsCache.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    partsCache.set(zone, f);
  }
  return f;
}

function wallClock(zone: string, epochMs: number) {
  const p: Record<string, number> = {};
  for (const part of formatter(zone).formatToParts(new Date(epochMs)))
    if (part.type !== "literal") p[part.type] = Number(part.value);
  return { y: p.year!, mo: p.month!, d: p.day!, h: p.hour! % 24, mi: p.minute! };
}

/** The time of day at an instant in a zone, "14:05". */
export function timeInZone(zone: string, epochMs: number): string {
  const w = wallClock(zone, epochMs);
  return `${String(w.h).padStart(2, "0")}:${String(w.mi).padStart(2, "0")}`;
}

function offsetMs(zone: string, epochMs: number): number {
  const w = wallClock(zone, epochMs);
  return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi) - Math.floor(epochMs / 60000) * 60000;
}

export function dateInZone(zone: string, epochMs: number): string {
  const w = wallClock(zone, epochMs);
  return `${String(w.y).padStart(4, "0")}-${String(w.mo).padStart(2, "0")}-${String(w.d).padStart(2, "0")}`;
}

export function localCandidates(date: string, time: string, zone: string): number[] {
  const [y, mo, d] = date.split("-").map(Number) as [number, number, number];
  const [h, mi] = time.split(":").map(Number) as [number, number];
  const naive = Date.UTC(y, mo - 1, d, h, mi);
  const out: number[] = [];
  for (const off of new Set([
    offsetMs(zone, naive - 86_400_000),
    offsetMs(zone, naive),
    offsetMs(zone, naive + 86_400_000),
  ])) {
    const t = naive - off;
    const w = wallClock(zone, t);
    if (w.y === y && w.mo === mo && w.d === d && w.h === h && w.mi === mi && !out.includes(t)) out.push(t);
  }
  return out.sort((a, b) => a - b);
}

export type InstantResult =
  { ok: true; epochMs: number; ambiguous: boolean } | { ok: false; reason: "gap" | "ambiguous" };

export function resolveLocal(date: string, time: string, zone: string, choice: Disambiguation | null): InstantResult {
  const c = localCandidates(date, time, zone);
  if (!c.length) return { ok: false, reason: "gap" };
  if (c.length === 1) return { ok: true, epochMs: c[0]!, ambiguous: false };
  return choice
    ? { ok: true, epochMs: choice === "earlier" ? c[0]! : c.at(-1)!, ambiguous: true }
    : { ok: false, reason: "ambiguous" };
}

export type TripStatus = "upcoming" | "ongoing" | "past";
export const daysBetween = (a: string, b: string) => {
  const [[y1, m1, d1], [y2, m2, d2]] = [a.split("-").map(Number), b.split("-").map(Number)] as [
    [number, number, number],
    [number, number, number],
  ];
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000);
};
export const addDays = (date: string, n: number) => {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
export const tripStatus = (start: string, end: string, today: string): TripStatus =>
  today < start ? "upcoming" : today > end ? "past" : "ongoing";
export type DueState = "upcoming" | "due_today" | "overdue";
export const dueState = (due: string, today: string): DueState =>
  today < due ? "upcoming" : today === due ? "due_today" : "overdue";

export const MAX_TRIP_DAYS = 400;
export const withinTripLength = (start: string, end: string) => daysBetween(start, end) < MAX_TRIP_DAYS;
export function dateRange(start: string, end: string, max = MAX_TRIP_DAYS): string[] {
  const out: string[] = [];
  for (let d = start, i = 0; d <= end && i < max; d = addDays(d, 1), i++) out.push(d);
  return out;
}
