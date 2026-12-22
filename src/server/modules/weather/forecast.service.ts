import "server-only";
import type { Kysely } from "kysely";
import { requireTripRead } from "@/server/auth/access";
import type { Actor } from "@/server/auth/actor";
import type { DB } from "@/server/core/db/schema";
import { resolveCustomUpstream, TtlLruCache } from "@/server/core/lru";
import { itemDto } from "@/server/modules/items/items.mapper";
import { liveItems } from "@/server/modules/items/items.repository";
import { tripSummary } from "@/server/modules/trips/trips.mapper";
import type { LatLon } from "@/shared/dto";
import { addDays, dateInZone } from "@/shared/time";
import {
  dayStartMs,
  forecastDates,
  forecastPlaces,
  type ForecastAnswer,
  type PlaceForecast,
  type TripForecast,
} from "@/shared/weather";

/** TRIP-20: forecasts from Open-Meteo, which is told coordinates rounded to about a kilometre and nothing else. */
const [TTL_MS, FAILED_TTL_MS, TIMEOUT_MS] = [3_600_000, 5 * 60_000, 5000];
const PUBLIC_URL = "https://api.open-meteo.com";
/** The last day anyone is told about is ten days off in its own zone, which can reach two days further in GMT. */
const UPSTREAM_DAYS = 12;
const HOUR_S = 3600;
const HOURLY = ["temperature_2m", "precipitation_probability", "precipitation", "weather_code"] as const;

type Series = { readAt: number; from: number } & Pick<PlaceForecast, "temperature" | "code" | "chance" | "mm">;

const cache = new TtlLruCache<string, Series | "failed">({ maxSize: 500, globalKey: "__fnForecastCache" });
/** Requests under way, so that two asking at once share one. */
const pending = new Map<string, Promise<Series | "failed">>();

/** Forgets every forecast; for tests. */
export function clearForecastCacheForTests(): void {
  cache.clear();
  pending.clear();
}

function upstream(): string | null {
  const custom = resolveCustomUpstream(process.env.WEATHER_BASE_URL);
  return custom.kind === "disabled" ? null : custom.kind === "custom" ? custom.baseUrl : PUBLIC_URL;
}

/** Whether this installation shows weather at all. */
export const weatherOn = () => upstream() !== null;

const keyOf = (at: LatLon) => `${at.latitude},${at.longitude}`;

const column = (value: unknown, length: number): Array<number | null> | null =>
  Array.isArray(value) &&
  value.length === length &&
  value.every((v) => v === null || (typeof v === "number" && Number.isFinite(v)))
    ? (value as Array<number | null>)
    : null;

/**
 * One place's answer, by the hour that starts at each time. The service gives rain and its chance for the hour before a
 * time, so they are taken from the next one; nothing past here has to know that.
 */
function parsePlace(value: unknown, readAt: number): Series | null {
  const hourly = (value as { hourly?: Record<string, unknown> } | null)?.hourly;
  const time = hourly?.time;
  if (!Array.isArray(time) || time.length < 2) return null;
  if (!time.every((t, i) => typeof t === "number" && t === (time[0] as number) + i * HOUR_S)) return null;
  const [temperature, chance, mm, code] = HOURLY.map((name) => column(hourly![name], time.length));
  if (!temperature || !chance || !mm || !code) return null;
  const rounded = (list: Array<number | null>) => list.map((v) => (v === null ? null : Math.round(v)));
  return {
    readAt,
    from: (time[0] as number) * 1000,
    temperature: rounded(temperature.slice(0, -1)),
    code: code.slice(0, -1),
    chance: chance.slice(1),
    mm: mm.slice(1),
  };
}

