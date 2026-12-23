import { describe, expect, it } from "vitest";
import { cardWeather, dayHeading, weatherAnswer } from "@/features/trips/weather/words";
import { matchDestination } from "@/server/modules/places/catalog";
import { atlasLocationOf } from "@/server/modules/trips/trips.mapper";
import type { PlanItemDTO } from "@/shared/dto";
import { hoursPlace } from "@/shared/opening-hours";
import { resolveLocal } from "@/shared/time";
import {
  dayPlace,
  dayStartMs,
  eventPlace,
  forecastDates,
  forecastPlaces,
  herePlace,
  isIndoors,
  placeForecast,
  rainOn,
  rainWindows,
  swapForWeather,
  usableForecast,
  type PlaceForecast,
  type TripForecast,
} from "@/shared/weather";

const ZONE = "Pacific/Honolulu";
const TODAY = "2026-12-22";
const HOUR = 3_600_000;
const NORTH = { latitude: 22.22, longitude: -159.58 };
const SOUTH = { latitude: 21.88, longitude: -159.47 };

const at = (date: string, time: string, zone = ZONE) =>
  (resolveLocal(date, time, zone, "earlier") as { epochMs: number }).epochMs;
const trip = { startDate: TODAY, endDate: "2026-12-31", timeZone: ZONE, atlasLocation: null };

function item(over: Partial<PlanItemDTO> & { id: string; date?: string; time?: string | null }): PlanItemDTO {
  const { date = TODAY, time = "14:00", ...rest } = over;
  return {
    type: "activity",
    title: over.id,
    outcome: null,
    location: null,
    notes: null,
    bookingStatus: "not_required",
    coordinates: { ...NORTH, source: "lookup" },
    durationMinutes: 120,
    localDate: date,
    localTime: time,
    timelineDate: date,
    sortInstant: time ? new Date(at(date, time, rest.timeZone ?? ZONE)).toISOString() : null,
    timeZone: null,
    timeDisambiguation: null,
    flightDetails: null,
    createdAt: "2026-01-01T00:00:00Z",
    ...rest,
  } as PlanItemDTO;
}

/** Twelve dry, known days from the start of today. `wet` names local stretches of likely rain. */
function place(
  where: typeof NORTH,
  wet: Array<[string, string, string]> = [],
  { code = 2, temperature = 24, zone = ZONE, rainCode = 63 } = {},
): PlaceForecast {
  const from = dayStartMs(TODAY, zone);
  const hours = 12 * 24;
  const series: PlaceForecast = {
    ...where,
    temperature: Array(hours).fill(temperature),
    code: Array(hours).fill(code),
    chance: Array(hours).fill(10),
    mm: Array(hours).fill(0),
  };
  for (const [date, start, end] of wet)
    for (let t = at(date, start, zone); t < at(date, end, zone); t += HOUR) {
      const i = (t - from) / HOUR;
      series.chance[i] = 80;
      series.mm[i] = 1;
      series.code[i] = rainCode;
    }
  return series;
}
const forecast = (places: PlaceForecast[], readAt = at(TODAY, "11:00"), zone = ZONE): TripForecast => ({
  readAt,
  from: dayStartMs(TODAY, zone),
  places,
});
const NOON = at(TODAY, "12:00");
const hours = (list: Array<{ startMs: number; endMs: number }>) =>
  list.map((w) => [(w.startMs - at(TODAY, "00:00")) / HOUR, (w.endMs - at(TODAY, "00:00")) / HOUR]);

