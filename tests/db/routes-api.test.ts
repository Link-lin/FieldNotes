import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/server/auth/actor";
import { resetRateLimits } from "@/server/core/rate-limit";
import { createItem, updateItemFields } from "@/server/modules/items/items.service";
import { clearRouteCacheForTests } from "@/server/modules/places/routing.service";
import { createTrip, getTripDetail } from "@/server/modules/trips/trips.service";
import { QUEUED_BY } from "@/shared/offline";
import { flight, grant, makeActor, NOW, reset, testDb, tripInput } from "./helpers";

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

const routesLegs = await import("@/app/api/routes/legs/route");
const routesIdeas = await import("@/app/api/trips/[tripId]/ideas/route");

const ORIGIN = "http://localhost:3000";
const postLegs = (body: unknown, origin: string | null = ORIGIN) =>
  new Request(`${ORIGIN}/api/routes/legs`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(origin ? { origin } : {}) },
    body: JSON.stringify(body),
  });

const VALID_BODY = {
  mode: "drive",
  legs: [{ from: [21.2766, -157.8271], to: [21.2619, -157.806] }],
};

let owner: Actor;
let viewer: Actor;

beforeEach(async () => {
  await reset();
  clearRouteCacheForTests();
  resetRateLimits();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  owner = await makeActor("owner@example.com", "Link");
  viewer = await makeActor("viewer@example.com", "Sam");
  session.actor = null;
});

afterEach(() => {
  clearRouteCacheForTests();
  resetRateLimits();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("POST /api/routes/legs", () => {
  it("enforces authentication (401) and Origin checks (403) with private, no-store", async () => {
    const unauth = await routesLegs.POST(postLegs(VALID_BODY));
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("cache-control")).toBe("private, no-store");

    session.actor = owner;
    const badOrigin = await routesLegs.POST(postLegs(VALID_BODY, "https://evil.example"));
    expect(badOrigin.status).toBe(403);
    expect(badOrigin.headers.get("cache-control")).toBe("private, no-store");

    const noOrigin = await routesLegs.POST(postLegs(VALID_BODY, null));
    expect(noOrigin.status).toBe(403);
  });

  it("validates coordinate bounds and leg count with 422", async () => {
    session.actor = owner;
    const badLat = await routesLegs.POST(postLegs({ mode: "drive", legs: [{ from: [95, 0], to: [21, -157] }] }));
    expect(badLat.status).toBe(422);

    const badLon = await routesLegs.POST(postLegs({ mode: "drive", legs: [{ from: [21, -181], to: [21, -157] }] }));
    expect(badLon.status).toBe(422);

    const empty = await routesLegs.POST(postLegs({ mode: "drive", legs: [] }));
    expect(empty.status).toBe(422);
  });

  it("allows authenticated owners and viewers to resolve legs with private, no-store and per-user rate limit", async () => {
    vi.stubEnv("GEOAPIFY_API_KEY", "");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              code: "Ok",
              routes: [
                {
                  distance: 3100,
                  duration: 480,
                  geometry: {
                    type: "LineString",
                    coordinates: [
                      [-157.8271, 21.2766],
                      [-157.806, 21.2619],
                    ],
                  },
                },
              ],
            }),
            { status: 200 },
          ),
        ),
      ),
    );

    session.actor = viewer;
    const res = await routesLegs.POST(postLegs(VALID_BODY));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const json = (await res.json()) as { mode: string; legs: Array<{ routed: boolean; durationMinutes: number }> };
    expect(json.mode).toBe("drive");
    expect(json.legs).toHaveLength(1);
    expect(json.legs[0]!.routed).toBe(true);
    expect(json.legs[0]!.durationMinutes).toBe(8);

    // Exhaust remaining 59 requests in the 60/min window for viewer; 61st returns 429.
    for (let i = 0; i < 59; i++) {
      const ok = await routesLegs.POST(postLegs(VALID_BODY));
      expect(ok.status).toBe(200);
    }
    const limited = await routesLegs.POST(postLegs(VALID_BODY));
    expect(limited.status).toBe(429);
    expect(limited.headers.get("cache-control")).toBe("private, no-store");
  });
});

