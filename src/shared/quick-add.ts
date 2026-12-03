import type { IdeaType, PlanItemDTO, TripDetailDTO } from "./dto";
import {
  coordinatesFromMapUrl,
  knownProvider,
  MAX_URL_LENGTH,
  parseCoordinateText,
  parseMapUrl,
  parseWebUrl,
  providerLabel,
} from "./map-links";
import { isTime } from "./time";
import { comparePlanItems, resolveFlightArrivalMs } from "./trip-insights";

/**
 * Pure quick-add parser, local-time shifter, paste-a-link extractor, and today-focus selector
 * (PLAN-9, PLAN-10, IDEA-3, TRIP-14). Zero React or server-only imports.
 */

export type NonFlightItemType = IdeaType;

const NON_FLIGHT_TYPES = new Set<string>(["lodging", "transport", "meal", "activity", "other"]);
const SECOND_LEVEL_DOMAINS = new Set(["co", "com", "org", "net", "ne", "or", "ac", "go", "gov", "edu"]);
const MAX_TITLE_CHARS = 200;

export type ParsedQuickAdd = {
  title: string;
  localTime: string | null;
  type: NonFlightItemType;
  mapUrl: string | null;
  location: string | null;
};

export type ParsedIdeaLink = {
  url: string;
  label: string;
  suggestedTitle: string;
  suggestedLocation: string | null;
  isMapUrl: boolean;
  coordinates: [number, number] | null;
};

export type TodayFocus =
  | { kind: "now"; item: PlanItemDTO; minutesLeft: number }
  | { kind: "next"; item: PlanItemDTO; minutesUntil: number }
  | { kind: "unscheduled"; items: PlanItemDTO[] }
  | { kind: "done" }
  | { kind: "empty" };

function sanitizeExtractedText(raw: string): string | null {
  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  return cleaned.slice(0, MAX_TITLE_CHARS).trim() || null;
}

function decodePlaceSegment(segment: string): string | null {
  const spaced = segment.replace(/\+/g, " ");
  let decoded: string;
  try {
    decoded = decodeURIComponent(spaced);
  } catch {
    decoded = spaced;
  }
  return sanitizeExtractedText(decoded);
}

function readableHostTitle(hostname: string): string {
  const clean = hostname.toLowerCase().replace(/^www\./, "");
  const parts = clean.split(".").filter(Boolean);
  if (parts.length < 2 || parts.every((p) => /^\d+$/.test(p))) return clean;
  let core = parts[parts.length - 2]!;
  if (parts.length >= 3 && SECOND_LEVEL_DOMAINS.has(core)) {
    core = parts[parts.length - 3]!;
  }
  if (!core) return clean;
  return core.charAt(0).toUpperCase() + core.slice(1);
}

function extractPlaceFromMapUrl(parsed: URL): string | null {
  const provider = knownProvider(parsed);
  if (provider === "Google Maps") {
    const placeMatch = /^\/maps\/place\/([^/]+)/.exec(parsed.pathname);
    if (placeMatch?.[1]) {
      const place = decodePlaceSegment(placeMatch[1]);
      if (place && parseCoordinateText(place) === null) return place;
    }
  }
  if (provider === "Google Maps" || provider === "Apple Maps") {
    const q = parsed.searchParams.get("q") ?? parsed.searchParams.get("query");
    if (q) {
      const place = sanitizeExtractedText(q);
      if (place && parseCoordinateText(place) === null) return place;
    }
  }
  return null;
}

/**
 * IDEA-3: parses a pasted web or map URL (`http://` or `https://`), stripping tracking params
 * on recognized map URLs, extracting a clean human place title/location when present, and
 * rejecting unsafe schemes (`javascript:`, `user@`, NUL bytes, etc.).
 */
export function parsePastedIdeaLink(raw: string): ParsedIdeaLink | null {
  if (typeof raw !== "string" || raw.includes("\u0000")) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = parseWebUrl(trimmed);
  if (!parsed) return null;

  const cleanedMap = parseMapUrl(trimmed);
  const isMapUrl = cleanedMap !== null;
  const url = cleanedMap ?? parsed.toString();
  if (url.length > MAX_URL_LENGTH) return null;

  const provider = knownProvider(parsed);
  const label = (providerLabel(url) ?? parsed.hostname).slice(0, 80);
  const coordinates = isMapUrl ? coordinatesFromMapUrl(url) : null;
  const extractedPlace = extractPlaceFromMapUrl(parsed);
  const suggestedLocation = extractedPlace;
  const suggestedTitle = (extractedPlace ?? provider ?? readableHostTitle(parsed.hostname))
    .slice(0, MAX_TITLE_CHARS)
    .trim();

  return {
    url,
    label,
    suggestedTitle,
    suggestedLocation,
    isMapUrl,
    coordinates,
  };
}

/**
 * PLAN-9: parses a single-line day quick-add string into optional leading 12h/24h time,
 * embedded recognized map URL, explicit type hint (`· meal` or `#meal`), and title.
 */
