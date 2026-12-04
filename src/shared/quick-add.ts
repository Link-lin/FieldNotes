import type { IdeaType, PlanItemDTO, TripDetailDTO } from "./dto";
import * as ml from "./map-links";
import { isTime } from "./time";
import { comparePlanItems, resolveItemEndMs } from "./trip-insights";

export type NonFlightItemType = IdeaType;
const NON_FLIGHT_TYPES = new Set<string>(["lodging", "transport", "meal", "activity", "other"]);
const SECOND_LEVEL = new Set(["co", "com", "org", "net", "ne", "or", "ac", "go", "gov", "edu"]);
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
  | { kind: "done" | "empty" };

const sanitize = (raw: string): string | null =>
  raw
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_TITLE_CHARS)
    .trim() || null;

function decodeSegment(seg: string) {
  const spaced = seg.replace(/\+/g, " ");
  try {
    return sanitize(decodeURIComponent(spaced));
  } catch {
    return sanitize(spaced);
  }
}

function hostTitle(hostname: string) {
  const parts = hostname
    .toLowerCase()
    .replace(/^www\./, "")
    .split(".")
    .filter(Boolean);
  if (parts.length < 2 || parts.every((p) => /^\d+$/.test(p))) return hostname.toLowerCase().replace(/^www\./, "");
  const core =
    parts[parts.length >= 3 && SECOND_LEVEL.has(parts[parts.length - 2]!) ? parts.length - 3 : parts.length - 2]!;
  return core ? core[0]!.toUpperCase() + core.slice(1) : hostname;
}

function extractMapPlace(parsed: URL): string | null {
  const provider = ml.knownProvider(parsed);
  if (provider === "Google Maps") {
    const m = /^\/maps\/place\/([^/]+)/.exec(parsed.pathname);
    const place = m?.[1] ? decodeSegment(m[1]) : null;
    if (place && !ml.parseCoordinateText(place)) return place;
  }
  if (provider === "Google Maps" || provider === "Apple Maps") {
    const place = sanitize(parsed.searchParams.get("q") ?? parsed.searchParams.get("query") ?? "");
    if (place && !ml.parseCoordinateText(place)) return place;
  }
  return null;
}

export function parsePastedIdeaLink(raw: string): ParsedIdeaLink | null {
  if (typeof raw !== "string" || raw.includes("\u0000")) return null;
  const trimmed = raw.trim();
  const parsed = trimmed ? ml.parseWebUrl(trimmed) : null;
  if (!parsed) return null;
  const cleanedMap = ml.parseMapUrl(trimmed);
  const url = cleanedMap ?? parsed.toString();
  if (url.length > ml.MAX_URL_LENGTH) return null;
  const suggestedLocation = extractMapPlace(parsed);
  return {
    url,
    label: (ml.providerLabel(url) ?? parsed.hostname).slice(0, 80),
    suggestedTitle: (suggestedLocation ?? ml.knownProvider(parsed) ?? hostTitle(parsed.hostname))
      .slice(0, MAX_TITLE_CHARS)
      .trim(),
    suggestedLocation,
    isMapUrl: cleanedMap !== null,
    coordinates: cleanedMap ? ml.coordinatesFromMapUrl(url) : null,
  };
}

export function parseQuickAdd(raw: string, fallbackType?: NonFlightItemType): ParsedQuickAdd | null {
  if (typeof raw !== "string") return null;
  let text = raw.replace(/\u0000/g, "").trim();
  if (!text) return null;

  let localTime: string | null = null;
  const m12 = /^(0?[1-9]|1[0-2])(?::([0-5]\d))?\s*(am|pm)(?=\s|$)/i.exec(text);
  const m24 = !m12 ? /^([01]?\d|2[0-3]):([0-5]\d)(?=\s|$)/.exec(text) : null;
  if (m12) {
    const h0 = Number(m12[1]);
    const h = m12[3]!.toLowerCase() === "am" ? (h0 === 12 ? 0 : h0) : h0 === 12 ? 12 : h0 + 12;
    localTime = `${String(h).padStart(2, "0")}:${m12[2] ?? "00"}`;
    text = text.slice(m12[0].length).trim();
  } else if (m24) {
    localTime = `${String(Number(m24[1])).padStart(2, "0")}:${m24[2]!}`;
    text = text.slice(m24[0].length).trim();
  }

  let [mapUrl, location, fallbackTitle]: [string | null, string | null, string | null] = [null, null, null];
  for (const match of text.matchAll(/https:\/\/\S+/gi)) {
    const cleaned = ml.parseMapUrl(match[0]);
    if (!cleaned) continue;
    mapUrl = cleaned;
    const info = parsePastedIdeaLink(cleaned);
    [location, fallbackTitle] = [info?.suggestedLocation ?? null, info?.suggestedTitle ?? null];
    text = `${text.slice(0, match.index ?? 0)} ${text.slice((match.index ?? 0) + match[0].length)}`.trim();
    break;
  }

  let type: NonFlightItemType = fallbackType && NON_FLIGHT_TYPES.has(fallbackType) ? fallbackType : "activity";
  const hintRe = /(?:^|\s)(?:[·•|]\s*|#)(lodging|transport|meal|activity|other)(?=\s|$)/i;
  for (let hm = hintRe.exec(text); hm; hm = hintRe.exec(text)) {
    type = hm[1]!.toLowerCase() as NonFlightItemType;
    text = `${text.slice(0, hm.index)} ${text.slice(hm.index + hm[0].length)}`.trim();
  }
  const title = sanitize(text) ?? fallbackTitle;
  return title ? { title, localTime, type, mapUrl, location } : null;
}

export function shiftLocalTime(localTime: string, deltaMinutes: number): string | null {
  if (!isTime(localTime) || !Number.isInteger(deltaMinutes)) return null;
  const [h, m] = localTime.split(":").map(Number) as [number, number];
  const total = h * 60 + m + deltaMinutes;
  return total >= 0 && total < 1440
    ? `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`
    : null;
}

export function pickTodayFocus(
  items: readonly PlanItemDTO[],
  trip: Pick<TripDetailDTO["trip"], "today" | "timeZone">,
  nowMs: number,
): TodayFocus {
  const todayItems = items
    .filter((item) => item.timelineDate === trip.today)
    .slice()
    .sort(comparePlanItems);
  if (!todayItems.length) return { kind: "empty" };
  const [timed, untimed]: [Array<{ item: PlanItemDTO; startMs: number; endMs: number }>, PlanItemDTO[]] = [[], []];
  for (const item of todayItems) {
    const startMs = item.sortInstant ? Date.parse(item.sortInstant) : Number.NaN;
    if (!Number.isFinite(startMs)) untimed.push(item);
    else timed.push({ item, startMs, endMs: resolveItemEndMs(item, startMs, 720, 20_160).endMs });
  }
  const active = timed.find((s) => s.startMs <= nowMs && nowMs < s.endMs);
  if (active)
    return { kind: "now", item: active.item, minutesLeft: Math.max(1, Math.ceil((active.endMs - nowMs) / 60_000)) };
  const upcoming = timed.find((s) => s.startMs > nowMs);
  if (upcoming)
    return {
      kind: "next",
      item: upcoming.item,
      minutesUntil: Math.max(1, Math.ceil((upcoming.startMs - nowMs) / 60_000)),
    };
  return untimed.length ? { kind: "unscheduled", items: untimed } : { kind: "done" };
}