describe("likely rain (TRIP-20)", () => {
  const windows = (p: PlaceForecast) =>
    hours(rainWindows(p, dayStartMs(TODAY, ZONE), at(TODAY, "00:00"), at(TODAY, "00:00") + 24 * HOUR));

  it("needs both the chance and the amount", () => {
    const p = place(NORTH);
    p.chance.splice(9, 2, 90, 49);
    p.mm.splice(9, 2, 0.1, 5);
    expect(windows(p)).toEqual([]);
  });

  it("joins over one dry or unknown hour, not two", () => {
    expect(
      windows(
        place(NORTH, [
          [TODAY, "09:00", "10:00"],
          [TODAY, "11:00", "12:00"],
        ]),
      ),
    ).toEqual([[9, 12]]);
    expect(
      windows(
        place(NORTH, [
          [TODAY, "09:00", "10:00"],
          [TODAY, "12:00", "13:00"],
        ]),
      ),
    ).toEqual([
      [9, 10],
      [12, 13],
    ]);
    const unknown = place(NORTH, [[TODAY, "09:00", "12:00"]]);
    unknown.mm[10] = null;
    expect(windows(unknown)).toEqual([[9, 12]]);
  });

  it("names snow and thunderstorms, from the worst of the window", () => {
    const kind = (rainCode: number) =>
      rainWindows(
        place(NORTH, [[TODAY, "09:00", "10:00"]], { rainCode }),
        dayStartMs(TODAY, ZONE),
        NOON - 9 * HOUR,
        NOON,
      )[0]!.kind;
    expect([kind(63), kind(73), kind(86), kind(95)]).toEqual(["rain", "snow", "snow", "thunderstorms"]);
  });
});

describe("which places a trip needs", () => {
  const near = { latitude: 22.2204, longitude: -159.5812, source: "lookup" as const };

  it("rounds to two decimals, merges within 8 km and leaves out flights and skipped events", () => {
    const places = forecastPlaces(
      trip,
      [
        item({ id: "a", coordinates: near }),
        item({ id: "b", time: "15:00", coordinates: { latitude: 22.21, longitude: -159.55, source: "lookup" } }),
        item({ id: "c", time: "16:00", coordinates: { ...SOUTH, source: "lookup" } }),
        item({ id: "d", type: "flight", coordinates: { latitude: 19.7, longitude: -156, source: "airport" } }),
        item({ id: "e", outcome: "skipped", coordinates: { latitude: 19.7, longitude: -156, source: "lookup" } }),
      ],
      TODAY,
    );
    expect(places).toEqual([NORTH, SOUTH]);
  });

  it("keeps at most twelve, the days nearest today first", () => {
    const far = Array.from({ length: 15 }, (_, i) =>
      item({
        id: `p${i}`,
        date: i < 14 ? TODAY : "2026-12-23",
        coordinates: { latitude: 10 + i, longitude: 0, source: "lookup" },
      }),
    ).reverse();
    const places = forecastPlaces(trip, far, TODAY);
    expect(places).toHaveLength(12);
    expect(places.map((p) => p.latitude)).not.toContain(24);
  });

  it("speaks only of today to ten days ahead", () => {
    expect(forecastDates(trip, TODAY)).toHaveLength(10);
    expect(forecastDates({ startDate: "2027-01-02", endDate: "2027-01-09" }, TODAY)).toEqual([]);
    expect(forecastDates({ startDate: "2027-01-01", endDate: "2027-01-09" }, TODAY)).toEqual(["2027-01-01"]);
    expect(forecastDates({ startDate: "2026-12-01", endDate: "2026-12-21" }, TODAY)).toEqual([]);
  });

  it("has nothing for a place further than 8 km from every fetched one", () => {
    const f = forecast([place(NORTH)]);
    expect(placeForecast(f, near)).toBe(f.places[0]);
    expect(placeForecast(f, SOUTH)).toBeNull();
    expect(placeForecast(f, null)).toBeNull();
  });
});

