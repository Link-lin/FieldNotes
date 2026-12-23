import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/server/auth/actor";
import type { Later } from "@/server/core/later";
import { resetRateLimits } from "@/server/core/rate-limit";
import { createItem, getItem, updateItem } from "@/server/modules/items/items.service";
import { itemInputOf } from "@/server/modules/items/items.ai";
import { clearAutoPinAttemptedForTests } from "@/server/modules/places/auto-pin.service";
import { queueTripLookups } from "@/server/modules/places/lookups.service";
import { createTrip, getTripDetail } from "@/server/modules/trips/trips.service";
import { event, flight, grant, makeActor, NOW, reset, testDb, tripInput } from "./helpers";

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

const lookupsRoute = await import("@/app/api/trips/[tripId]/place-lookups/route");

const ORIGIN = "http://localhost:3000";
const postLookups = (tripId: string, origin: string | null = ORIGIN) =>
  new Request(`${ORIGIN}/api/trips/${tripId}/place-lookups`, {
    method: "POST",
    headers: { ...(origin ? { origin } : {}) },
  });

function collector() {
  const tasks: Array<() => Promise<void>> = [];
  const later: Later = (task) => void tasks.push(task);
  return {
    later,
    tasks,
    run: async () => {
      for (const t of tasks.splice(0)) await t();
    },
  };
}

let owner: Actor;
let editor: Actor;
let viewer: Actor;
let stranger: Actor;
let tripId: string;

beforeEach(async () => {
  await reset();
  clearAutoPinAttemptedForTests();
  resetRateLimits();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.stubEnv("GEOAPIFY_API_KEY", "test-key");
  owner = await makeActor("owner@example.com", "Link");
  editor = await makeActor("editor@example.com", "Alex");
  viewer = await makeActor("viewer@example.com", "Sam");
  stranger = await makeActor("stranger@example.com", "Pat");
  tripId = (await createTrip(testDb(), owner, { ...tripInput, destination: "Maui and Hawaiʻi Island, Hawaii" }, NOW))
    .id;
  await grant(tripId, editor, "accepted", "editor");
  await grant(tripId, viewer, "accepted", "viewer");
  session.actor = null;
});

afterEach(() => {
  clearAutoPinAttemptedForTests();
  resetRateLimits();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("POST /api/trips/[tripId]/place-lookups", () => {
  it("enforces authentication (401), Origin check (403), viewer denial (403), and non-member denial (404)", async () => {
    const unauth = await lookupsRoute.POST(postLookups(tripId), { params: Promise.resolve({ tripId }) });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("cache-control")).toBe("private, no-store");

    session.actor = owner;
    const noOrigin = await lookupsRoute.POST(postLookups(tripId, null), { params: Promise.resolve({ tripId }) });
    expect(noOrigin.status).toBe(403);

    const badOrigin = await lookupsRoute.POST(postLookups(tripId, "https://evil.example"), {
      params: Promise.resolve({ tripId }),
    });
    expect(badOrigin.status).toBe(403);

    session.actor = viewer;
    const viewerRes = await lookupsRoute.POST(postLookups(tripId), { params: Promise.resolve({ tripId }) });
    expect(viewerRes.status).toBe(403);

    session.actor = stranger;
    const strangerRes = await lookupsRoute.POST(postLookups(tripId), { params: Promise.resolve({ tripId }) });
    expect(strangerRes.status).toBe(404);
  });

  it("pins unpinned items in the background, bumps trip version, and avoids re-fetching attempted items", async () => {
    const greenwell = await createItem(
      testDb(),
      owner,
      tripId,
      event({ title: "Coffee farm", location: "Greenwell Farms, Kealakekua, Big Island, HI" }),
      NOW,
    );
    const ambig = await createItem(
      testDb(),
      owner,
      tripId,
      event({ title: "Mystery spot", location: "Mystery Place, Big Island, Hawaii" }),
      NOW,
    );
    const plane = await createItem(testDb(), owner, tripId, flight(), NOW);

    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const text = new URL(String(input)).searchParams.get("text") ?? "";
      if (text.includes("Greenwell Farms")) {
        return Response.json({
          results: [
            {
              name: "Greenwell Farms",
              address_line1: "Greenwell Farms",
              formatted: "Greenwell Farms, Kealakekua, HI, United States",
              lat: 19.5008,
              lon: -155.9182,
              city: "Kealakekua",
              county: "Hawaii County",
              state: "Hawaii",
              country: "United States",
              country_code: "us",
              result_type: "amenity",
              rank: { confidence: 0.95 },
            },
          ],
        });
      }
      return Response.json({ results: [] });
    });
    vi.stubGlobal("fetch", fetcher);

    const beforeVersion = (await getTripDetail(testDb(), owner, tripId, NOW)).trip.version;

    session.actor = editor;
    const res = await lookupsRoute.POST(postLookups(tripId), { params: Promise.resolve({ tripId }) });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.json()).toEqual({ queued: 2 });

    await vi.waitFor(async () => {
      const updated = await getItem(testDb(), owner, tripId, greenwell.id, NOW);
      expect(updated.coordinates).toMatchObject({
        latitude: 19.5008,
        longitude: -155.9182,
        source: "lookup",
      });
    });

    const afterVersion = (await getTripDetail(testDb(), owner, tripId, NOW)).trip.version;
    expect(afterVersion).toBe(beforeVersion + 1);
    expect((await getItem(testDb(), owner, tripId, ambig.id, NOW)).coordinates).toBeNull();
    expect((await getItem(testDb(), owner, tripId, plane.id, NOW)).coordinates).toBeNull();

    // Repeat call skips both the newly pinned item and the previously attempted unresolved item.
    const callsAfterFirst = fetcher.mock.calls.length;
    const repeat = await lookupsRoute.POST(postLookups(tripId), { params: Promise.resolve({ tripId }) });
    expect(repeat.status).toBe(200);
    expect(await repeat.json()).toEqual({ queued: 0 });
    expect(fetcher.mock.calls.length).toBe(callsAfterFirst);
  });

  it("re-queues an unpinned item when its location changes and enforces 15/min per-user rate limit", async () => {
    const item = await createItem(
      testDb(),
      owner,
      tripId,
      event({ title: "Stop", location: "Unknown Spot, Big Island, Hawaii" }),
      NOW,
    );
    const c = collector();
    const find = vi.fn(async () => ({ candidates: [], suggestedIndex: null }));

    expect(await queueTripLookups(testDb(), owner, tripId, c.later, find)).toEqual({ queued: 1 });
    await c.run();
    expect(find).toHaveBeenCalledTimes(1);

    // Same location stays deduplicated.
    expect(await queueTripLookups(testDb(), owner, tripId, c.later, find)).toEqual({ queued: 0 });

    // Changing location yields a new key and queues again.
    await updateItem(
      testDb(),
      owner,
      tripId,
      item.id,
      {
        item: { ...itemInputOf(item), location: "Akaka Falls State Park, Big Island, Hawaii" },
        expectedVersion: item.version,
      },
      NOW,
    );
    expect(await queueTripLookups(testDb(), owner, tripId, c.later, find)).toEqual({ queued: 1 });

    // Exhaust 15 requests/min for owner on the route handler; 16th returns 429.
    session.actor = owner;
    for (let i = 0; i < 15; i++) {
      const ok = await lookupsRoute.POST(postLookups(tripId), { params: Promise.resolve({ tripId }) });
      expect(ok.status).toBe(200);
    }
    const limited = await lookupsRoute.POST(postLookups(tripId), { params: Promise.resolve({ tripId }) });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("cache-control")).toBe("private, no-store");
  });
});
