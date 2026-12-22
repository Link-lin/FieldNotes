import type { LatLon, PlanItemDTO } from "./dto";
import { buildLiveDay, liveEndMs, planSwap } from "./live-day";
import { haversineKm } from "./map-links";
import { eventHours, type OpeningHoursDTO } from "./opening-hours";
import { isInPlan, isOpen } from "./outcome";
import { addDays, daysBetween, resolveLocal, timeInZone } from "./time";
import { comparePlanItems, lodgingNightsCount } from "./trip-insights";

/** TRIP-20: how far ahead and how old a forecast may be used (live-day-v1.md, "Weather"). */
export const FORECAST = {
  /** Days ahead for which the hour of the rain is worth saying. */
  hourlyDays: 5,
  /** Days ahead for which anything is said. */
  days: 10,
  /** Older than this it says when it is from. */
  staleMs: 3 * 3_600_000,
  /** Older than this it is not shown. */
  expiresMs: 48 * 3_600_000,
} as const;

const HOUR_MS = 3_600_000;
/** An hour is wet when both hold: a chance alone flags drizzle nobody notices. */
const LIKELY = { chance: 50, mm: 0.2 } as const;
/** A place closer than this to one already fetched shares its forecast. */
const SHARED_KM = 8;
const MAX_PLACES = 12;
/** Pins no further apart than this all have much the same weather. */
const ONE_AREA_KM = 50;
/** Rain that is over by this hour of the morning is slept through. */
const WAKING_FROM = "06:00";

/**
 * One place, hour by hour from `TripForecast.from`: the temperature and WMO weather code when the hour starts, and the
 * chance and amount of rain during it. An unknown hour is null.
 */
export type PlaceForecast = LatLon & {
  temperature: Array<number | null>;
  code: Array<number | null>;
  chance: Array<number | null>;
  mm: Array<number | null>;
};
export type TripForecast = {
  /** When the forecast service answered. */
  readAt: number;
  from: number;
  places: PlaceForecast[];
};
/** `unavailable` means the service failed for some place: what a device already has is then worth more. */
export type ForecastAnswer = { forecast: TripForecast | null; unavailable?: true };

export type Sky = "clear" | "partly" | "cloudy" | "fog" | "rain" | "snow" | "storm";
export type RainKind = "rain" | "snow" | "thunderstorms";
export type RainWindow = { startMs: number; endMs: number; kind: RainKind };

type TripSpan = { startDate: string; endDate: string };
/** `city` marks a destination point that is a town's: the middle of a country or an island is somewhere else. */
export type ForecastTrip = TripSpan & { atlasLocation: (LatLon & { city?: true }) | null };

/** The instant a calendar day begins in a zone. */
export function dayStartMs(date: string, zone: string): number {
  const at = resolveLocal(date, "00:00", zone, "earlier");
  // Where the clocks skip midnight, the day begins an hour later.
  return at.ok ? at.epochMs : (resolveLocal(date, "01:00", zone, "earlier") as { epochMs: number }).epochMs;
}

/** The days of a trip a forecast can speak of: from today, up to ten days ahead. */
export function forecastDates({ startDate, endDate }: TripSpan, today: string): string[] {
  const dates: string[] = [];
  const last = addDays(today, FORECAST.days);
  for (let d = startDate > today ? startDate : today; d <= endDate && d <= last; d = addDays(d, 1)) dates.push(d);
  return dates;
}

const distanceKm = (a: LatLon, b: LatLon) => haversineKm([a.latitude, a.longitude], [b.latitude, b.longitude]);
/** About a kilometre: all the forecast service is told. */
const coarse = (degrees: number) => Math.round(degrees * 100) / 100;

type Pinned = PlanItemDTO & { coordinates: LatLon };
const pins = (items: readonly PlanItemDTO[]): Pinned[] =>
  items.filter((i): i is Pinned => isInPlan(i) && i.type !== "flight" && i.coordinates !== null).sort(comparePlanItems);