describe("rain on an event", () => {
  const rainy = forecast([place(NORTH, [[TODAY, "15:00", "17:00"]]), place(SOUTH)]);
  const hit = (over: Parameters<typeof item>[0], f = rainy, nowMs = NOON) =>
    rainOn(f, trip, [item(over)], item(over), TODAY, nowMs);

  it("marks an outdoor event it overlaps, at that event's own place", () => {
    expect(hit({ id: "Hāʻena Beach" })).toMatchObject({ kind: "rain", startMs: at(TODAY, "15:00") });
    expect(hit({ id: "Poʻipū Beach", coordinates: { ...SOUTH, source: "lookup" } })).toBeNull();
    expect(hit({ id: "early", time: "12:00", durationMinutes: 60 })).toBeNull();
  });

  it("marks neither indoor places, meals, stays, finished events nor events it cannot place", () => {
    expect(hit({ id: "Kauaʻi Museum" })).toBeNull();
    expect(hit({ id: "Visit", location: "Waikīkī Aquarium" })).toBeNull();
    expect(hit({ id: "Lunch with Mei" })).toBeNull();
    expect(hit({ id: "Picnic lunch" })).not.toBeNull();
    for (const type of ["meal", "lodging", "transport", "other"] as const) expect(hit({ id: "x", type })).toBeNull();
    expect(hit({ id: "done", outcome: "done" })).toBeNull();
    expect(hit({ id: "untimed", time: null })).toBeNull();
    expect(hit({ id: "unplaced", coordinates: null })).toBeNull();
    expect(hit({ id: "over" }, rainy, at(TODAY, "18:00"))).toBeNull();
  });

  it("knows what the words say is under a roof", () => {
    for (const words of ["Art Gallery", "Kuhio Market Hall", "Hotel spa", "Indoor climbing"])
      expect(isIndoors(words)).toBe(true);
    for (const words of ["Spanish Steps", "Farmers market", "Museumplein walk"]) expect(isIndoors(words)).toBe(false);
  });

  it("says nothing of hours beyond five days", () => {
    const f = forecast([place(NORTH, [["2026-12-28", "14:00", "16:00"]])]);
    expect(hit({ id: "later", date: "2026-12-28" }, f)).toBeNull();
    expect(dayHeading(f, trip, [item({ id: "later", date: "2026-12-28" })], "2026-12-28", TODAY)).toEqual({
      sky: "rain",
      temps: "24° / 24°",
      rain: "Rain possible",
    });
  });

  it.each(["Pacific/Kiritimati", "Pacific/Pago_Pago", "Asia/Kolkata"])("counts hours and days in %s", (zone) => {
    const f = forecast([place(NORTH, [[TODAY, "15:00", "17:00"]], { zone })], at(TODAY, "09:00", zone), zone);
    const beach = item({ id: "beach", timeZone: zone });
    const there = { ...trip, timeZone: zone };
    expect(rainOn(f, there, [beach], beach, TODAY, at(TODAY, "12:00", zone))).not.toBeNull();
    expect(dayHeading(f, there, [beach], TODAY, TODAY)?.rain).toBe("Rain 15:00 to 17:00");
    expect(dayHeading(f, there, [beach], "2026-12-23", TODAY)?.rain).toBeNull();
  });
});

describe("a drier day", () => {
  const days = [TODAY, "2026-12-23", "2026-12-24"];
  const wetToday = forecast([place(NORTH, [[TODAY, "14:00", "18:00"]])]);
  const swap = (items: PlanItemDTO[], f = wetToday) =>
    swapForWeather(f, trip, items, TODAY, days.slice(1), ZONE, TODAY, at(TODAY, "08:00"), {});

  it("offers the nearest day that keeps the event dry", () => {
    expect(swap([item({ id: "Beach" })])).toMatchObject({ date: "2026-12-23", item: { id: "Beach" } });
  });

  it("offers nothing when the event is booked, indoors or the other day is as wet", () => {
    expect(swap([item({ id: "Beach", bookingStatus: "booked" })])).toBeNull();
    expect(swap([item({ id: "Museum" })])).toBeNull();
    const everywhere = forecast([
      place(
        NORTH,
        days.map((d) => [d, "14:00", "18:00"]),
      ),
    ]);
    expect(swap([item({ id: "Beach" })], everywhere)).toBeNull();
  });

  it("does not take an event to a day its place is listed as closed", () => {
    const beach = item({ id: "Beach", location: "Kēʻē Beach" });
    const listed = {
      Beach: {
        place: hoursPlace(beach)!.key,
        url: "https://www.openstreetmap.org/way/1",
        days: { "2026-12-23": [], "2026-12-24": [{ from: 9 * 60, to: 17 * 60, sure: true }] },
      },
    };
    expect(
      swapForWeather(wetToday, trip, [beach], TODAY, days.slice(1), ZONE, TODAY, at(TODAY, "08:00"), listed),
    ).toMatchObject({ date: "2026-12-24" });
  });

  it("counts both days: trading one wet event for another is no help", () => {
    const items = [item({ id: "Beach" }), item({ id: "Hike", date: "2026-12-23" })];
    expect(swap(items)).toMatchObject({ date: "2026-12-24" });
    expect(
      swapForWeather(wetToday, trip, items, TODAY, ["2026-12-23"], ZONE, TODAY, at(TODAY, "08:00"), {}),
    ).toBeNull();
  });

  it("does not take a day it knows nothing about, or move an event into the past", () => {
    const blind = forecast([place(NORTH, [[TODAY, "14:00", "18:00"]])]);
    blind.places[0]!.mm.fill(null, 24);
    expect(swap([item({ id: "Beach" })], blind)).toBeNull();
    const later = forecast([place(NORTH, [["2026-12-23", "09:00", "12:00"]])]);
    const beach = item({ id: "Beach", date: "2026-12-23", time: "09:00" });
    expect(swapForWeather(later, trip, [beach], "2026-12-23", [TODAY], ZONE, TODAY, NOON, {})).toBeNull();
  });
});

