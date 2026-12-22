import { describe, expect, it } from "vitest";
import type { Change, Entry } from "@/lib/outbox";
import { applyOutbox, conflictNotice, conflictText } from "@/lib/outbox-view";
import type { PlanItemDTO, TripDetailDTO, TripIdeaDTO } from "@/shared/dto";

const data = { readAt: 500, trip: { id: "t1", timeZone: "Pacific/Honolulu" } } as TripDetailDTO;
const event = {
  id: "a",
  title: "Dolphins",
  type: "activity",
  localDate: "2026-12-22",
  localTime: "10:00",
  timeZone: null,
  timeDisambiguation: null,
  outcome: null,
  timelineDate: "2026-12-22",
  sortInstant: "2026-12-22T20:00:00.000Z",
  flightDetails: null,
  createdAt: "2026-12-01T00:00:00.000Z",
} as PlanItemDTO;
const lists = { items: [event], ideas: [], checklist: [{ id: "c", packed: false } as never], expenses: [] };
let order = 0;
const entry = (change: Change, more: Partial<Entry> = {}): Entry => ({
  id: String(++order),
  userId: "me",
  tripId: "t1",
  tripTitle: "Trip",
  label: "",
  order,
  attempts: 0,
  change,
  ...more,
});
const was = { localDate: "2026-12-22", localTime: "10:00", outcome: null };
const replan = (to: object, expected: object = was): Change => ({
  kind: "replan",
  changes: [{ id: "a", expected: expected as never, ...to }],
  before: [event],
  after: [event],
});

describe("what a page shows with changes waiting (TRIP-13)", () => {
  it("applies later changes on top of earlier ones: skip, undo, move", () => {
    const view = applyOutbox(data, lists, [
      entry(replan({ outcome: "skipped" })),
      entry(replan({ outcome: null }, { ...was, outcome: "skipped" })),
      entry(replan({ localTime: "14:00" })),
    ]);
    expect(view.items[0]).toMatchObject({ outcome: null, localTime: "14:00" });
    expect(view.items[0]!.sortInstant).toBe("2026-12-23T00:00:00.000Z");
    expect([...view.unsent]).toEqual(["a"]);
    expect(view.held.size).toBe(0);
  });

  it("changes an event that was itself made without a connection", () => {
    const view = applyOutbox(data, lists, [
      entry(
        {
          kind: "addEvent",
          item: {
            id: "n",
            type: "meal",
            title: "Poke",
            location: null,
            notes: null,
            links: [],
            mapUrl: null,
            bookingStatus: "not_required",
            bookingDueDate: null,
            plannedPrice: null,
            paidPrice: null,
            confirmationRef: null,
            localDate: "2026-12-22",
            localTime: "12:00",
            timeZone: null,
            timeDisambiguation: null,
            durationMinutes: null,
          },
        },
        { held: true },
      ),
      entry({
        kind: "replan",
        changes: [{ id: "n", expected: { ...was, localTime: "12:00" }, outcome: "done" }],
        before: [],
        after: [],
      }),
    ]);
    expect(view.items.map((i) => [i.id, i.outcome])).toEqual([
      ["a", null],
      ["n", "done"],
    ]);
    expect(view.held.has("n")).toBe(true);
  });

  it("keeps showing a saved change until the data is newer than the save, so nothing flickers back", () => {
    const skipped = entry(replan({ outcome: "skipped" }), { savedAt: 600 });
    expect(applyOutbox(data, lists, [skipped]).items[0]!.outcome).toBe("skipped");
    expect(applyOutbox(data, lists, [skipped]).unsent.size).toBe(0);
    expect(applyOutbox({ ...data, readAt: 601 }, lists, [skipped]).items[0]!.outcome).toBeNull();
  });

  it("leaves out changes waiting for the person and other trips'", () => {
    const view = applyOutbox(data, lists, [
      entry(replan({ outcome: "skipped" }), { problem: { kind: "rejected", reason: "no" } }),
      entry(replan({ outcome: "done" }), { tripId: "t2" }),
    ]);
    expect(view.items).toBe(lists.items);
  });

  it("shows ticks, ideas moved into the plan and new expenses", () => {
    const idea = { id: "i", type: "meal", title: "Shave ice", links: [], source: "ai" } as unknown as TripIdeaDTO;
    const view = applyOutbox(data, { ...lists, ideas: [idea] }, [
      entry({ kind: "tickPrep", itemId: "c", packed: true }),
      entry({ kind: "promote", ideaId: "i", idea, body: { id: "p", localDate: "2026-12-22", localTime: "15:00" } }),
      entry({
        kind: "addExpense",
        expense: {
          id: "x",
          title: "Fuel",
          category: "other",
          amount: "40.50",
          currency: "USD",
          expenseDate: "2026-12-22",
        },
      } as never),
    ]);
    expect(view.checklist[0]!.packed).toBe(true);
    expect(view.ideas).toEqual([]);
    expect(view.items.find((i) => i.id === "p")).toMatchObject({
      title: "Shave ice",
      source: "ai",
      localTime: "15:00",
    });
    expect(view.expenses[0]).toMatchObject({ id: "x", amount: "40.5" });
  });

  it("words a conflict with both choices", () => {
    const theirs = { title: "Dolphins", localDate: "2026-12-22", localTime: "19:30", outcome: null };
    expect(
      conflictText(entry(replan({ localTime: "20:00" }), { held: true, problem: { kind: "conflict", theirs } })),
    ).toEqual({
      text: "Someone moved Dolphins to 19:30 while you were offline. You moved it to 20:00.",
      keep: "Keep 19:30",
      use: "Use 20:00",
    });
    expect(conflictText(entry(replan({ outcome: "done" }), { problem: { kind: "conflict", theirs: null } }))).toEqual({
      text: "Someone deleted Dolphins meanwhile.",
      keep: "OK",
      use: null,
    });
  });

  it("says in one line that changes met someone else's", () => {
    const theirs = { title: "Dolphins", localDate: "2026-12-22", localTime: "19:30", outcome: "done" as const };
    const changed = entry(replan({ outcome: "skipped" }), { problem: { kind: "conflict", theirs } });
    const deleted = entry(replan({ outcome: "done" }), { problem: { kind: "conflict", theirs: null } });
    expect(conflictNotice([changed])).toBe("Someone else changed Dolphins too.");
    expect(conflictNotice([deleted])).toBe("Someone else deleted Dolphins.");
    expect(conflictNotice([changed, deleted])).toBe("2 changes need your answer.");
  });
});
