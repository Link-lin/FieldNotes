import { sql, type Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/server/auth/actor";
import type { Later } from "@/server/core/later";
import { buildTripContext } from "@/server/modules/ai/context";
import { createItem, getItem, updateItem } from "@/server/modules/items/items.service";
import { itemInputOf } from "@/server/modules/items/items.ai";
import { clearAutoPinAttemptedForTests } from "@/server/modules/places/auto-pin.service";
import { clearFailedHoursForTests, lookUpHours } from "@/server/modules/places/hours.service";
import { queueTripLookups } from "@/server/modules/places/lookups.service";
import { createTrip, getTripDetail } from "@/server/modules/trips/trips.service";
import * as m0026 from "../../db/migrations/0026_place_hours";
import { event, grant, makeActor, NOW, reset, testDb, tripInput } from "./helpers";

const PIN = { latitude: 34.96714, longitude: 135.77267 };
const DAY_MS = 24 * 3_600_000;
const NAME = "Fushimi Inari Taisha";
/** Far enough off to be still to come by any clock: work queued for later reads the real one. */
const trip = { ...tripInput, startDate: "2099-11-15", endDate: "2099-11-24" };

let owner: Actor;
let viewer: Actor;
let tripId: string;

/** A stand-in for Geoapify: what it knows is by `places` and `details`, and `asked` keeps every address asked of it. */
function geoapify() {
  const world = {
    asked: [] as URL[],
    down: false,
    places: [{ id: "shrine", name: NAME, lat: PIN.latitude + 0.0005, lon: PIN.longitude }] as Array<{
      id: string;
      name: string;
      lat: number;
      lon: number;
      other_names?: Record<string, string>;
    }>,
    hours: { shrine: "Mo-Su 09:00-17:00" } as Record<string, string>,
    categories: {} as Record<string, string[]>,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      world.asked.push(url);
      if (world.down) return new Response("no", { status: 500 });
      if (url.pathname === "/v1/geocode/search")
        return Response.json({
          results: world.places.map((p) => ({
            place_id: p.id,
            name: p.name,
            other_names: p.other_names,
            formatted: `${p.name}, Kyoto, Japan`,
            lat: p.lat,
            lon: p.lon,
            result_type: "amenity",
          })),
        });
      const id = url.searchParams.get("id")!;
      return Response.json({
        features: [
          {
            properties: {
              opening_hours: world.hours[id],
              categories: world.categories[id],
              country_code: "jp",
              state: "Kyoto Prefecture",
              datasource: { raw: { osm_type: "w", osm_id: id.length } },
            },
          },
        ],
      });
    }),
  );
  return world;
}

const visit = (over: Partial<Record<string, unknown>> = {}) =>
  event({
    localDate: "2099-11-17",
    title: "Morning at the shrine",
    location: NAME,
    mapUrl: `${PIN.latitude}, ${PIN.longitude}`,
    ...over,
  });
const add = (over: Partial<Record<string, unknown>> = {}) => createItem(testDb(), owner, tripId, visit(over), NOW);
const rows = () => testDb().selectFrom("place_hours").selectAll().execute();
const detail = (actor = owner) => getTripDetail(testDb(), actor, tripId, NOW);