describe("what it says", () => {
  const wet = forecast([place(NORTH, [[TODAY, "15:00", "17:00"]])]);
  const say = (f: TripForecast, items: PlanItemDTO[], nowMs = NOON, t = trip, today = TODAY) =>
    cardWeather(f, t, items, today, nowMs)?.text;

  it("says now, the rain to come and the outdoor event it falls on", () => {
    const meal = item({ id: "Lunch", type: "meal" });
    expect(say(wet, [meal])).toBe("24°C, partly cloudy. Rain likely 15:00 to 17:00.");
    expect(say(wet, [item({ id: "Hāʻena Beach" })])).toBe(
      "24°C, partly cloudy. Rain likely 15:00 to 17:00, during Hāʻena Beach.",
    );
    const afternoon = { ...wet, readAt: at(TODAY, "15:00") };
    expect(say(afternoon, [meal], at(TODAY, "15:30"))).toBe("24°C, rain until about 17:00.");
  });

  it("gives the first day before the trip", () => {
    const soon = { ...trip, startDate: "2026-12-24" };
    const f = forecast([place(NORTH, [["2026-12-24", "14:00", "17:00"]])]);
    const beach = item({ id: "Beach", date: "2026-12-24" });
    expect(say(f, [beach], NOON, soon)).toBe("Thu 24 Dec: 24° / 24°, rain likely 14:00 to 17:00.");
    expect(weatherAnswer(f, soon, [beach], TODAY, NOON, false)).toBe(say(f, [beach], NOON, soon));
  });

  it("says when it is from once it is three hours old, and is gone after two days", () => {
    const beach = [item({ id: "Lunch", type: "meal" })];
    expect(say(wet, beach, at(TODAY, "13:59"))).not.toContain("Forecast from");
    expect(say(wet, beach, at(TODAY, "14:00"))).toContain("Forecast from 11:00.");
    expect(say(wet, beach, at("2026-12-23", "08:00"), trip, "2026-12-23")).toContain("Forecast from Tue 11:00.");
    expect(usableForecast(wet, wet.readAt + 47 * HOUR)).toBe(wet);
    expect(usableForecast(wet, wet.readAt + 48 * HOUR)).toBeNull();
  });

  it("leaves out what it does not know, and never says 0°", () => {
    const f = forecast([place(NORTH)]);
    f.places[0]!.temperature.fill(null);
    expect(say(f, [item({ id: "Beach" })])).toBeUndefined();
    expect(dayHeading(f, trip, [item({ id: "Beach" })], TODAY, TODAY)).toBeNull();
  });

  it("speaks for each day from that day's own place", () => {
    const f = forecast([place(NORTH, [[TODAY, "15:00", "17:00"]]), place(SOUTH, [], { code: 0 })]);
    const items = [
      item({ id: "North" }),
      item({ id: "South", date: "2026-12-23", coordinates: { ...SOUTH, source: "lookup" } }),
    ];
    expect(dayHeading(f, trip, items, TODAY, TODAY)).toMatchObject({ sky: "rain", rain: "Rain 15:00 to 17:00" });
    expect(dayHeading(f, trip, items, "2026-12-23", TODAY)).toMatchObject({ sky: "clear", rain: null });
  });
});

