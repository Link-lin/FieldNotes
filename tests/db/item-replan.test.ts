import { beforeEach, describe, expect, it, vi } from "vitest";
import { event, flight, grant, makeActor, NOW, reset, testDb, tripInput } from "./helpers";
import type { Actor } from "@/server/auth/actor";
import { createItem, replanItems, updateItem } from "@/server/modules/items/items.service";
import { itemInputOf } from "@/server/modules/items/items.ai";
import { createTrip, getTripDetail } from "@/server/modules/trips/trips.service";
import { undoChanges, type ReplanChange } from "@/shared/live-day";
import { replanSchema } from "@/shared/schemas";
import type { PlanItemDTO } from "@/shared/dto";

// The route runs end to end with only the session lookup replaced.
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
const replanRoute = await import("@/app/api/trips/[tripId]/items/replan/route");

const ORIGIN = "http://localhost:3000";
const post = (body: unknown) =>
  new Request(`${ORIGIN}/api/x`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify(body),
  });
const ctx = (tripId: string) => ({ params: Promise.resolve({ tripId }) });

let owner: Actor, viewer: Actor;
let tripId: string;
let beach: PlanItemDTO, dinner: PlanItemDTO, hop: PlanItemDTO;
beforeEach(async () => {
  await reset();
  owner = await makeActor("owner@example.com", "Link");
  viewer = await makeActor("viewer@example.com", "Vi");
  tripId = (await createTrip(testDb(), owner, tripInput, NOW)).id;
  await grant(tripId, viewer);
  session.actor = null;
  const add = (input: Parameters<typeof createItem>[3]) => createItem(testDb(), owner, tripId, input, NOW);
  beach = await add(event({ title: "Beach", localTime: "10:00" }));
  dinner = await add(event({ title: "Dinner", localTime: "18:00" }));
  hop = await add(flight({ plannedDepartureDate: "2026-11-18" }));
});

const detail = () => getTripDetail(testDb(), owner, tripId, NOW);
const tripVersion = async () => (await detail()).trip.version;
const stored = async (id: string) => (await detail()).items.find((i) => i.id === id)!;
const seen = ({ localDate, localTime, outcome }: PlanItemDTO) => ({ localDate, localTime, outcome });
const toTime = (item: PlanItemDTO, localTime: string): ReplanChange => ({
  id: item.id,
  expected: seen(item),
  localTime,
});
const mark = (item: PlanItemDTO, outcome: "done" | "skipped"): ReplanChange => ({
  id: item.id,
  expected: seen(item),
  outcome,
});
const replan = (...changes: ReplanChange[]) =>
  replanItems(testDb(), owner, tripId, replanSchema.parse({ changes }), NOW);
const edit = (item: PlanItemDTO, patch: Partial<Record<string, unknown>>) =>
  updateItem(
    testDb(),
    owner,
    tripId,
    item.id,
    { item: { ...itemInputOf(item), ...patch } as ReturnType<typeof itemInputOf>, expectedVersion: item.version },
    NOW,
  );

describe("replanning a day (PLAN-11)", () => {
  it("moves and marks several events in one step and bumps the trip once", async () => {
    const before = await tripVersion();
    const saved = await replan(toTime(beach, "11:00"), mark(dinner, "skipped"));
    expect(saved.map((i) => [i.id, i.localTime, i.outcome, i.version])).toEqual([
      [beach.id, "11:00", null, beach.version + 1],
      [dinner.id, "18:00", "skipped", dinner.version + 1],
    ]);
    expect(await tripVersion()).toBe(before + 1);
  });

  it("changes nothing the second time the same request arrives", async () => {
    const changes = [toTime(beach, "11:00"), mark(dinner, "done")];
    const first = await replan(...changes);
    const version = await tripVersion();
    expect(await replan(...changes)).toEqual(first);
    expect(await tripVersion()).toBe(version);
  });

  it("applies over an unrelated edit of the same event", async () => {
    await edit(beach, { title: "Hāʻena Beach" });
    const [saved] = await replan(toTime(beach, "11:00"));
    expect(saved).toMatchObject({ title: "Hāʻena Beach", localTime: "11:00" });
  });

  it("writes nothing when someone else changed the same time, and names the events", async () => {
    await edit(beach, { localTime: "12:00" });
    const version = await tripVersion();
    session.actor = owner;
    const res = await replanRoute.POST(post({ changes: [mark(dinner, "done"), toTime(beach, "11:00")] }), ctx(tripId));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: "field_conflict", fields: [{ path: beach.id }] } });
    expect((await stored(beach.id)).localTime).toBe("12:00");
    expect((await stored(dinner.id)).outcome).toBeNull();
    expect(await tripVersion()).toBe(version);
  });

  it("is a conflict to mark an event someone else marked differently", async () => {
    await replan(mark(dinner, "done"));
    await expect(replan(mark(dinner, "skipped"))).rejects.toMatchObject({ status: 409, code: "field_conflict" });
    expect((await stored(dinner.id)).outcome).toBe("done");
  });

  it("refuses a viewer", async () => {
    session.actor = viewer;
    const res = await replanRoute.POST(post({ changes: [toTime(beach, "11:00")] }), ctx(tripId));
    expect(res.status).toBe(403);
    expect((await stored(beach.id)).localTime).toBe("10:00");
  });

  it("refuses to move a flight but lets it be marked", async () => {
    await expect(
      replan(toTime(beach, "11:00"), { id: hop.id, expected: seen(hop), localDate: "2026-11-19" }),
    ).rejects.toMatchObject({ status: 422, fields: [{ path: "changes[1].id", code: "flight_fixed" }] });
    expect((await stored(beach.id)).localTime).toBe("10:00");
    const [saved] = await replan({ id: hop.id, expected: { outcome: null }, outcome: "done" });
    expect(saved!.outcome).toBe("done");
  });

  it("puts everything back exactly when a skip and a move are undone", async () => {
    const before = [await stored(beach.id), await stored(dinner.id)];
    const saved = await replan(toTime(beach, "11:00"), mark(dinner, "skipped"));
    const restored = await replan(...undoChanges(before, saved));
    expect(restored).toEqual(
      before.map((item, i) => ({ ...item, version: restored[i]!.version, updatedAt: restored[i]!.updatedAt })),
    );
  });

  it("opens an event again when it gets a new time, here or in the editor", async () => {
    const [done] = await replan(mark(beach, "done"));
    const [moved] = await replan(toTime(done!, "15:00"));
    expect(moved!.outcome).toBeNull();
    const [skipped] = await replan(mark(moved!, "skipped"));
    expect((await edit(skipped!, { title: "Renamed" })).outcome).toBe("skipped");
    expect((await edit(await stored(beach.id), { localTime: "16:00" })).outcome).toBeNull();
  });
});
