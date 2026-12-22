import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { event, makeActor, NOW, reset, testDb, tripInput } from "./helpers";
import type { Actor } from "@/server/auth/actor";
import { createIdea, deleteIdea, promoteIdea } from "@/server/modules/ideas/ideas.service";
import { createItem, deleteItem, ITEM_CAP, replanItems, updateItem } from "@/server/modules/items/items.service";
import { itemInputOf } from "@/server/modules/items/items.ai";
import { createTripExpense, deleteTripExpense } from "@/server/modules/trips/expenses.service";
import { createTrip, getTripDetail } from "@/server/modules/trips/trips.service";
import { getOfflineManifest } from "@/server/modules/offline/offline.service";
import { itemInputSchema, replanSchema, withDeviceId } from "@/shared/schemas";

let owner: Actor, stranger: Actor;
let tripId: string, otherTrip: string;
beforeEach(async () => {
  await reset();
  owner = await makeActor("owner@example.com", "Link");
  stranger = await makeActor("stranger@example.com", "Sam");
  tripId = (await createTrip(testDb(), owner, tripInput, NOW)).id;
  otherTrip = (await createTrip(testDb(), owner, { ...tripInput, title: "Other" }, NOW)).id;
});

const detail = (id = tripId) => getTripDetail(testDb(), owner, id, NOW);
const add = (id: string, title = "Poke", trip = tripId) =>
  createItem(testDb(), owner, trip, { ...event({ title }), id }, NOW);
const idea = {
  type: "meal" as const,
  title: "Shave ice",
  location: null,
  notes: null,
  links: [],
  estimatedPrice: null,
};
const expense = {
  title: "Fuel",
  category: "other" as const,
  amount: "40",
  currency: "USD",
  expenseDate: "2026-11-15",
  notes: null,
};