describe("whose weather it is", () => {
  const pin = (latitude: number, longitude: number) => ({ latitude, longitude, source: "lookup" as const });
  const TOKYO = pin(35.68, 139.76);
  const SAPPORO = pin(43.06, 141.35);
  const LOOKOUT = pin(22.15, -159.65);
  const BEACH = pin(22.22, -159.58);
  const stay = (id: string, date: string, nights: number, coordinates: typeof TOKYO | null) =>
    item({ id, type: "lodging", date, time: "15:00", durationMinutes: nights * 1440, coordinates });
  const day = (n: number) => `2026-12-${22 + n}`;

  it("takes a day with only a stay from the stay, not from elsewhere on the trip", () => {
    const items = [item({ id: "Senso-ji", coordinates: TOKYO }), stay("Sapporo hotel", day(1), 2, SAPPORO)];
    expect(dayPlace(trip, items, day(0))).toEqual(TOKYO);
    expect(dayPlace(trip, items, day(1))).toEqual(SAPPORO);
    expect(dayPlace(trip, items, day(2))).toEqual(SAPPORO);
    // The morning they leave is still where they slept.
    expect(dayPlace(trip, items, day(3))).toEqual(SAPPORO);
    expect(forecastPlaces(trip, items, TODAY)).toEqual([
      { latitude: 35.68, longitude: 139.76 },
      { latitude: 43.06, longitude: 141.35 },
    ]);
  });

  it("says nothing of a day it cannot place on a trip that covers a country", () => {
    const items = [
      item({ id: "Senso-ji", coordinates: TOKYO }),
      item({ id: "Odori Park", date: day(2), coordinates: SAPPORO }),
      item({ id: "Ramen", type: "meal", date: day(3), coordinates: null }),
    ];
    expect(dayPlace(trip, items, day(3))).toBeNull();
    expect(dayPlace({ ...trip, atlasLocation: { ...TOKYO, city: true } }, items, day(3))).toBeNull();
    expect(dayHeading(forecast([place(TOKYO)]), trip, items, day(3), TODAY)).toBeNull();
  });

  it("puts an unpinned day in the one area the trip's pins share", () => {
    const items = [item({ id: "Lookout", coordinates: LOOKOUT }), item({ id: "Beach", time: "16:00" })];
    expect(dayPlace(trip, items, day(3))).toEqual(LOOKOUT);
  });

  it("speaks of the beach that is next, not the lookout that is over", () => {
    const items = [
      item({ id: "Lookout", time: "06:30", coordinates: LOOKOUT }),
      item({ id: "Beach", time: "15:00", coordinates: BEACH }),
    ];
    const f = forecast([place(LOOKOUT, [], { temperature: 17 }), place(BEACH)]);
    expect(herePlace(trip, items, TODAY, NOON)).toEqual(BEACH);
    expect(cardWeather(f, trip, items, TODAY, NOON)?.text).toBe("24°C, partly cloudy.");
    expect(herePlace(trip, items, TODAY, at(TODAY, "07:00"))).toEqual(LOOKOUT);
    expect(herePlace(trip, [...items, stay("Hotel", TODAY, 1, TOKYO)], TODAY, at(TODAY, "23:00"))).toEqual(TOKYO);
  });

  it("gives an event without a pin its day's place, and one far from every forecast nothing", () => {
    const hotel = stay("Hotel", TODAY, 1, BEACH);
    const walk = item({ id: "Walk", coordinates: null });
    const f = forecast([place(BEACH, [[TODAY, "14:00", "16:00"]])]);
    expect(eventPlace(trip, [hotel, walk], walk)).toEqual(BEACH);
    expect(rainOn(f, trip, [hotel, walk], walk, TODAY, NOON)).not.toBeNull();
    const away = item({ id: "Away", coordinates: TOKYO });
    expect(rainOn(f, trip, [hotel, away], away, TODAY, NOON)).toBeNull();
  });

  it("takes the destination of a trip without pins only when it is a city", () => {
    const destination = (name: string) => {
      const point = matchDestination(name)!;
      const atlasLocation = atlasLocationOf({
        atlas_latitude: point.latitude.toFixed(5),
        atlas_longitude: point.longitude.toFixed(5),
        atlas_source: "catalog",
      });
      return dayPlace({ ...trip, atlasLocation }, [], TODAY);
    };
    expect(destination("Japan")).toBeNull();
    expect(destination("Kyoto, Japan")).toMatchObject({ latitude: expect.closeTo(35, 0) });
  });
});