beforeEach(async () => {
  await reset();
  clearAutoPinAttemptedForTests();
  clearFailedHoursForTests();
  vi.stubEnv("GEOAPIFY_API_KEY", "test-key");
  owner = await makeActor("owner@example.com", "Link");
  viewer = await makeActor("viewer@example.com", "Sam");
  tripId = (await createTrip(testDb(), owner, trip, NOW)).id;
  await grant(tripId, viewer, "accepted", "viewer");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("PLAN-13: looking a place's hours up", () => {
  it("sends the name, the pin and the key, and nothing else", async () => {
    const world = geoapify();
    const item = await add();
    await lookUpHours(testDb(), tripId, [item.id], NOW);
    expect(world.asked.map((u) => [u.host + u.pathname, Object.fromEntries(u.searchParams)])).toEqual([
      [
        "api.geoapify.com/v1/geocode/search",
        {
          text: NAME,
          filter: `circle:${PIN.longitude},${PIN.latitude},300`,
          limit: "5",
          format: "json",
          apiKey: "test-key",
        },
      ],
      ["api.geoapify.com/v2/place-details", { id: "shrine", apiKey: "test-key" }],
    ]);
  });

  it("puts the listed hours in the page, for a viewer too, and tells open pages", async () => {
    const world = geoapify();
    const item = await add();
    const before = (await detail()).trip.version;
    await lookUpHours(testDb(), tripId, [item.id], NOW);
    const seen = await detail(viewer);
    expect(seen.trip.version).toBe(before + 1);
    expect(seen.openingHours[item.id]!.url).toBe("https://www.openstreetmap.org/way/6");
    expect(seen.openingHours[item.id]!.days["2099-11-17"]).toEqual([{ from: 540, to: 1020, sure: true }]);
    expect(Object.keys(seen.openingHours[item.id]!.days)).toContain("2099-11-25");
    expect(world.asked).toHaveLength(2);
  });

  it("keeps a row that says nothing about the trip or who is on it", async () => {
    geoapify();
    await lookUpHours(testDb(), tripId, [(await add({ notes: "Meet Link here" })).id], NOW);
    const [row] = await rows();
    expect(Object.keys(row!).sort()).toEqual([
      "checked_at",
      "country_code",
      "fingerprint",
      "hours",
      "osm_url",
      "state",
    ]);
    expect(row!.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    const written = JSON.stringify(row);
    for (const private_ of [tripId, owner.userId, "Fushimi", "Morning", "Link", String(PIN.latitude)])
      expect(written).not.toContain(private_);
  });

  it("refuses a place of that name further off than 300 m, and another name next door", async () => {
    const world = geoapify();
    world.places = [
      { id: "far", name: NAME, lat: PIN.latitude + 0.004, lon: PIN.longitude },
      { id: "other", name: "Fushimi Momoyama Castle", lat: PIN.latitude, lon: PIN.longitude },
    ];
    const item = await add();
    await lookUpHours(testDb(), tripId, [item.id], NOW);
    expect(world.asked).toHaveLength(1);
    expect(await rows()).toMatchObject([{ hours: null, osm_url: null }]);
    expect((await detail()).openingHours).toEqual({});
  });

  it("carries the day of an event that is further ahead than the days carried for every place", async () => {
    geoapify();
    const long = (await createTrip(testDb(), owner, { ...trip, endDate: "2100-06-01" }, NOW)).id;
    const item = await createItem(testDb(), owner, long, visit({ localDate: "2100-05-20" }), NOW);
    await lookUpHours(testDb(), long, [item.id], NOW);
    const { days } = (await getTripDetail(testDb(), owner, long, NOW)).openingHours[item.id]!;
    expect(Object.keys(days)).toHaveLength(64);
    expect(days["2100-05-20"]).toEqual([{ from: 540, to: 1020, sure: true }]);
  });

  it("refuses a name that is only partly the same", async () => {
    const world = geoapify();
    world.places = [{ id: "shrine", name: "Paia Fish Market", lat: PIN.latitude, lon: PIN.longitude }];
    await lookUpHours(testDb(), tripId, [(await add({ location: "Paia Fish Grill" })).id], NOW);
    expect(world.asked).toHaveLength(1);
    expect(await rows()).toMatchObject([{ hours: null }]);
  });

  it("takes a longer name when it is the only one, and neither when two places have it", async () => {
    const world = geoapify();
    const [restaurant, barber] = ["Kimo's Restaurant", "Kimo's Barber Shop"].map((name, i) => ({
      id: ["shrine", "barber"][i]!,
      name,
      lat: PIN.latitude + 0.001 * (1 - i),
      lon: PIN.longitude,
    }));
    const item = await add({ location: "Kimo's" });
    world.places = [restaurant!, barber!];
    await lookUpHours(testDb(), tripId, [item.id], NOW);
    expect(await rows()).toMatchObject([{ hours: null }]);
    world.places = [restaurant!];
    await lookUpHours(testDb(), tripId, [item.id], new Date(NOW.getTime() + 31 * DAY_MS));
    expect(await rows()).toMatchObject([{ hours: "Mo-Su 09:00-17:00" }]);
  });

  it("takes the branch nearest the pin", async () => {
    const world = geoapify();
    world.places = [
      { id: "branch-2", name: NAME, lat: PIN.latitude + 0.002, lon: PIN.longitude },
      { id: "branch-one", name: NAME, lat: PIN.latitude + 0.0002, lon: PIN.longitude },
    ];
    world.hours = { "branch-2": "Mo off", "branch-one": "10:00-11:00" };
    const item = await add();
    await lookUpHours(testDb(), tripId, [item.id], NOW);
    expect(await rows()).toMatchObject([{ hours: "10:00-11:00" }]);
  });

  it("knows a place by the name on its door, not only the English one", async () => {
    const world = geoapify();
    world.places[0] = { ...world.places[0]!, name: "Prado Museum", other_names: { name: "Museo del Prado" } };
    await lookUpHours(testDb(), tripId, [(await add({ location: "Museo del Prado" })).id], NOW);
    expect(await rows()).toMatchObject([{ hours: "Mo-Su 09:00-17:00" }]);
  });

  describe("beside a stop of the same name", () => {
    const at = (metres: number) => ({ lat: PIN.latitude + metres / 111_000, lon: PIN.longitude });
    const world = (kinds: string[][]) => {
      const made = geoapify();
      made.places = kinds.map((_, i) => ({ id: `place-${i}`, name: NAME, ...at(20 * i) }));
      made.categories = Object.fromEntries(kinds.map((kind, i) => [`place-${i}`, kind]));
      made.hours = Object.fromEntries(kinds.map((_, i) => [`place-${i}`, `Mo-Su 1${i}:00-20:00`]));
      return made;
    };
    const STATION = ["public_transport", "public_transport.train"];
    const ENTRANCE = ["heritage", "public_transport.subway.entrance"];
    const SIGHT = ["building", "building.transportation", "tourism.attraction"];
    const listed = async () => {
      await lookUpHours(testDb(), tripId, [(await add()).id], NOW);
      return (await rows())[0]!.hours;
    };

    it("takes the sight, though the pin is on the station", async () => {
      const { asked } = world([STATION, ENTRANCE, SIGHT, SIGHT]);
      expect(await listed()).toBe("Mo-Su 12:00-20:00");
      expect(asked).toHaveLength(4);
    });

    it("never gives a sight without hours those of its station", async () => {
      const made = world([STATION, SIGHT]);
      delete made.hours["place-1"];
      expect(await listed()).toBeNull();
    });

    it("takes the station when nothing else has the name, the nearest first", async () => {
      world([STATION, ENTRANCE]);
      expect(await listed()).toBe("Mo-Su 10:00-20:00");
    });

    it("does not fall back on a place that only has a longer name", async () => {
      const made = world([STATION, SIGHT]);
      made.places[1]!.name = `${NAME} Gift Shop`;
      expect(await listed()).toBe("Mo-Su 10:00-20:00");
    });
  });

  it("keeps 'no hours' as an answer, for 30 days", async () => {
    const world = geoapify();
    world.hours = {};
    const item = await add();
    await lookUpHours(testDb(), tripId, [item.id], NOW);
    expect(await rows()).toMatchObject([{ hours: null }]);
    await lookUpHours(testDb(), tripId, [item.id], new Date(NOW.getTime() + 29 * DAY_MS));
    expect(world.asked).toHaveLength(2);
    await lookUpHours(testDb(), tripId, [item.id], new Date(NOW.getTime() + 31 * DAY_MS));
    expect(world.asked).toHaveLength(4);
  });

  it("asks once for two events at the same place", async () => {
    const world = geoapify();
    const [a, b] = [await add(), await add({ localDate: "2099-11-18" })];
    await Promise.all([
      lookUpHours(testDb(), tripId, [a.id, b.id], NOW),
      lookUpHours(testDb(), tripId, [a.id, b.id], NOW),
    ]);
    expect(world.asked).toHaveLength(2);
    expect(Object.keys((await detail()).openingHours)).toHaveLength(2);
  });

  it("tells every trip that was waiting on the same place", async () => {
    const world = geoapify();
    const mine = await add();
    const other = (await createTrip(testDb(), owner, trip, NOW)).id;
    const theirs = await createItem(testDb(), owner, other, visit(), NOW);
    const version = async (id: string) => (await getTripDetail(testDb(), owner, id, NOW)).trip.version;
    const before = [await version(tripId), await version(other)];
    await Promise.all([lookUpHours(testDb(), tripId, [mine.id], NOW), lookUpHours(testDb(), other, [theirs.id], NOW)]);
    expect(world.asked).toHaveLength(2);
    expect([await version(tripId), await version(other)]).toEqual(before.map((v) => v + 1));
  });

  it("keeps nothing of a failure and leaves it alone for 30 minutes", async () => {
    const world = geoapify();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    world.down = true;
    const item = await add();
    await lookUpHours(testDb(), tripId, [item.id], NOW);
    expect(await rows()).toEqual([]);
    world.down = false;
    await lookUpHours(testDb(), tripId, [item.id], new Date(NOW.getTime() + 29 * 60_000));
    expect(world.asked).toHaveLength(1);
    await lookUpHours(testDb(), tripId, [item.id], new Date(NOW.getTime() + 31 * 60_000));
    expect(await rows()).toHaveLength(1);
    expect(logged.mock.calls.flat().join(" ")).not.toContain("test-key");
    logged.mockRestore();
  });

  it("removes rows that nobody refreshed for 90 days when it writes others", async () => {
    geoapify();
    await testDb()
      .insertInto("place_hours")
      .values({
        fingerprint: "old",
        hours: null,
        osm_url: null,
        country_code: null,
        state: null,
        checked_at: new Date(NOW.getTime() - 91 * DAY_MS),
      })
      .execute();
    await lookUpHours(testDb(), tripId, [(await add()).id], NOW);
    expect((await rows()).map((r) => r.fingerprint)).not.toContain("old");
    expect(await rows()).toHaveLength(1);
  });

  it("without a key asks nothing, keeps nothing and leaves the page as it was", async () => {
    const world = geoapify();
    const item = await add();
    await lookUpHours(testDb(), tripId, [item.id], NOW);
    vi.stubEnv("GEOAPIFY_API_KEY", "");
    expect((await detail()).openingHours).toEqual({});
    await testDb().deleteFrom("place_hours").execute();
    world.asked.length = 0;
    await lookUpHours(testDb(), tripId, [item.id], NOW);
    const queued: unknown[] = [];
    expect(await queueTripLookups(testDb(), owner, tripId, (t) => void queued.push(t), undefined, NOW)).toEqual({
      queued: 0,
    });
    expect([world.asked, await rows(), queued]).toEqual([[], [], []]);
  });

  it("drops a listing at once when the event is renamed or its pin moves", async () => {
    geoapify();
    const item = await add();
    await lookUpHours(testDb(), tripId, [item.id], NOW);
    const renamed = await updateItem(
      testDb(),
      owner,
      tripId,
      item.id,
      { item: { ...itemInputOf(item), location: "Tōfuku-ji" }, expectedVersion: item.version },
      NOW,
    );
    expect((await detail()).openingHours).toEqual({});
    await updateItem(
      testDb(),
      owner,
      tripId,
      item.id,
      {
        item: { ...itemInputOf(renamed), location: NAME, mapUrl: "35.01000, 135.77267" },
        expectedVersion: renamed.version,
      },
      NOW,
    );
    expect((await detail()).openingHours).toEqual({});
  });

  it("runs after a person adds an event, once its pin is there", async () => {
    const world = geoapify();
    const tasks: Array<() => Promise<void>> = [];
    const later: Later = (task) => void tasks.push(task);
    const item = await createItem(testDb(), owner, tripId, visit(), NOW, later);
    for (const task of tasks.splice(0)) await task();
    expect(world.asked).toHaveLength(2);
    expect((await getItem(testDb(), owner, tripId, item.id, NOW)).version).toBe(item.version);
  });

  it("queues, for an editor who opens the trip, only what has no fresh answer", async () => {
    geoapify();
    await add();
    await add({ type: "other" });
    await add({ localDate: "2026-09-01" });
    const tasks: Array<() => Promise<void>> = [];
    const open = () => queueTripLookups(testDb(), owner, tripId, (t) => void tasks.push(t), undefined, NOW);
    expect(await open()).toEqual({ queued: 1 });
    for (const task of tasks.splice(0)) await task();
    expect(await open()).toEqual({ queued: 0 });
  });

  it("migrates down and up again", async () => {
    const db = testDb() as unknown as Kysely<unknown>;
    const exists = async () =>
      (await sql<{ name: string | null }>`select to_regclass('place_hours')::text as name`.execute(db)).rows[0]!.name;
    await m0026.down(db);
    expect(await exists()).toBeNull();
    await m0026.up(db);
    expect(await exists()).toBe("place_hours");
  });
});

describe("CHAT-13: what the planner is told of the hours", () => {
  it("has the hours of the event's day, what disagrees, and that it can be out of date", async () => {
    geoapify();
    const item = await add({ localTime: "07:00" });
    await lookUpHours(testDb(), tripId, [item.id], NOW);
    const { openingHours, items } = await detail();
    const row = await testDb().selectFrom("trips").selectAll().where("id", "=", tripId).executeTakeFirstOrThrow();
    const told = buildTripContext({
      trip: row,
      role: "owner",
      items,
      pendingProposals: [],
      today: "2099-11-01",
      nowMs: NOW.getTime(),
      openingHours,
    });
    expect(told).toContain('"listedHours":"09:00 to 17:00","hoursProblem":"Listed to open at 09:00"');
    expect(told).toContain("can be out of date");
    expect(told).not.toContain("openstreetmap.org");
  });
});