async function fetchPlaces(base: string, places: readonly LatLon[]): Promise<Array<Series | null>> {
  const list = (pick: (p: LatLon) => number) => places.map(pick).join(",");
  const url =
    `${base}/v1/forecast?latitude=${list((p) => p.latitude)}&longitude=${list((p) => p.longitude)}` +
    `&hourly=${HOURLY.join(",")}&timeformat=unixtime&timezone=GMT&past_days=1&forecast_days=${UPSTREAM_DAYS}`;
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
      headers: { Accept: "application/json", "User-Agent": "FieldNotes/1.0" },
    });
    if (!res.ok) throw new Error(`status ${res.status}`);
    const body: unknown = await res.json();
    // Several places come as a list, one as an object of its own.
    const answers = Array.isArray(body) ? body : [body];
    if (answers.length !== places.length) throw new Error("an answer for other places");
    const readAt = Date.now();
    return answers.map((a) => parsePlace(a, readAt));
  } catch {
    return places.map(() => null);
  }
}

/** A series for each place, from memory or in one request for those it lacks. */
export function seriesFor(base: string, places: readonly LatLon[]): Promise<Array<Series | "failed">> {
  const missing = places.filter((p) => !cache.has(keyOf(p)) && !pending.has(keyOf(p)));
  if (missing.length) {
    const asked = fetchPlaces(base, missing);
    missing.forEach((place, i) => {
      const key = keyOf(place);
      pending.set(
        key,
        asked.then((all) => {
          const series = all[i] ?? "failed";
          cache.set(key, series, series === "failed" ? FAILED_TTL_MS : TTL_MS);
          pending.delete(key);
          return series;
        }),
      );
    });
  }
  return Promise.all(places.map((p) => pending.get(keyOf(p)) ?? cache.get(keyOf(p))!));
}

/** The forecast of a trip's places for the days it can show. */
export async function getTripForecast(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  now = Date.now(),
): Promise<ForecastAnswer> {
  const access = await requireTripRead(db, actor, tripId);
  const base = upstream();
  if (!base) return { forecast: null };
  const trip = tripSummary(access.trip, access, new Date(now));
  const zone = trip.timeZone;
  const today = dateInZone(zone, now);
  const dates = forecastDates(trip, today);
  if (!dates.length) return { forecast: null };
  const items = (await liveItems(db, trip.id)).map((r) => itemDto(r, zone, today));
  const places = forecastPlaces(trip, items, today);
  if (!places.length) return { forecast: null };
  const all = await seriesFor(base, places);
  const failed = all.includes("failed");
  const found = places.flatMap((place, i) => (all[i] === "failed" ? [] : [{ place, series: all[i] as Series }]));
  const forecast = found.length ? assemble(found, dates, zone) : null;
  return { forecast, ...(failed ? { unavailable: true as const } : {}) };
}

/** Lines the places up from the first hour that can be shown, and leaves out what can't. */
function assemble(
  found: ReadonlyArray<{ place: LatLon; series: Series }>,
  dates: readonly string[],
  zone: string,
): TripForecast {
  // The service's hours start on the hour in GMT; a zone half an hour off starts its day in the middle of one.
  const first = Math.floor(dayStartMs(dates[0]!, zone) / 3_600_000) * 3_600_000;
  const hours = Math.ceil((dayStartMs(addDays(dates.at(-1)!, 1), zone) - first) / 3_600_000);
  const places = found.map(({ place, series }) => {
    const offset = (first - series.from) / 3_600_000;
    const slice = (list: Array<number | null>) => Array.from({ length: hours }, (_, i) => list[offset + i] ?? null);
    return {
      ...place,
      temperature: slice(series.temperature),
      code: slice(series.code),
      chance: slice(series.chance),
      mm: slice(series.mm),
    };
  });
  return { readAt: Math.min(...found.map((f) => f.series.readAt)), from: first, places };
}

/** What can be had of a trip's forecast without keeping an AI answer waiting: the request goes on for next time. */
export function forecastSoon(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  waitMs = 3000,
): Promise<TripForecast | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), waitMs)));
  const asked = getTripForecast(db, actor, tripId).then(
    (answer) => answer.forecast,
    () => null,
  );
  return Promise.race([asked, late]).finally(() => clearTimeout(timer));
}