describe("only the waking day", () => {
  const heading = (...wet: Array<[string, string]>) =>
    dayHeading(
      forecast([
        place(
          NORTH,
          wet.map(([a, b]) => [TODAY, a, b]),
        ),
      ]),
      trip,
      [item({ id: "Beach" })],
      TODAY,
      TODAY,
    );
  const allDay = (a: string) => heading([a, "23:00"], ["23:00", "23:59"]);

  it("leaves out rain that is over by six, in the words and the icon", () => {
    expect(heading(["01:00", "05:00"])).toMatchObject({ rain: null, sky: "partly" });
  });

  it("says all day, until, from, and on and off", () => {
    expect(heading(["05:00", "09:00"])?.rain).toBe("Rain until 09:00");
    expect(allDay("18:00")?.rain).toBe("Rain from 18:00");
    expect(allDay("02:00")?.rain).toBe("Rain all day");
    expect(heading(["08:00", "09:00"], ["12:00", "13:00"])?.rain).toBe("Rain 08:00 to 09:00 and 12:00 to 13:00");
    expect(heading(["08:00", "09:00"], ["12:00", "13:00"], ["19:00", "21:00"])?.rain).toBe(
      "Rain on and off 08:00 to 21:00",
    );
  });

  it("never gives midnight as an hour on the card", () => {
    const f = forecast([place(NORTH, [[TODAY, "22:00", "23:59"]])]);
    const lunch = [item({ id: "Lunch", type: "meal" })];
    expect(cardWeather(f, trip, lunch, TODAY, NOON)?.text).toBe("24°C, partly cloudy. Rain likely from 22:00.");
    expect(cardWeather(f, trip, lunch, TODAY, at(TODAY, "22:30"))?.text).toContain("for the rest of the day.");
  });
});

describe("tomorrow, in the Ask bar", () => {
  const beach = [item({ id: "Lunch", type: "meal" })];
  const f = forecast([place(NORTH, [["2026-12-23", "14:00", "17:00"]])]);

  it("follows the card's line, and stands alone when asked for", () => {
    const tomorrow = "Tomorrow: 24° / 24°, rain likely 14:00 to 17:00.";
    expect(weatherAnswer(f, trip, beach, TODAY, NOON, false)).toBe(`24°C, partly cloudy. ${tomorrow}`);
    expect(weatherAnswer(f, trip, beach, TODAY, NOON, true)).toBe(tomorrow);
    expect(weatherAnswer(forecast([place(NORTH)]), trip, beach, TODAY, NOON, true)).toBe(
      "Tomorrow: 24° / 24°, no rain likely.",
    );
  });

  it("is left out when the trip ends today", () => {
    const last = { ...trip, endDate: TODAY };
    expect(weatherAnswer(f, last, beach, TODAY, NOON, false)).toBe("24°C, partly cloudy.");
    expect(weatherAnswer(f, last, beach, TODAY, NOON, true)).toBeNull();
  });
});

describe("the words", () => {
  it("names every thunderstorm code", () => {
    for (const code of [95, 96, 97, 99]) {
      const f = forecast([place(NORTH, [], { code })]);
      expect(cardWeather(f, trip, [item({ id: "Lunch", type: "meal" })], TODAY, NOON)?.text).toBe(
        "24°C, thunderstorms.",
      );
    }
  });

  it("tells a roof from a near miss", () => {
    for (const words of ["Van Gogh exhibition", "Sydney Opera House", "Sake brewery", "Shopping at the mall", "Spa"])
      expect(isIndoors(words)).toBe(true);
    for (const words of ["Space Needle", "A small hike", "National Mall", "Churchill Downs", "Arcadia Beach"])
      expect(isIndoors(words)).toBe(false);
  });
});

describe("a swap that would overlap", () => {
  it("is not offered: the demo's afternoon beach would run into tomorrow's flight", () => {
    const wetToday = forecast([place(NORTH, [[TODAY, "14:00", "18:00"]])]);
    const flight = item({ id: "LIH → HNL", type: "flight", date: "2026-12-23", time: "15:10", durationMinutes: 40 });
    const beach = item({ id: "Beach", time: "15:00" });
    const offer = (items: PlanItemDTO[]) =>
      swapForWeather(wetToday, trip, items, TODAY, ["2026-12-23"], ZONE, TODAY, at(TODAY, "08:00"), {});
    expect(offer([beach])).not.toBeNull();
    expect(offer([beach, flight])).toBeNull();
  });
});
