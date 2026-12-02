import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/server/auth/actor";
import {
  createItem,
  deleteItem,
  duplicateItem,
  updateItem,
  updateItemFields,
  updateItemNotes,
} from "@/server/modules/items/items.service";
import { createTrip } from "@/server/modules/trips/trips.service";
import { countUsage } from "@/server/modules/usage/usage.service";
import { event, makeActor, makeAiItem, NOW, reset, testDb, tripInput } from "./helpers";

async function counts(): Promise<Record<string, number>> {
  const rows = await testDb().selectFrom("usage_counts").select(["name", "count"]).execute();
  return Object.fromEntries(rows.map((r) => [r.name, Number(r.count)]));
}

let owner: Actor;
beforeEach(async () => {
  await reset();
  owner = await makeActor("owner@example.com", "Link");
});

describe("pilot counts (PRD: Validation and MVP acceptance)", () => {
  it("counts edits and deletions of AI items, due dates, bookings and manual work", async () => {
    const trip = await createTrip(testDb(), owner, { ...tripInput, title: "Kyoto" }, NOW);
    const one = await makeAiItem(trip.id, event({ title: "AI one", localTime: null, location: null }));
    const two = await makeAiItem(trip.id, event({ title: "AI two", localTime: null, location: null }));

    await updateItem(testDb(), owner, trip.id, one.id, {
      item: event({
        title: "AI one, edited",
        localDate: "2026-11-17",
        localTime: null,
        bookingStatus: "needs_booking",
        bookingDueDate: "2026-10-01",
      }),
      expectedVersion: one.version,
    });
    await updateItemNotes(testDb(), owner, trip.id, two.id, { notes: "Bring cash", expectedVersion: two.version });
    await updateItemNotes(testDb(), owner, trip.id, two.id, {
      notes: "Bring cash and a hat",
      expectedVersion: two.version + 1,
    });
    await deleteItem(testDb(), owner, trip.id, two.id, two.version + 2);

    const manual = await createItem(
      testDb(),
      owner,
      trip.id,
      event({ bookingStatus: "needs_booking", bookingDueDate: "2026-11-01" }),
    );
    await updateItem(testDb(), owner, trip.id, manual.id, {
      item: event({ bookingStatus: "booked" }),
      expectedVersion: manual.version,
    });

    expect(await counts()).toMatchObject({
      ai_item_edited: 3,
      ai_item_first_edited: 2,
      ai_item_deleted: 1,
      due_date_set: 2,
      manual_trip_created: 1,
      manual_item_created: 1,
      item_booked: 1,
    });
    const columns = await testDb().selectFrom("usage_counts").selectAll().executeTakeFirstOrThrow();
    expect(Object.keys(columns).sort()).toEqual(["count", "day", "name"]);
  });

  it("counts no AI item edit for a save that changes nothing, or for a person's copy of an AI item", async () => {
    const trip = await createTrip(testDb(), owner, { ...tripInput, title: "Kyoto" }, NOW);
    const row = await makeAiItem(
      trip.id,
      event({ title: "AI one", notes: "Bring cash", localTime: null, location: null }),
    );
    const ai = ["ai_item_edited", "ai_item_first_edited", "ai_item_deleted"];
    const firstEdited = async (id: string) =>
      (
        await testDb()
          .selectFrom("plan_items")
          .select("person_edited_at")
          .where("id", "=", id)
          .executeTakeFirstOrThrow()
      ).person_edited_at;

    // The title and the notes saved again with a trailing space are trimmed back to what was there.
    const same = await updateItemFields(testDb(), owner, trip.id, row.id, {
      changes: { title: "AI one " },
      base: { title: "AI one" },
    });
    const again = await updateItemNotes(testDb(), owner, trip.id, row.id, {
      notes: "Bring cash ",
      expectedVersion: same.version,
    });
    expect(again).toMatchObject({ title: "AI one", notes: "Bring cash", version: row.version + 2 });
    for (const name of ai) expect(await counts()).not.toHaveProperty(name);
    expect(await firstEdited(row.id)).toBeNull();

    // Changing and deleting a copy isn't correcting AI output.
    const copy = await duplicateItem(testDb(), owner, trip.id, row.id, again.version);
    const mine = await updateItemNotes(testDb(), owner, trip.id, copy.id, {
      notes: "Mine now",
      expectedVersion: copy.version,
    });
    await deleteItem(testDb(), owner, trip.id, copy.id, mine.version);
    for (const name of ai) expect(await counts()).not.toHaveProperty(name);
    expect(await firstEdited(copy.id)).toBeNull();

    // The original's first real change counts once, and the next one only as a save.
    const changed = await updateItemNotes(testDb(), owner, trip.id, row.id, {
      notes: "Bring yen",
      expectedVersion: again.version,
    });
    await updateItemFields(testDb(), owner, trip.id, row.id, {
      changes: { title: "AI one, at dawn" },
      base: { title: "AI one" },
    });
    expect(await counts()).toMatchObject({ ai_item_edited: 2, ai_item_first_edited: 1 });
    expect(await firstEdited(row.id)).toEqual(expect.any(Date));
    expect(changed.version).toBe(again.version + 1);
  });

  it("never fails the owner's action when counting fails", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await countUsage(
      {
        insertInto: () => {
          throw new Error("boom");
        },
      } as never,
      [{ name: "manual_item_created" }],
    );
    expect(spy).toHaveBeenCalledWith("[usage] Error");
    spy.mockRestore();
  });
});