describe("creates that name themselves (TRIP-13)", () => {
  it("takes a UUID with a create and checks the rest as before", () => {
    const schema = withDeviceId(itemInputSchema);
    const id = randomUUID();
    expect(schema.parse({ ...event(), id: id.toUpperCase() }).id).toBe(id);
    expect(schema.parse(event()).id).toBeUndefined();
    expect(schema.safeParse({ ...event(), id: "mine" }).error!.issues[0]!.path).toEqual(["id"]);
    expect(schema.safeParse({ ...event(), id, extra: 1 }).success).toBe(false);
  });

  it("makes one event however often it is sent, and returns it as it is now", async () => {
    const id = randomUUID();
    const first = await add(id);
    await updateItem(
      testDb(),
      owner,
      tripId,
      id,
      { item: { ...itemInputOf(first), title: "Poke bowls" }, expectedVersion: 1 },
      NOW,
    );
    expect(await add(id)).toMatchObject({ id, title: "Poke bowls", version: 2 });
    expect((await detail()).items).toHaveLength(1);
  });

  it("answers a repeat of a deleted event with the event, then with 'already saved'", async () => {
    const id = randomUUID();
    await add(id);
    await deleteItem(testDb(), owner, tripId, id, 1);
    expect(await add(id)).toMatchObject({ id });
    await testDb().deleteFrom("plan_items").where("id", "=", id).execute();
    await expect(add(id)).rejects.toMatchObject({ status: 410, code: "already_saved" });
    expect((await detail()).items).toHaveLength(0);
  });

  it("refuses an id of another trip or another kind, saying nothing about it", async () => {
    const [id, ideaId] = [randomUUID(), randomUUID()];
    await add(id, "Secret plan");
    await createIdea(testDb(), owner, tripId, { ...idea, id: ideaId });
    const serverMade = await createItem(testDb(), owner, tripId, event(), NOW);
    const refused = [
      () => add(id, "x", otherTrip),
      () => createIdea(testDb(), owner, tripId, { ...idea, id }),
      () => createTripExpense(testDb(), owner, tripId, { ...expense, id: ideaId }),
      () => add(serverMade.id),
    ];
    for (const attempt of refused) {
      const error = await attempt().catch((e: unknown) => e);
      expect(error).toMatchObject({ status: 409, code: "id_taken" });
      expect((error as Error).message).not.toContain("Secret");
    }
    expect((await detail(otherTrip)).items).toHaveLength(0);
  });

  it("gives nothing to someone without access", async () => {
    const id = randomUUID();
    await add(id);
    await expect(createItem(testDb(), stranger, tripId, { ...event(), id }, NOW)).rejects.toMatchObject({
      status: 404,
    });
  });

  it("makes one of two requests sent at the same time, for each kind", async () => {
    const [eventId, ideaId, expenseId] = [randomUUID(), randomUUID(), randomUUID()];
    const [a, b] = await Promise.all([add(eventId), add(eventId)]);
    expect(a.id).toBe(b.id);
    await Promise.all([1, 2].map(() => createIdea(testDb(), owner, tripId, { ...idea, id: ideaId })));
    await Promise.all([1, 2].map(() => createTripExpense(testDb(), owner, tripId, { ...expense, id: expenseId })));
    const all = await detail();
    expect([all.items.length, all.ideas.length, all.expenses.length]).toEqual([1, 1, 1]);
  });

  it("does not bring back a deleted idea or expense", async () => {
    const [ideaId, expenseId] = [randomUUID(), randomUUID()];
    await createIdea(testDb(), owner, tripId, { ...idea, id: ideaId });
    await deleteIdea(testDb(), owner, tripId, ideaId);
    await expect(createIdea(testDb(), owner, tripId, { ...idea, id: ideaId })).rejects.toMatchObject({ status: 410 });
    await createTripExpense(testDb(), owner, tripId, { ...expense, id: expenseId });
    await deleteTripExpense(testDb(), owner, tripId, expenseId);
    await createTripExpense(testDb(), owner, tripId, { ...expense, id: expenseId }).catch(() => {});
    const all = await detail();
    expect([all.ideas.length, all.expenses.length]).toEqual([0, 0]);
  });

  it("counts 'do this now' as saved when sent again, also at the same time", async () => {
    const ideaId = (await createIdea(testDb(), owner, tripId, idea)).id;
    const id = randomUUID();
    const promote = () => promoteIdea(testDb(), owner, tripId, ideaId, { id, localDate: "2026-11-15" }, NOW);
    const [a, b] = await Promise.all([promote(), promote()]);
    expect([a.item.id, b.item.id]).toEqual([id, id]);
    expect((await promote()).item.id).toBe(id);
    const all = await detail();
    expect([all.items.length, all.ideas.length]).toEqual([1, 0]);
    await expect(
      promoteIdea(testDb(), owner, tripId, ideaId, { id: randomUUID(), localDate: "2026-11-15" }, NOW),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("keeps the item cap, and still answers a repeat of one that got in", async () => {
    const id = randomUUID();
    await add(id);
    const row = await testDb().selectFrom("plan_items").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
    const copies = Array.from({ length: ITEM_CAP - 1 }, () => ({
      ...row,
      id: randomUUID(),
      links: JSON.stringify(row.links),
    }));
    await testDb().insertInto("plan_items").values(copies).execute();
    await expect(add(randomUUID())).rejects.toMatchObject({ code: "item_cap" });
    expect(await add(id)).toMatchObject({ id });
  });

  it("names a deleted event in a replan's conflict and changes nothing", async () => {
    const [kept, gone] = [await add(randomUUID(), "Beach"), await add(randomUUID(), "Dinner")];
    await deleteItem(testDb(), owner, tripId, gone.id, 1);
    const changes = [kept, gone].map((i) => ({
      id: i.id,
      expected: { localDate: i.localDate, localTime: i.localTime, outcome: null },
      outcome: "skipped" as const,
    }));
    await expect(replanItems(testDb(), owner, tripId, replanSchema.parse({ changes }), NOW)).rejects.toMatchObject({
      status: 409,
      code: "field_conflict",
      fields: [{ path: gone.id, code: "deleted" }],
    });
    expect((await detail()).items[0]!.outcome).toBeNull();
  });

  it("says when the trip was read, and lists what to save only to those who can read it", async () => {
    const before = Date.now();
    expect((await detail()).readAt).toBeGreaterThanOrEqual(before);
    expect((await getOfflineManifest(testDb(), owner, [tripId])).trips.map((t) => t.id)).toContain(tripId);
    expect((await getOfflineManifest(testDb(), stranger, [tripId])).trips).toEqual([]);
  });
});