describe("a waiting change that names its author (TRIP-13)", () => {
  it("is only saved while that person is the one signed in", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    await grant(trip.id, viewer, "accepted", "editor");
    const send = () =>
      routesIdeas.POST(
        new Request(`${ORIGIN}/api/trips/${trip.id}/ideas`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: ORIGIN, [QUEUED_BY]: owner.userId },
          body: JSON.stringify({ type: "meal", title: "Shave ice", links: [] }),
        }),
        { params: Promise.resolve({ tripId: trip.id }) },
      );
    const ideas = () => testDb().selectFrom("trip_ideas").select("title").execute();

    session.actor = viewer;
    expect((await send()).status).toBe(401);
    expect(await ideas()).toEqual([]);

    session.actor = owner;
    expect((await send()).status).toBe(201);
    expect(await ideas()).toEqual([{ title: "Shave ice" }]);
  });
});

describe("FlightEndpointDTO.coordinates in items.mapper", () => {
  it("populates bundled airport coordinates for both departure and arrival endpoints without external calls", async () => {
    const t = await createTrip(testDb(), owner, tripInput, NOW);
    await grant(t.id, viewer, "accepted", "viewer");

    const created = await createItem(
      testDb(),
      owner,
      t.id,
      flight({
        title: "SFO to HNL",
        bookingStatus: "booked",
        departure: {
          airportCode: "SFO",
          localDateTime: "2026-11-15T09:00",
          timeZone: "America/Los_Angeles",
          timeDisambiguation: null,
        },
        arrival: {
          airportCode: "HNL",
          localDateTime: "2026-11-15T12:30",
          timeZone: "Pacific/Honolulu",
          timeDisambiguation: null,
        },
      }),
      NOW,
    );

    expect(created.flightDetails?.departure.coordinates).toEqual({
      latitude: 37.61981,
      longitude: -122.37482,
    });
    expect(created.flightDetails?.arrival.coordinates).toEqual({
      latitude: 21.31839,
      longitude: -157.92567,
    });

    const detail = await getTripDetail(testDb(), viewer, t.id, NOW);
    const mapped = detail.items.find((i) => i.id === created.id)!;
    expect(mapped.flightDetails?.departure.coordinates).toEqual({
      latitude: 37.61981,
      longitude: -122.37482,
    });
    expect(mapped.flightDetails?.arrival.coordinates).toEqual({
      latitude: 21.31839,
      longitude: -157.92567,
    });

    // Regression check: field-level saves on a mapped flight DTO still pass strict schema validation.
    const patched = await updateItemFields(
      testDb(),
      owner,
      t.id,
      created.id,
      {
        changes: { title: "UA 300 SFO → HNL" },
        base: { title: "SFO to HNL" },
      },
      NOW,
    );
    expect(patched.title).toBe("UA 300 SFO → HNL");
    expect(patched.flightDetails?.departure.coordinates).not.toBeNull();
  });

  it("returns null endpoint coordinates when airport code is absent or unknown", async () => {
    const t = await createTrip(testDb(), owner, tripInput, NOW);
    const created = await createItem(
      testDb(),
      owner,
      t.id,
      flight({
        title: "Placeholder Flight",
        plannedDepartureDate: "2026-11-16",
        departure: { airportCode: "ZZZZ", localDateTime: null, timeZone: null, timeDisambiguation: null },
        arrival: { airportCode: null, localDateTime: null, timeZone: null, timeDisambiguation: null },
      }),
      NOW,
    );

    expect(created.flightDetails?.departure.coordinates).toBeNull();
    expect(created.flightDetails?.arrival.coordinates).toBeNull();
  });
});