export function parseQuickAdd(raw: string, fallbackType?: NonFlightItemType): ParsedQuickAdd | null {
  if (typeof raw !== "string") return null;
  let text = raw.replace(/\u0000/g, "").trim();
  if (!text) return null;

  let localTime: string | null = null;
  const m12 = /^(0?[1-9]|1[0-2])(?::([0-5]\d))?\s*(am|pm)(?=\s|$)/i.exec(text);
  if (m12) {
    let hour = Number(m12[1]);
    const minute = m12[2] ?? "00";
    const meridiem = m12[3]!.toLowerCase();
    if (meridiem === "am") {
      if (hour === 12) hour = 0;
    } else if (hour !== 12) {
      hour += 12;
    }
    localTime = `${String(hour).padStart(2, "0")}:${minute}`;
    text = text.slice(m12[0].length).trim();
  } else {
    const m24 = /^([01]?\d|2[0-3]):([0-5]\d)(?=\s|$)/.exec(text);
    if (m24) {
      const hour = Number(m24[1]);
      const minute = m24[2]!;
      localTime = `${String(hour).padStart(2, "0")}:${minute}`;
      text = text.slice(m24[0].length).trim();
    }
  }

  let mapUrl: string | null = null;
  let location: string | null = null;
  let fallbackTitleFromUrl: string | null = null;

  const urlMatches = text.matchAll(/https:\/\/\S+/gi);
  for (const match of urlMatches) {
    const token = match[0];
    const cleaned = parseMapUrl(token);
    if (!cleaned) continue;
    mapUrl = cleaned;
    const info = parsePastedIdeaLink(cleaned);
    location = info?.suggestedLocation ?? null;
    fallbackTitleFromUrl = info?.suggestedTitle ?? null;
    const start = match.index ?? 0;
    text = `${text.slice(0, start)} ${text.slice(start + token.length)}`.trim();
    break;
  }

  let type: NonFlightItemType = fallbackType && NON_FLIGHT_TYPES.has(fallbackType) ? fallbackType : "activity";
  const typeHintRe = /(?:^|\s)(?:[·•|]\s*|#)(lodging|transport|meal|activity|other)(?=\s|$)/i;
  let hintMatch: RegExpExecArray | null;
  while ((hintMatch = typeHintRe.exec(text)) !== null) {
    type = hintMatch[1]!.toLowerCase() as NonFlightItemType;
    text = `${text.slice(0, hintMatch.index)} ${text.slice(hintMatch.index + hintMatch[0].length)}`.trim();
  }

  let title = sanitizeExtractedText(text);
  if (!title && fallbackTitleFromUrl) {
    title = fallbackTitleFromUrl;
  }
  if (!title) return null;

  return {
    title,
    localTime,
    type,
    mapUrl,
    location,
  };
}

/**
 * PLAN-10: shifts a valid `HH:MM` local time by `deltaMinutes`, returning `null` if the
 * result would cross midnight (`< 0` or `>= 1440` minutes) so nudges never jump days.
 */
export function shiftLocalTime(localTime: string, deltaMinutes: number): string | null {
  if (!isTime(localTime) || !Number.isFinite(deltaMinutes) || !Number.isInteger(deltaMinutes)) {
    return null;
  }
  const [h, m] = localTime.split(":").map(Number) as [number, number];
  const total = h * 60 + m + deltaMinutes;
  if (total < 0 || total >= 1440) return null;
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

/**
 * TRIP-14: selects the live focus item on `trip.today` deterministically from `nowMs`:
 * currently in-progress item (`now`), soonest upcoming timed item (`next`), remaining untimed
 * items (`unscheduled`), all timed items finished (`done`), or nothing scheduled (`empty`).
 */
export function pickTodayFocus(
  items: readonly PlanItemDTO[],
  trip: Pick<TripDetailDTO["trip"], "today" | "timeZone">,
  nowMs: number,
): TodayFocus {
  const todayItems = items
    .filter((item) => item.timelineDate === trip.today)
    .slice()
    .sort(comparePlanItems);

  if (todayItems.length === 0) return { kind: "empty" };

  const timed: Array<{ item: PlanItemDTO; startMs: number; endMs: number }> = [];
  const untimed: PlanItemDTO[] = [];

  for (const item of todayItems) {
    if (!item.sortInstant) {
      untimed.push(item);
      continue;
    }
    const startMs = Date.parse(item.sortInstant);
    if (!Number.isFinite(startMs)) {
      untimed.push(item);
      continue;
    }
    let endMs: number;
    if (item.type === "flight") {
      const arrMs = resolveFlightArrivalMs(item);
      endMs = arrMs !== null && arrMs > startMs ? arrMs : startMs + 60 * 60_000;
    } else {
      const rawMins = item.durationMinutes !== null && item.durationMinutes > 0 ? item.durationMinutes : 60;
      const mins = item.type === "lodging" && rawMins >= 720 ? 60 : rawMins;
      endMs = startMs + mins * 60_000;
    }
    timed.push({ item, startMs, endMs });
  }

  const active = timed.find((slot) => slot.startMs <= nowMs && nowMs < slot.endMs);
  if (active) {
    return {
      kind: "now",
      item: active.item,
      minutesLeft: Math.max(1, Math.ceil((active.endMs - nowMs) / 60_000)),
    };
  }

  const upcoming = timed.find((slot) => slot.startMs > nowMs);
  if (upcoming) {
    return {
      kind: "next",
      item: upcoming.item,
      minutesUntil: Math.max(1, Math.ceil((upcoming.startMs - nowMs) / 60_000)),
    };
  }

  if (untimed.length > 0) {
    return { kind: "unscheduled", items: untimed };
  }

  return { kind: "done" };
}
