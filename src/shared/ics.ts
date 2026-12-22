import type { PlanItemDTO, TripDayNoteDTO, TripSummaryDTO } from "./dto";
import { isInPlan } from "./outcome";
import { addDays, isDate } from "./time";
import { computeLodgingByNight, lodgingNightsCount, resolveItemEndMs } from "./trip-insights";

const [PRODID, MAX_LINE_OCTETS, encoder] = ["-//Field Notes//Travel Planner//EN", 75, new TextEncoder()];

export const escapeIcsText = (value: string) =>
  value
    .replace(/\r\n?/g, "\n")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\n/g, "\\n");

export function foldIcsLine(line: string): string {
  if (encoder.encode(line).length <= MAX_LINE_OCTETS) return line;
  const out: string[] = [];
  let [cur, bytes] = ["", 0];
  for (const ch of line) {
    const len = encoder.encode(ch).length;
    if (bytes + len > MAX_LINE_OCTETS && cur.length) {
      out.push(cur);
      [cur, bytes] = [` ${ch}`, 1 + len];
    } else {
      cur += ch;
      bytes += len;
    }
  }
  if (cur.length) out.push(cur);
  return out.join("\r\n");
}

function formatIcsUtc(ms: number): string {
  const d = new Date(ms);
  const p = (n: number, len = 2) => String(n).padStart(len, "0");
  return `${p(d.getUTCFullYear(), 4)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
}

const fmtEp = (ep: NonNullable<PlanItemDTO["flightDetails"]>["departure"]) =>
  [
    ep.airportCode ?? "TBD",
    ep.localDateTime ? `${ep.localDateTime.replace("T", " ")}${ep.timeZone ? ` ${ep.timeZone}` : ""}` : null,
  ]
    .filter(Boolean)
    .join(" ");

function flightDescOf(item: PlanItemDTO): string | null {
  const f = item.flightDetails;
  if (!f) return null;
  const carrier = [f.airline, f.flightNumber].filter(Boolean).join(" ").trim();
  const route =
    f.departure.airportCode || f.arrival.airportCode ? `Route: ${fmtEp(f.departure)} -> ${fmtEp(f.arrival)}` : null;
  return [carrier ? `Flight: ${carrier}` : null, route].filter(Boolean).join("\n") || null;
}

function itemLocation(item: PlanItemDTO): string | null {
  const loc = item.location?.trim();
  if (loc) return loc;
  const f = item.type === "flight" ? item.flightDetails : null;
  if (!f) return null;
  const [dep, arr] = [f.departure.airportCode, f.arrival.airportCode];
  return dep && arr ? `${dep} -> ${arr}` : (dep ?? arr ?? null);
}

/** Sanitizes a trip title (and optional day filter) into a safe ASCII `.ics` attachment filename. */
export function icsFilename(title: string, day?: string | null): string {
  const slug =
    title
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64) || "trip";
  return day && isDate(day) ? `${slug}-${day}.ics` : `${slug}.ics`;
}

export type BuildTripIcsOptions = { day?: string | null; now?: Date };

/** Generates an RFC 5545 `VCALENDAR` document for the trip (or one selected day). */
export function buildTripIcs(
  trip: Pick<TripSummaryDTO, "title" | "destination" | "startDate" | "endDate" | "timeZone">,
  items: readonly PlanItemDTO[],
  dayNotes: Record<string, TripDayNoteDTO> = {},
  options?: BuildTripIcsOptions,
): string {
  const targetDay = options?.day && isDate(options.day) ? options.day : null;
  const fallbackNowMs = (options?.now ?? new Date()).getTime();
  const continuingIds = new Set(
    (targetDay ? (computeLodgingByNight(items).get(targetDay) ?? []) : []).map((s) => s.itemId),
  );
  const included = items.filter(
    (i) =>
      isInPlan(i) &&
      i.timelineDate &&
      isDate(i.timelineDate) &&
      (!targetDay || i.timelineDate === targetDay || continuingIds.has(i.id)),
  );

  const lines = [
    "BEGIN:VCALENDAR",
    `PRODID:${PRODID}`,
    "VERSION:2.0",
    "CALSCALE:GREGORIAN",
    `X-WR-CALNAME:${escapeIcsText(trip.title)}`,
  ];
  for (const item of included) {
    const timelineDate = item.timelineDate!;
    const updatedMs = Date.parse(item.updatedAt);
    const startMs = item.sortInstant ? Date.parse(item.sortInstant) : Number.NaN;
    lines.push(
      "BEGIN:VEVENT",
      `UID:${item.id}@fieldnotes`,
      `DTSTAMP:${formatIcsUtc(Number.isFinite(updatedMs) ? updatedMs : fallbackNowMs)}`,
    );

    if (Number.isFinite(startMs)) {
      const { endMs } = resolveItemEndMs(item, startMs, 1440 * 60, 1440 * 60);
      lines.push(`DTSTART:${formatIcsUtc(startMs)}`, `DTEND:${formatIcsUtc(endMs)}`);
    } else {
      const spanDays = item.type === "lodging" ? lodgingNightsCount(item.durationMinutes) : 1;
      lines.push(
        `DTSTART;VALUE=DATE:${timelineDate.replace(/-/g, "")}`,
        `DTEND;VALUE=DATE:${addDays(timelineDate, spanDays).replace(/-/g, "")}`,
      );
    }

    lines.push(`SUMMARY:${escapeIcsText(item.title)}`);
    const loc = itemLocation(item);
    if (loc) lines.push(`LOCATION:${escapeIcsText(loc)}`);

    const dn = dayNotes[targetDay ?? timelineDate];
    const [dnTitle, dnNote] = [dn?.title?.trim() || null, dn?.note?.trim() || null];
    const dayDesc =
      dnTitle && dnNote
        ? `Day note — ${dnTitle}: ${dnNote}`
        : dnTitle
          ? `Day: ${dnTitle}`
          : dnNote
            ? `Day note: ${dnNote}`
            : null;
    const desc = [flightDescOf(item), item.notes?.trim() || null, dayDesc].filter(Boolean).join("\n\n");
    if (desc) lines.push(`DESCRIPTION:${escapeIcsText(desc)}`);
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return `${lines.map(foldIcsLine).join("\r\n")}\r\n`;
}
