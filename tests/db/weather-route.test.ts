import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/server/auth/actor";
import { resetRateLimits } from "@/server/core/rate-limit";
import { createItem } from "@/server/modules/items/items.service";
import { createTrip } from "@/server/modules/trips/trips.service";
import { clearForecastCacheForTests, forecastSoon } from "@/server/modules/weather/forecast.service";
import type { ForecastAnswer } from "@/shared/weather";
import { addDays, dateInZone } from "@/shared/time";
import { event, grant, makeActor, reset, testDb, tripInput } from "./helpers";

const session = vi.hoisted(() => ({ actor: null as Actor | null }));
vi.mock("@/server/auth/session", async () => {
  const { HttpError } = await import("@/server/core/http/errors");
  return {
    currentActor: async () => session.actor,
    requireActor: async () => {
      if (!session.actor) throw new HttpError(401, "unauthenticated", "Sign in to continue.");
      return session.actor;
    },
  };
});

const { GET } = await import("@/app/api/trips/[tripId]/weather/route");

const ZONE = "Pacific/Honolulu";
const today = dateInZone(ZONE, Date.now());
let owner: Actor;
let viewer: Actor;
let stranger: Actor;
let asked: string[];

/** Every place gets the same dry days, from yesterday (GMT). */
const upstream = () =>
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    const start = Math.floor(Date.now() / 86_400_000 - 1) * 86_400;
    const time = Array.from({ length: 13 * 24 }, (_, h) => start + h * 3600);
    const all = (v: number) => time.map(() => v);
    const answers = new URL(url).searchParams
      .get("latitude")!
      .split(",")
      .map(() => ({
        hourly: {
          time,
          temperature_2m: all(25),
          weather_code: all(2),
          precipitation_probability: all(0),
          precipitation: all(0),
        },
      }));
    return Response.json(answers.length === 1 ? answers[0] : answers);
  });

beforeEach(async () => {
  await reset();
  resetRateLimits();
  clearForecastCacheForTests();
  vi.unstubAllEnvs();
  asked = [];
  upstream();
  owner = await makeActor("owner@example.com", "Link");
  viewer = await makeActor("viewer@example.com", "Sam");
  stranger = await makeActor("stranger@example.com", "Kim");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function makeTrip(startDate = today, endDate = addDays(today, 3)) {
  const trip = await createTrip(testDb(), owner, {
    ...tripInput,
    title: "Secret anniversary",
    startDate,
    endDate,
    timeZone: ZONE,
  });
  await createItem(testDb(), owner, trip.id, {
    ...event({ localDate: startDate, title: "Surprise picnic" }),
    mapUrl: "https://www.google.com/maps/@22.220431,-159.581233,15z",
  });
  return trip.id;
}

async function get(as: Actor | null, tripId: string) {
  session.actor = as;
  const res = await GET(new Request("http://localhost:3000/api/x"), { params: Promise.resolve({ tripId }) });
  return {
    status: res.status,
    cache: res.headers.get("cache-control"),
    body: (await res.json()) as ForecastAnswer,
  };
}

describe("GET /api/trips/[tripId]/weather (TRIP-20)", () => {
  it("answers everyone who can read the trip, and tells the service only rounded coordinates", async () => {
    const tripId = await makeTrip();
    await grant(tripId, viewer);
    const { status, cache, body } = await get(viewer, tripId);
    expect([status, cache]).toEqual([200, "private, no-store"]);
    expect(body.unavailable).toBeUndefined();
    expect(body.forecast!.places[0]).toMatchObject({ latitude: 22.22, longitude: -159.58 });
    expect(body.forecast!.places[0]!.temperature).toHaveLength(4 * 24);
    expect((await get(owner, tripId)).status).toBe(200);
    expect(asked).toHaveLength(1);
    expect([...new URL(asked[0]!).searchParams.keys()].sort()).toEqual([
      "forecast_days",
      "hourly",
      "latitude",
      "longitude",
      "past_days",
      "timeformat",
      "timezone",
    ]);
    expect(asked[0]).toContain("latitude=22.22&longitude=-159.58&");
    expect(asked[0]).not.toMatch(/anniversary|picnic|Link|owner/i);
  });

  it("refuses the signed out and those without access, before asking anything", async () => {
    const tripId = await makeTrip();
    expect((await get(null, tripId)).status).toBe(401);
    expect((await get(stranger, tripId)).status).toBe(404);
    expect(asked).toEqual([]);
  });

  it("asks nothing when weather is off, the trip is over or it starts more than ten days ahead", async () => {
    const over = await makeTrip(addDays(today, -5), addDays(today, -1));
    const far = await makeTrip(addDays(today, 11), addDays(today, 14));
    const near = await makeTrip();
    for (const tripId of [over, far]) expect((await get(owner, tripId)).body).toEqual({ forecast: null });
    vi.stubEnv("WEATHER_BASE_URL", "off");
    expect((await get(owner, near)).body).toEqual({ forecast: null });
    expect(asked).toEqual([]);
  });

  it("says the forecast is unavailable, with a 200, when the service fails", async () => {
    const tripId = await makeTrip();
    vi.stubGlobal("fetch", async () => new Response("no", { status: 503 }));
    const { status, body } = await get(owner, tripId);
    expect([status, body]).toEqual([200, { forecast: null, unavailable: true }]);
  });

  it("limits how often one person may ask", async () => {
    const tripId = await makeTrip();
    let last = 200;
    for (let i = 0; i < 121; i++) last = (await get(owner, tripId)).status;
    expect(last).toBe(429);
  });

  it("does not keep an AI answer waiting for a slow service", async () => {
    const tripId = await makeTrip();
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    expect(await forecastSoon(testDb(), owner, tripId, 20)).toBeNull();
  });
});
