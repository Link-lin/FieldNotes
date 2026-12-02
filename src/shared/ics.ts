import type { PlanItemDTO, TripDayNoteDTO, TripSummaryDTO } from "./dto";
import { addDays, isDate } from "./time";
import { computeLodgingByNight, lodgingNightsCount, resolveFlightArrivalMs } from "./trip-insights";

/**
 * Pure RFC 5545 iCalendar (.ics) generator (TRIP-12).
 * Produces CRLF-delimited, 75-octet UTF-8 folded calendars safe for Apple Calendar, Google Calendar, and Outlook.
 */

const PRODID = "-//Field Notes//Travel Planner//EN";
const MAX_LINE_OCTETS = 75;
const DEFAULT_DURATION_MINUTES = 60;
const encoder = new TextEncoder();

/** Escapes RFC 5545 TEXT values (\, ;, ,, newlines) and strips NUL/other C0 control bytes. */
export function escapeIcsText(value: string): string {
  return value
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\n/g, "\\n");
}

/**
 * Folds a single iCalendar content line so every physical line is at most 75 UTF-8 octets
 * (RFC 5545 §3.1), without splitting inside any multi-byte Unicode code point.
 */
export function foldIcsLine(line: string): string {
  if (encoder.encode(line).length <= MAX_LINE_OCTETS) return line;
  const out: string[] = [];
  let current = "";
  let currentBytes = 0;

  for (const ch of line) {
    const chBytes = encoder.encode(ch).length;
    if (currentBytes + chBytes > MAX_LINE_OCTETS && current.length > 0) {
      out.push(current);
      current = ` ${ch}`;
      currentBytes = 1 + chBytes;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0) out.push(current);
  return out.join("\r\n");
}

function formatIcsUtc(epochMs: number): string {
  const d = new Date(epochMs);
  const pad = (n: number, len = 2) => String(n).padStart(len, "0");
  return (
    `${pad(d.getUTCFullYear(), 4)}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
  );
}

function formatIcsDate(date: string): string {
  return date.replace(/-/g, "");
}

function formatFlightDescription(item: PlanItemDTO): string | null {
  const f = item.flightDetails;
  if (!f) return null;
  const parts: string[] = [];
  const carrier = [f.airline, f.flightNumber].filter(Boolean).join(" ").trim();
  if (carrier) parts.push(`Flight: ${carrier}`);

  const dep = f.departure;
  const arr = f.arrival;
  if (dep.airportCode || arr.airportCode) {
    const depLabel = [
      dep.airportCode ?? "TBD",
      dep.localDateTime ? `${dep.localDateTime.replace("T", " ")}${dep.timeZone ? ` ${dep.timeZone}` : ""}` : null,
    ]
      .filter(Boolean)
      .join(" ");
    const arrLabel = [
      arr.airportCode ?? "TBD",
      arr.localDateTime ? `${arr.localDateTime.replace("T", " ")}${arr.timeZone ? ` ${arr.timeZone}` : ""}` : null,
    ]
      .filter(Boolean)
      .join(" ");
    parts.push(`Route: ${depLabel} -> ${arrLabel}`);
  }
  return parts.length > 0 ? parts.join("\n") : null;
}

function formatDayNoteDescription(dayNote: TripDayNoteDTO | undefined): string | null {
  if (!dayNote) return null;
  const title = dayNote.title?.trim() || null;
  const note = dayNote.note?.trim() || null;
  if (!title && !note) return null;
  if (title && note) return `Day note — ${title}: ${note}`;
  if (title) return `Day: ${title}`;
  return `Day note: ${note}`;
}

function itemLocation(item: PlanItemDTO): string | null {
  const loc = item.location?.trim();
  if (loc) return loc;
  if (item.type === "flight" && item.flightDetails) {
    const dep = item.flightDetails.departure.airportCode;
    const arr = item.flightDetails.arrival.airportCode;
    if (dep && arr) return `${dep} -> ${arr}`;
    if (dep) return dep;
    if (arr) return arr;
  }
  return null;
}

/** Sanitizes a trip title (and optional day filter) into a safe ASCII `.ics` attachment filename. */
export function icsFilename(title: string, day?: string | null): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  const base = slug || "trip";
  return day && isDate(day) ? `${base}-${day}.ics` : `${base}.ics`;
}

export type BuildTripIcsOptions = {
  /** Optional `YYYY-MM-DD` date to export a single day (including continuing lodging stays). */
  day?: string | null;
  /** Fallback timestamp for DTSTAMP when an item has no valid updatedAt. */
  now?: Date;
};

/**
 * Generates an RFC 5545 `VCALENDAR` document for the trip (or one selected day).
 * Undated items are omitted because `VEVENT` requires `DTSTART`.
 */
export function buildTripIcs(
  trip: Pick<TripSummaryDTO, "title" | "destination" | "startDate" | "endDate" | "timeZone">,
  items: readonly PlanItemDTO[],
  dayNotes: Record<string, TripDayNoteDTO> = {},
  options?: BuildTripIcsOptions,
): string {
  const targetDay = options?.day && isDate(options.day) ? options.day : null;
  const fallbackNowMs = (options?.now ?? new Date()).getTime();

  const continuingLodgingIds = new Set<string>();
  if (targetDay) {
    const lodgingByNight = computeLodgingByNight(items);
    for (const stay of lodgingByNight.get(targetDay) ?? []) {
      continuingLodgingIds.add(stay.itemId);
    }
  }

  const included = items.filter((item) => {
    if (!item.timelineDate || !isDate(item.timelineDate)) return false;
    if (!targetDay) return true;
    return item.timelineDate === targetDay || continuingLodgingIds.has(item.id);
  });

  const lines: string[] = [
    "BEGIN:VCALENDAR",
    `PRODID:${PRODID}`,
    "VERSION:2.0",
    "CALSCALE:GREGORIAN",
    `X-WR-CALNAME:${escapeIcsText(trip.title)}`,
  ];

  for (const item of included) {
    const timelineDate = item.timelineDate!;
    const updatedMs = Date.parse(item.updatedAt);
    const dtstampMs = Number.isFinite(updatedMs) ? updatedMs : fallbackNowMs;
    const startMs = item.sortInstant ? Date.parse(item.sortInstant) : Number.NaN;

    lines.push("BEGIN:VEVENT");
    lines.push(`UID:${item.id}@fieldnotes`);
    lines.push(`DTSTAMP:${formatIcsUtc(dtstampMs)}`);

    if (Number.isFinite(startMs)) {
      let endMs: number;
      if (item.type === "flight") {
        const arrMs = resolveFlightArrivalMs(item);
        endMs = arrMs !== null && arrMs > startMs ? arrMs : startMs + DEFAULT_DURATION_MINUTES * 60_000;
      } else {
        const duration =
          item.durationMinutes !== null && item.durationMinutes > 0 ? item.durationMinutes : DEFAULT_DURATION_MINUTES;
        endMs = startMs + duration * 60_000;
      }
      lines.push(`DTSTART:${formatIcsUtc(startMs)}`);
      lines.push(`DTEND:${formatIcsUtc(endMs)}`);
    } else {
      const spanDays = item.type === "lodging" ? lodgingNightsCount(item.durationMinutes) : 1;
      lines.push(`DTSTART;VALUE=DATE:${formatIcsDate(timelineDate)}`);
      lines.push(`DTEND;VALUE=DATE:${formatIcsDate(addDays(timelineDate, spanDays))}`);
    }

    lines.push(`SUMMARY:${escapeIcsText(item.title)}`);

    const loc = itemLocation(item);
    if (loc) lines.push(`LOCATION:${escapeIcsText(loc)}`);

    const descParts: string[] = [];
    const flightDesc = formatFlightDescription(item);
    if (flightDesc) descParts.push(flightDesc);
    const notes = item.notes?.trim();
    if (notes) descParts.push(notes);
    const noteDate = targetDay ?? timelineDate;
    const dayDesc = formatDayNoteDescription(dayNotes[noteDate]);
    if (dayDesc) descParts.push(dayDesc);
    if (descParts.length > 0) {
      lines.push(`DESCRIPTION:${escapeIcsText(descParts.join("\n\n"))}`);
    }

    lines.push("END:VEVENT");
  }

  lines.push("END:VCALENDAR");
  return `${lines.map(foldIcsLine).join("\r\n")}\r\n`;
}