/**
 * Where a day's weather is: where they sleep that night, else its first pinned event, else where they slept the night
 * before. The weather, unlike the sun, can't be borrowed from just anywhere on the trip.
 */
export function dayPlace(trip: ForecastTrip, items: readonly PlanItemDTO[], date: string): LatLon | null {
  const pinned = pins(items);
  const stayOn = (night: string) =>
    pinned.findLast(
      (i) =>
        i.type === "lodging" &&
        i.timelineDate !== null &&
        i.timelineDate <= night &&
        night < addDays(i.timelineDate, lodgingNightsCount(i.durationMinutes)),
    );
  const there =
    stayOn(date) ?? pinned.find((i) => i.timelineDate === date && i.type !== "lodging") ?? stayOn(addDays(date, -1));
  if (there) return there.coordinates;
  if (!pinned.length) return trip.atlasLocation?.city ? trip.atlasLocation : null;
  const oneArea = pinned.every((a) => pinned.every((b) => distanceKm(a.coordinates, b.coordinates) <= ONE_AREA_KM));
  return oneArea ? pinned[0]!.coordinates : null;
}

/** An event's weather is at its own pin, or at its day's place when it has none. */
export const eventPlace = (trip: ForecastTrip, items: readonly PlanItemDTO[], item: PlanItemDTO): LatLon | null =>
  item.coordinates ?? (item.timelineDate ? dayPlace(trip, items, item.timelineDate) : null);

/** Where people are or are going: what is on, else what is next, else today's place, which is tonight's stay first. */
export function herePlace(
  trip: ForecastTrip,
  items: readonly PlanItemDTO[],
  today: string,
  nowMs: number,
): LatLon | null {
  const { current, next } = buildLiveDay(items, today, nowMs);
  const slot = [current, next].find((s) => s && s.item.type !== "flight");
  return slot ? eventPlace(trip, items, slot.item) : dayPlace(trip, items, today);
}

/** The places a trip needs a forecast for, the days nearest today first. */
export function forecastPlaces(trip: ForecastTrip, items: readonly PlanItemDTO[], today: string): LatLon[] {
  const places: LatLon[] = [];
  const add = (at: LatLon | null) => {
    if (!at || places.length === MAX_PLACES) return;
    const rounded = { latitude: coarse(at.latitude), longitude: coarse(at.longitude) };
    if (!places.some((p) => distanceKm(p, rounded) <= SHARED_KM)) places.push(rounded);
  };
  const sorted = [...items].sort(comparePlanItems);
  for (const date of forecastDates(trip, today)) {
    add(dayPlace(trip, items, date));
    for (const item of sorted)
      if (item.timelineDate === date && item.type !== "flight" && isInPlan(item)) add(item.coordinates);
  }
  return places;
}

/** The fetched place that stands for `at`; none when the nearest is too far to speak for it. */
export function placeForecast(forecast: TripForecast, at: LatLon | null): PlaceForecast | null {
  if (!at) return null;
  const near = forecast.places.map((place) => ({ place, km: distanceKm(place, at) })).sort((a, b) => a.km - b.km)[0];
  return near && near.km <= SHARED_KM ? near.place : null;
}

/** A forecast that may still be shown. */
export const usableForecast = (forecast: TripForecast | null, nowMs: number): TripForecast | null =>
  forecast && nowMs - forecast.readAt < FORECAST.expiresMs ? forecast : null;

const kindOfCode = (code: number | null): RainKind =>
  code === null
    ? "rain"
    : code >= 95
      ? "thunderstorms"
      : (code >= 71 && code <= 77) || code === 85 || code === 86
        ? "snow"
        : "rain";
const WORSE: Record<RainKind, number> = { rain: 0, snow: 1, thunderstorms: 2 };

