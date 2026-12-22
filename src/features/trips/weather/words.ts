import type { PlanItemDTO, TripSummaryDTO } from "@/shared/dto";
import { addDays, dateInZone, timeInZone } from "@/shared/time";
import { comparePlanItems } from "@/shared/trip-insights";
import {
  dayPlace,
  dayStartMs,
  dayWeather,
  eventPlace,
  FORECAST,
  herePlace,
  placeForecast,
  rainOn,
  rainTimes,
  rainWindows,
  rainWord,
  weatherNow,
  type RainKind,
  type RainWindow,
  type Sky,
  type TripForecast,
} from "@/shared/weather";
import { fmtDay } from "@/lib/format";

type Trip = Pick<TripSummaryDTO, "startDate" | "endDate" | "timeZone" | "atlasLocation">;

export type CardWeather = {
  sky: Sky;
  text: string;
  /** Today's rain where the line speaks of, to draw along the day's path. */
  rain: RainWindow[];
};

const SKY_OF: Record<RainKind, Sky> = { rain: "rain", snow: "snow", thunderstorms: "storm" };

/** A day's high and low, and the rain it has in the waking hours, under a name for the day. */
function dayLine(
  forecast: TripForecast,
  trip: Trip,
  items: readonly PlanItemDTO[],
  date: string,
  today: string,
  name: string,
) {
  const day = dayWeather(forecast, dayPlace(trip, items, date), date, trip.timeZone, today);
  if (!day) return null;
  const word = day.windows[0] && rainWord(day.windows[0].kind).toLowerCase();
  const rain = !word
    ? null
    : day.hourly
      ? `${word} likely ${rainTimes(day.windows, date, trip.timeZone)}`
      : `${word} possible`;
  return { sky: day.sky, temps: `${name}: ${day.high}° / ${day.low}°`, rain };
}

/** What a card says about the weather: now and the rain to come on the trip, the first day before it. */
export function cardWeather(
  forecast: TripForecast,
  trip: Trip,
  items: readonly PlanItemDTO[],
  today: string,
  nowMs: number,
): CardWeather | null {
  if (today > trip.endDate) return null;
  const zone = trip.timeZone;
  const read = dateInZone(zone, forecast.readAt);
  const since =
    nowMs - forecast.readAt < FORECAST.staleMs
      ? ""
      : ` Forecast from ${read === today ? "" : `${fmtDay(read).split(" ")[0]} `}${timeInZone(zone, forecast.readAt)}.`;

  if (today < trip.startDate) {
    const first = dayLine(forecast, trip, items, trip.startDate, today, fmtDay(trip.startDate));
    if (!first) return null;
    const rain = first.rain ? `, ${first.rain}` : "";
    return { sky: first.sky, text: `${first.temps}${rain}.${since}`, rain: [] };
  }

  const here = placeForecast(forecast, herePlace(trip, items, today, nowMs));
  const [wet] = items
    .filter((i) => i.timelineDate === today)
    .sort(comparePlanItems)
    .flatMap((item) => {
      const window = rainOn(forecast, trip, items, item, today, nowMs);
      const place = placeForecast(forecast, eventPlace(trip, items, item));
      return window ? [{ item, window, place: place! }] : [];
    });
  const [dayFrom, dayTo] = [dayStartMs(today, zone), dayStartMs(addDays(today, 1), zone)];
  const window = wet?.window ?? (here ? rainWindows(here, forecast.from, nowMs, dayTo)[0] : undefined);
  const now = here && weatherNow(here, forecast.from, nowMs);
  const running = window !== undefined && window.startMs <= nowMs;
  const during = wet ? `, during ${wet.item.title}` : "";
  // Words that already say it is raining only need to say until when.
  const falling = running && (!wet || wet.place === here) && now && isFalling(now.sky);
  const times = window && rainTimes([window], today, zone, nowMs, falling ? "about" : undefined);
  const said: string[] = [];
  if (now && now.temperature !== null) {
    const words = now.words ? `, ${now.words}` : "";
    said.push(`${now.temperature}°C${words}${falling && words ? ` ${times}${during}` : ""}.`);
  }
  if (window && !(falling && now.words && now.temperature !== null))
    said.push(`${rainWord(window.kind)} likely ${times}${during}.`);
  if (!said.length) return null;
  const place = wet?.place ?? here;
  return {
    sky: running ? SKY_OF[window.kind] : (now?.sky ?? "cloudy"),
    text: said.join(" ") + since,
    rain: place ? rainWindows(place, forecast.from, dayFrom, dayTo) : [],
  };
}

const isFalling = (sky: Sky | null) => sky === "rain" || sky === "snow" || sky === "storm";

/** TRIP-17: what the Ask bar answers about the weather, or null when the forecast has nothing on it. */
export function weatherAnswer(
  forecast: TripForecast,
  trip: Trip,
  items: readonly PlanItemDTO[],
  today: string,
  nowMs: number,
  tomorrow: boolean,
): string | null {
  const next = addDays(today, 1);
  const day =
    next >= trip.startDate && next <= trip.endDate ? dayLine(forecast, trip, items, next, today, "Tomorrow") : null;
  const then = day && `${day.temps}, ${day.rain ?? "no rain likely"}.`;
  if (tomorrow) return then;
  const card = cardWeather(forecast, trip, items, today, nowMs)?.text;
  // Before the trip the card is already about a day to come.
  return [card, today >= trip.startDate && then].filter(Boolean).join(" ") || null;
}

export type DayHeading = { sky: Sky; temps: string; rain: string | null };

/** A day heading's high and low, and when it rains or whether it may. */
export function dayHeading(
  forecast: TripForecast,
  trip: Trip,
  items: readonly PlanItemDTO[],
  date: string,
  today: string,
): DayHeading | null {
  const day = dayWeather(forecast, dayPlace(trip, items, date), date, trip.timeZone, today);
  if (!day) return null;
  const word = day.windows[0] && rainWord(day.windows[0].kind);
  return {
    sky: day.sky,
    temps: `${day.high}° / ${day.low}°`,
    rain: !word ? null : day.hourly ? `${word} ${rainTimes(day.windows, date, trip.timeZone)}` : `${word} possible`,
  };
}
