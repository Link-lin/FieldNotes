import { beforeEach, describe, expect, it } from "vitest";
import type { Actor } from "@/server/auth/actor";
import { HttpError } from "@/server/core/http/errors";
import { createItem, deleteItemByAi, restoreItem, updateItemByAi } from "@/server/modules/items/items.service";
import { createTrip, getTripDetail } from "@/server/modules/trips/trips.service";
import { event, grant, makeActor, makeAiItem, NOW, reset, testDb, tripInput } from "./helpers";

let owner: Actor, editor: Actor, viewer: Actor, stranger: Actor;
let tripId: string;

beforeEach(async () => {
  await reset();
  owner = await makeActor("owner@example.com", "Link");
  editor = await makeActor("editor@example.com", "Ed");
  viewer = await makeActor("viewer@example.com", "Vi");
  stranger = await makeActor("stranger@example.com", "Eve");
  tripId = (await createTrip(testDb(), owner, tripInput, NOW)).id;
  await grant(tripId, editor, "accepted", "editor");
  await grant(tripId, viewer, "accepted", "viewer");
});

const tripVersion = async () => (await getTripDetail(testDb(), owner, tripId, NOW)).trip.version;

describe("AI item mutations (CHAT-5)", () => {
  it("allows owner and editor to update items via AI and bumps trip version", async () => {
    const item = await makeAiItem(tripId, event({ title: "Nijo Castle", localTime: "09:00" }));
    const v0 = await tripVersion();

    const byOwner = await updateItemByAi(testDb(), owner, tripId, item.id, { localTime: "10:30" }, NOW);
    expect(byOwner.item.localTime).toBe("10:30");
    expect(byOwner.item.version).toBe(item.version + 1);
    expect(await tripVersion()).toBe(v0 + 1);

    const byEditor = await updateItemByAi(
      testDb(),
      editor,
      tripId,
      item.id,
      { plannedPrice: { amount: "25", currency: "USD" } },
      NOW,
    );
    expect(byEditor.item.plannedPrice).toEqual({ amount: "25", currency: "USD", label: "estimate", source: "ai" });
    expect(byEditor.item.version).toBe(item.version + 2);
    expect(await tripVersion()).toBe(v0 + 2);
  });

  it("refuses viewer (403) and stranger (404) on updateItemByAi and deleteItemByAi", async () => {
    const item = await makeAiItem(tripId, event({ title: "Gion walk" }));

    await expect(updateItemByAi(testDb(), viewer, tripId, item.id, { notes: "Nope" }, NOW)).rejects.toMatchObject({
      status: 403,
    } satisfies Partial<HttpError>);
    await expect(deleteItemByAi(testDb(), viewer, tripId, item.id)).rejects.toMatchObject({
      status: 403,
    } satisfies Partial<HttpError>);

    await expect(updateItemByAi(testDb(), stranger, tripId, item.id, { notes: "Nope" }, NOW)).rejects.toMatchObject({
      status: 404,
    } satisfies Partial<HttpError>);
    await expect(deleteItemByAi(testDb(), stranger, tripId, item.id)).rejects.toMatchObject({
      status: 404,
    } satisfies Partial<HttpError>);
  });

  it("enforces the Booked guard in the database and leaves stored item unchanged", async () => {
    const booked = await createItem(
      testDb(),
      owner,
      tripId,
      event({ title: "Ryokan check-in", bookingStatus: "booked" }),
      NOW,
    );
    const v0 = await tripVersion();

    await expect(
      updateItemByAi(testDb(), owner, tripId, booked.id, { bookingStatus: "Needs booking" }, NOW),
    ).rejects.toMatchObject({
      status: 422,
      code: "validation_error",
    } satisfies Partial<HttpError>);

    const after = await getTripDetail(testDb(), owner, tripId, NOW);
    expect(after.trip.version).toBe(v0);
    expect(after.items.find((i) => i.id === booked.id)?.bookingStatus).toBe("booked");
  });

  it("clears a saved map pin when AI changes the place name", async () => {
    const pinned = await createItem(
      testDb(),
      owner,
      tripId,
      event({
        title: "Dinner",
        location: "Old Place",
        mapUrl: "https://www.openstreetmap.org/?mlat=35.0116&mlon=135.7681#map=16/35.0116/135.7681",
      }),
      NOW,
    );
    expect(pinned.coordinates).not.toBeNull();

    const updated = await updateItemByAi(testDb(), owner, tripId, pinned.id, { location: "New Place" }, NOW);
    expect(updated.clearedPin).toBe(true);
    expect(updated.item.mapUrl).toBeNull();
    expect(updated.item.coordinates).toBeNull();
  });

  it("soft-deletes via deleteItemByAi, bumps trip version, and stays restorable within 10 minutes", async () => {
    const item = await makeAiItem(tripId, event({ title: "Philosopher's Path" }));
    const v0 = await tripVersion();

    const deleted = await deleteItemByAi(testDb(), editor, tripId, item.id);
    expect(deleted).toEqual({ title: "Philosopher's Path" });
    expect(await tripVersion()).toBe(v0 + 1);

    const mid = await getTripDetail(testDb(), owner, tripId, NOW);
    expect(mid.items.some((i) => i.id === item.id)).toBe(false);

    const restored = await restoreItem(testDb(), owner, tripId, item.id, new Date(NOW.getTime() + 5 * 60_000));
    expect(restored.id).toBe(item.id);
    expect(restored.title).toBe("Philosopher's Path");
    expect(restored.source).toBe("ai");
    expect(await tripVersion()).toBe(v0 + 2);
  });
});