/** The stretches of likely rain that reach into the span, whole; one dry hour between two wet ones joins them. */
export function rainWindows(place: PlaceForecast, from: number, startMs: number, endMs: number): RainWindow[] {
  const windows: Array<{ first: number; last: number }> = [];
  place.mm.forEach((mm, hour) => {
    const chance = place.chance[hour];
    if (mm === null || chance == null || chance < LIKELY.chance || mm < LIKELY.mm) return;
    const open = windows.at(-1);
    if (open && hour - open.last <= 2) open.last = hour;
    else windows.push({ first: hour, last: hour });
  });
  return windows.flatMap(({ first, last }) => {
    const window = { startMs: from + first * HOUR_MS, endMs: from + (last + 1) * HOUR_MS };
    if (window.startMs >= endMs || window.endMs <= startMs) return [];
    // The code of a moment names what fell before it too, so the one that closes the window counts.
    const kind = place.code
      .slice(first, last + 2)
      .map(kindOfCode)
      .reduce((worst, k) => (WORSE[k] > WORSE[worst] ? k : worst), "rain");
    return [{ ...window, kind }];
  });
}

/** Whether every hour of the span says if it rains. */
function known(place: PlaceForecast, from: number, startMs: number, endMs: number): boolean {
  for (let hour = Math.floor((startMs - from) / HOUR_MS); from + hour * HOUR_MS < endMs; hour++)
    if (place.mm[hour] == null || place.chance[hour] == null) return false;
  return true;
}

export function skyOfCode(code: number): Sky {
  if (code <= 1) return "clear";
  if (code === 2) return "partly";
  if (code === 3) return "cloudy";
  if (code === 45 || code === 48) return "fog";
  if (code >= 95) return "storm";
  return kindOfCode(code) === "snow" ? "snow" : "rain";
}

const CODE_WORDS: Record<number, string> = {
  0: "clear",
  1: "mostly clear",
  2: "partly cloudy",
  3: "cloudy",
  45: "fog",
  48: "fog",
  51: "drizzle",
  53: "drizzle",
  55: "drizzle",
  56: "freezing drizzle",
  57: "freezing drizzle",
  61: "light rain",
  63: "rain",
  65: "heavy rain",
  66: "freezing rain",
  67: "freezing rain",
  71: "light snow",
  73: "snow",
  75: "heavy snow",
  77: "snow",
  80: "light showers",
  81: "showers",
  82: "heavy showers",
  85: "snow showers",
  86: "snow showers",
  95: "thunderstorms",
  96: "thunderstorms",
  97: "thunderstorms",
  99: "thunderstorms",
};

/** The temperature and sky of the hour that is running, where they are known. */
export function weatherNow(place: PlaceForecast, from: number, nowMs: number) {
  const hour = Math.floor((nowMs - from) / HOUR_MS);
  const [temperature, code] = [place.temperature[hour] ?? null, place.code[hour] ?? null];
  return {
    temperature,
    words: code === null ? null : (CODE_WORDS[code] ?? null),
    sky: code === null ? null : skyOfCode(code),
  };
}

export type DayWeather = {
  high: number;
  low: number;
  sky: Sky;
  windows: RainWindow[];
  /** Near enough to say which hours. */
  hourly: boolean;
};

/** A day's high, low, sky and rain at a place; null where the forecast does not cover the day. */
export function dayWeather(
  forecast: TripForecast,
  at: LatLon | null,
  date: string,
  zone: string,
  today: string,
): DayWeather | null {
  const place = placeForecast(forecast, at);
  const ahead = daysBetween(today, date);
  if (!place || ahead < 0 || ahead > FORECAST.days) return null;
  const startMs = dayStartMs(date, zone);
  const endMs = dayStartMs(addDays(date, 1), zone);
  const first = Math.max(0, Math.round((startMs - forecast.from) / HOUR_MS));
  const last = Math.round((endMs - forecast.from) / HOUR_MS);
  const temperatures = place.temperature.slice(first, last).filter((t) => t !== null);
  // Part of a day has no high and low of its own.
  if (temperatures.length < 20) return null;
  const wakingMs = wakingFromMs(date, zone);
  const windows = rainWindows(place, forecast.from, wakingMs, endMs).map((w) => ({
    ...w,
    startMs: Math.max(w.startMs, startMs),
    endMs: Math.min(w.endMs, endMs),
  }));
  return {
    high: Math.max(...temperatures),
    low: Math.min(...temperatures),
    sky: windows.length ? daySky(windows) : drySky(place.code.slice(first + 7, first + 19)),
    windows,
    hourly: ahead <= FORECAST.hourlyDays,
  };
}

const daySky = (windows: RainWindow[]): Sky =>
  windows.some((w) => w.kind === "thunderstorms") ? "storm" : windows.some((w) => w.kind === "snow") ? "snow" : "rain";

/** The sky most of the daytime has, on a day when no rain is likely: a wet code there is only a cloudy hour. */
function drySky(codes: Array<number | null>): Sky {
  const counts = new Map<Sky, number>();
  for (const code of codes) {
    if (code === null) continue;
    const sky = skyOfCode(code);
    const dry = sky === "rain" || sky === "snow" || sky === "storm" ? "cloudy" : sky;
    counts.set(dry, (counts.get(dry) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "cloudy";
}

const RAIN_WORD: Record<RainKind, string> = { rain: "Rain", snow: "Snow", thunderstorms: "Thunderstorms" };
export const rainWord = (kind: RainKind) => RAIN_WORD[kind];

const wakingFromMs = (date: string, zone: string) =>
  (resolveLocal(date, WAKING_FROM, zone, "earlier") as { epochMs: number }).epochMs;

/**
 * When a day's rain falls, in words, never running past the day. Without `nowMs` the whole day is told; with it, what
 * is still to come, and `about` hedges the end of rain that is falling.
 */
export function rainTimes(
  windows: readonly RainWindow[],
  date: string,
  zone: string,
  nowMs?: number,
  about?: "about",
): string {
  const endMs = dayStartMs(addDays(date, 1), zone);
  const at = (ms: number) => timeInZone(zone, ms);
  const span = (from: number, to: number) => {
    const fromNight = nowMs === undefined && from < wakingFromMs(date, zone);
    const toMidnight = to >= endMs;
    if (fromNight) return toMidnight ? "all day" : `until ${at(to)}`;
    return toMidnight ? `from ${at(from)}` : `${at(from)} to ${at(to)}`;
  };
  const [first, last] = [windows[0]!, windows.at(-1)!];
  if (nowMs !== undefined && first.startMs <= nowMs)
    return first.endMs >= endMs ? "for the rest of the day" : `until ${about ? "about " : ""}${at(first.endMs)}`;
  if (windows.length > 2) return `on and off ${span(first.startMs, last.endMs)}`;
  return windows.map((w) => span(w.startMs, w.endMs)).join(" and ");
}

const INDOOR_WORDS = [
  "museum|gallery|galleries|exhibition|exhibit|aquarium|planetarium|science cent(?:er|re)|library",
  "theatre|theater|cinema|concert hall|opera|ballet|casino|arcade|bowling|escape room",
  "cathedral|church|tea ceremony|cooking class|workshop|tasting|brewery|distillery",
  "market hall|food hall|department store|shopping|(?<!national )mall",
  "spa|onsen|massage|sauna|hammam|bathhouse",
  "indoors?",
];
const INDOORS = new RegExp(`\\b(${INDOOR_WORDS.join("|")})s?\\b`, "i");

/** Whether the words say it happens under a roof. */
export const isIndoors = (...words: Array<string | null>) => INDOORS.test(words.filter(Boolean).join(" "));

/** A meal typed as an ordinary event. A picnic is the one that rain spoils. */
const isMeal = (title: string) =>
  /\b(breakfast|brunch|lunch|dinner|supper|restaurant|coffee)\b/i.test(title) && !/\bpicnic\b/i.test(title);

/** Something the weather reaches: an activity nothing says is indoors or a meal. */
export const isOutdoors = (item: PlanItemDTO) =>
  item.type === "activity" && !isIndoors(item.title, item.location) && !isMeal(item.title);

/** The rain that falls on an outdoor event still to come, within the days whose hours can be trusted. */
export function rainOn(
  forecast: TripForecast,
  trip: ForecastTrip,
  items: readonly PlanItemDTO[],
  item: PlanItemDTO,
  today: string,
  nowMs: number,
): RainWindow | null {
  const { timelineDate: date, sortInstant } = item;
  if (!date || !sortInstant || !isOpen(item) || !isOutdoors(item)) return null;
  const ahead = daysBetween(today, date);
  const place = placeForecast(forecast, eventPlace(trip, items, item));
  if (!place || ahead < 0 || ahead > FORECAST.hourlyDays) return null;
  const startMs = Date.parse(sortInstant);
  const endMs = liveEndMs(item, startMs);
  if (endMs <= nowMs) return null;
  return rainWindows(place, forecast.from, Math.max(startMs, nowMs), endMs)[0] ?? null;
}

export type DrierDay = { date: string; item: PlanItemDTO };

/**
 * The day to trade with so that less of the plan is rained on, counting both days before and after the swap (PLAN-12),
 * with the event of `date` it would keep dry. The fewest wet events wins, then the nearest day.
 */
export function swapForWeather(
  forecast: TripForecast,
  trip: ForecastTrip,
  items: readonly PlanItemDTO[],
  date: string,
  others: readonly string[],
  zone: string,
  today: string,
  nowMs: number,
  listed: OpeningHoursDTO,
): DrierDay | null {
  const wet = (plan: readonly PlanItemDTO[], days: readonly string[]) =>
    plan.filter((i) => days.includes(i.timelineDate!) && rainOn(forecast, trip, plan, i, today, nowMs));
  if (!wet(items, [date]).length) return null;
  const options = others.flatMap((other) => {
    if (daysBetween(today, other) > FORECAST.hourlyDays) return [];
    const plan = planSwap(items, [date, other], zone, nowMs);
    // Moving something into the past, or on top of something else, is no way to keep it dry.
    if (plan.moves.some((m) => m.past) || plan.overlaps.length) return [];
    // Nor is taking something to a time its place is listed as closed.
    if (plan.moves.some((m) => eventHours(listed, m.item, { date: m.to, time: m.item.localTime }))) return [];
    const moves = new Map(plan.moves.map((m) => [m.item.id, m]));
    const after = items.map((item) => {
      const move = moves.get(item.id);
      if (!move) return item;
      const sortInstant = move.startMs === null ? null : new Date(move.startMs).toISOString();
      return { ...item, timelineDate: move.to, localDate: move.to, sortInstant };
    });
    // A day without the forecast for what would move there only looks dry.
    const blind = after.some((item) => {
      if (!moves.has(item.id) || !item.sortInstant || !isOutdoors(item)) return false;
      const place = placeForecast(forecast, eventPlace(trip, after, item));
      const startMs = Date.parse(item.sortInstant);
      return !place || !known(place, forecast.from, startMs, liveEndMs(item, startMs));
    });
    const [before, then] = [wet(items, [date, other]), wet(after, [date, other])];
    const spared = before.find((i) => i.timelineDate === date && moves.has(i.id) && !then.some((t) => t.id === i.id));
    if (blind || !spared || then.length >= before.length) return [];
    return [{ date: other, item: spared, left: then.length, apart: Math.abs(daysBetween(date, other)) }];
  });
  const best = options.sort((a, b) => a.left - b.left || a.apart - b.apart)[0];
  return best ? { date: best.date, item: best.item } : null;
}
