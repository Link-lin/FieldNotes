import { describe, expect, it, vi } from "vitest";
import {
  createOutbox,
  eventIds,
  isStuck,
  type Answer,
  type Change,
  type Entry,
  type OutboxEvent,
  type Server,
} from "@/lib/outbox";
import { memoryStore } from "@/lib/outbox-store";
import type { PlanItemDTO } from "@/shared/dto";
import type { ReplanChange } from "@/shared/live-day";

const item = (id: string, more: Partial<PlanItemDTO> = {}) =>
  ({
    id,
    title: id,
    localDate: "2026-12-22",
    localTime: "10:00",
    timeDisambiguation: null,
    outcome: null,
    type: "activity",
    ...more,
  }) as PlanItemDTO;

const replan = (changes: ReplanChange[], before = changes.map((c) => item(c.id))): Change => ({
  kind: "replan",
  changes,
  before,
  after: before.map((b) => ({ ...b, ...changes.find((c) => c.id === b.id), id: b.id }) as PlanItemDTO),
});
const was = { localDate: "2026-12-22", localTime: "10:00", outcome: null };
const skip = (id: string): ReplanChange => ({ id, expected: was, outcome: "skipped" });
const move = (id: string, localTime: string): ReplanChange => ({ id, expected: was, localTime });
const addEvent = (id: string): Change => ({ kind: "addEvent", item: { id, title: id } as never });

function setup({ store = memoryStore(), tab = "e" } = {}) {
  const answers: Array<Answer | ((e: Entry) => Answer)> = [];
  const sent: Entry[] = [];
  const events: OutboxEvent[] = [];
  const timers: Array<{ fn: () => void; ms: number }> = [];
  let online = true;
  let id = 0;
  const server = {
    send: vi.fn(async (entry: Entry): Promise<Answer> => {
      sent.push(entry);
      const next = answers.shift() ?? { status: 200, savedAt: 1000 };
      return typeof next === "function" ? next(entry) : next;
    }),
    event: vi.fn<Server["event"]>(async (_trip, itemId) => item(itemId, { localTime: "19:30" })),
    tripReadable: vi.fn<Server["tripReadable"]>(async () => true),
  };
  let tail: Promise<void> = Promise.resolve();
  const outbox = createOutbox({
    store,
    server,
    online: () => online,
    exclusive: (run) => (tail = tail.then(run)),
    changed: () => {},
    notify: (e) => events.push(e),
    // The patience of a caller waiting for a verdict (3 s) is left to its test.
    setTimeout: (fn, ms) => timers.push({ fn, ms }),
    newId: () => `${tab}${++id}`,
    now: () => 1,
  });
  outbox.setUser("me");
  const settle = async () => {
    for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
  };
  const add = async (change: Change, tripId = "t1") => {
    const result = await outbox.add({ tripId, tripTitle: "Trip", label: change.kind, change });
    await settle();
    return result;
  };
  return {
    outbox,
    store,
    server,
    answers,
    sent,
    events,
    timers,
    add,
    settle,
    go: async (value: boolean) => {
      online = value;
      if (value) await outbox.flush();
      await settle();
    },
    all: () => outbox.entries(),
  };
}

const down: Answer = { status: 0 };
const conflict = (...ids: string[]): Answer => ({
  status: 409,
  code: "field_conflict",
  fields: ids.map((path) => ({ path, code: "changed_elsewhere", message: "Changed" })),
});

describe("outbox (TRIP-13)", () => {
  it("keeps changes while offline and sends them in the order made", async () => {
    const t = setup();
    await t.go(false);
    await t.add(replan([skip("a")]));
    await t.add(addEvent("n"));
    await t.add(replan([move("b", "11:00")]));
    expect(t.sent).toHaveLength(0);
    await t.go(true);
    expect(t.sent.map((e) => e.change.kind)).toEqual(["replan", "addEvent", "replan"]);
    expect((await t.all()).every((e) => e.savedAt === 1000)).toBe(true);
    expect(t.events.filter((e) => e.type === "flushed")).toEqual([{ type: "flushed", saved: 3 }]);
  });

  it("keeps an entry until every copy of the trip was made after it was saved", async () => {
    const t = setup();
    await t.add(addEvent("n"));
    await t.outbox.settle("t1", 1000);
    expect(await t.all()).toHaveLength(1);
    await t.outbox.settle("t1", 1001);
    expect(await t.all()).toHaveLength(0);
  });

  it.each([
    ["no answer", { status: 0 }],
    ["too many requests", { status: 429 }],
  ])("tries again after %s, waiting longer each time, without skipping ahead", async (_, failure) => {
    const t = setup();
    t.answers.push(failure, failure);
    await t.add(addEvent("n"));
    await t.add(replan([skip("a")]));
    expect(t.sent.map((e) => e.change.kind)).toEqual(["addEvent", "addEvent"]);
    expect(t.timers.map((x) => x.ms)).toEqual([3000, 6000]);
    t.timers[1]!.fn();
    await t.settle();
    expect(t.sent.map((e) => e.change.kind)).toEqual(["addEvent", "addEvent", "addEvent", "replan"]);
    expect((await t.all()).every((e) => e.savedAt !== undefined)).toBe(true);
  });

  it("counts a create that was saved before and deleted since as saved", async () => {
    const t = setup();
    t.answers.push({ status: 410, code: "already_saved" });
    await t.add(addEvent("n"));
    expect((await t.all())[0]!.savedAt).toBeDefined();
  });

  it("waits after a 401, and sends only as the person who made the change", async () => {
    const t = setup();
    t.answers.push({ status: 401 });
    await t.add(replan([skip("a")]));
    expect(t.timers).toHaveLength(0);
    t.outbox.setUser("someone else");
    await t.go(true);
    expect(t.sent).toHaveLength(1);
    t.outbox.setUser("me");
    await t.go(true);
    expect(t.sent).toHaveLength(2);
    expect((await t.all())[0]!.savedAt).toBeDefined();
  });

  it.each([
    ["edit access was removed", { status: 403, message: "You can view this trip." }, true],
    ["the trip is gone", { status: 404 }, false],
  ])("lists every change of the trip as not saved when %s", async (_, answer, readable) => {
    const t = setup();
    t.server.tripReadable.mockResolvedValue(readable);
    await t.go(false);
    await t.add(addEvent("n"));
    await t.add(replan([skip("a")]));
    await t.add(addEvent("other"), "t2");
    t.answers.push(answer);
    await t.go(true);
    const all = await t.all();
    expect(all.filter((e) => e.tripId === "t1").map((e) => e.problem?.kind)).toEqual(["lost", "lost"]);
    expect(all.find((e) => e.tripId === "t2")!.savedAt).toBeDefined();
    expect(t.sent).toHaveLength(2);
  });

  it("puts a refused change back, says why, and goes on with the rest", async () => {
    const t = setup();
    await t.go(false);
    await t.add(addEvent("n"));
    await t.add(replan([move("n", "12:00")]));
    await t.add(replan([skip("a")]));
    t.answers.push({ status: 422, message: "The plan is full." });
    await t.go(true);
    const all = await t.all();
    expect(all[0]!.problem).toEqual({ kind: "rejected", reason: "The plan is full." });
    // What was built on the event that never came to be goes with it.
    expect(all).toHaveLength(2);
    expect(all[1]!.savedAt).toBeDefined();
  });

  it("gives the verdict to a caller that is still there, and keeps nothing", async () => {
    const t = setup();
    t.answers.push({ status: 422, message: "Bad", fields: [{ path: "title", code: "x", message: "Too long" }] });
    const result = await t.outbox.add(
      { tripId: "t1", tripTitle: "Trip", label: "Add", change: addEvent("n") },
      { wait: true },
    );
    expect(result).toMatchObject({ state: "rejected", message: "Too long" });
    expect(await t.all()).toHaveLength(0);
  });

  it("sends a replan again without the events in conflict, which wait for the person", async () => {
    const t = setup();
    await t.go(false);
    await t.add(replan([move("a", "20:00"), skip("b")]));
    await t.add(replan([move("a", "20:30"), skip("c")]));
    t.answers.push(conflict("a"));
    await t.go(true);
    const sentChanges = t.sent.map((e) => (e.change.kind === "replan" ? e.change.changes.map((c) => c.id) : []));
    expect(sentChanges).toEqual([["a", "b"], ["b"], ["c"]]);
    const waiting = (await t.all()).filter((e) => e.problem);
    expect(waiting).toHaveLength(1);
    expect(waiting[0]!.problem).toMatchObject({ kind: "conflict", theirs: { localTime: "19:30" } });
    // One question, about the latest the person chose.
    expect(waiting[0]!.change).toMatchObject({ changes: [{ id: "a", localTime: "20:30", expected: was }] });
  });

  it("sends the person's choice over theirs, or drops it", async () => {
    for (const use of ["mine", "server"] as const) {
      const t = setup();
      t.answers.push(conflict("a"));
      await t.add(replan([move("a", "20:00")]));
      const [waiting] = await t.all();
      await t.outbox.resolve(waiting!.id, use);
      await t.settle();
      const left = await t.all();
      if (use === "server") expect([left, t.sent.length]).toEqual([[], 1]);
      else
        expect(t.sent.at(-1)!.change).toMatchObject({
          changes: [{ localTime: "20:00", expected: { localTime: "19:30" } }],
        });
    }
  });

  it("never lets go of a change while its conflict is answered", async () => {
    const store = memoryStore();
    const kept: number[] = [];
    const watched = {
      ...store,
      update: async (...args: Parameters<typeof store.update>) => {
        const result = await store.update(...args);
        kept.push((await store.all()).length);
        return result;
      },
    };
    const t = setup({ store: watched });
    t.answers.push(conflict("a"), { status: 0 });
    await t.add(replan([move("a", "20:00")]));
    const [asked] = await t.all();
    kept.length = 0;
    await t.outbox.resolve(asked!.id, "mine");
    await t.settle();
    expect(Math.min(...kept)).toBe(1);
    expect((await t.all())[0]).toMatchObject({ id: asked!.id, change: { changes: [{ localTime: "20:00" }] } });
    expect((await t.all())[0]!.problem).toBeUndefined();
  });

  it("asks about an event deleted meanwhile", async () => {
    const t = setup();
    t.server.event.mockResolvedValue(null);
    t.answers.push(conflict("a"));
    await t.add(replan([skip("a")]));
    expect((await t.all())[0]!.problem).toEqual({ kind: "conflict", theirs: null });
  });

  it("takes an unsent change back, and follows a sent one with its undoing", async () => {
    const t = setup();
    await t.go(false);
    const first = await t.add(replan([skip("a")]));
    await t.outbox.undo(first.id);
    expect(await t.all()).toHaveLength(0);

    await t.go(true);
    const second = await t.add(replan([skip("a")]));
    // Even once no copy needs the entry any more.
    await t.outbox.settle("t1", 2000);
    await t.outbox.undo(second.id);
    await t.settle();
    expect(t.sent.at(-1)!.change).toMatchObject({
      changes: [{ id: "a", outcome: null, expected: { outcome: "skipped" } }],
    });
  });

  it("sends each of 25 changes until it is saved once, over a connection that keeps dropping", async () => {
    const t = setup();
    const arrived = new Set<string>();
    let n = 0;
    t.server.send.mockImplementation(async (entry) => {
      n += 1;
      // Every third send never arrives; every fifth arrives and its answer is lost.
      if (n % 3 === 0) return down;
      arrived.add((entry.change as Extract<Change, { kind: "addEvent" }>).item.id);
      return n % 5 === 0 ? down : { status: 200, savedAt: 1000 };
    });
    await t.go(false);
    for (let i = 0; i < 25; i++) await t.add(addEvent(`n${i}`));
    await t.go(true);
    for (let i = 0; i < t.timers.length; i++) {
      t.timers[i]!.fn();
      await t.settle();
    }
    expect(arrived.size).toBe(25);
    expect((await t.all()).filter((e) => e.savedAt !== undefined)).toHaveLength(25);
  });

  it("waits out its pause after a lost answer, however often the connection comes back", async () => {
    const t = setup();
    t.answers.push(down);
    await t.add(replan([skip("a")]));
    for (let i = 0; i < 5; i++) await t.go(true);
    expect(t.sent).toHaveLength(1);
    t.timers.find((x) => x.ms === 3000)!.fn();
    await t.settle();
    expect(t.sent).toHaveLength(2);
  });

  it("sends at once when the person asks, pause or not", async () => {
    const t = setup();
    t.answers.push(down);
    await t.add(replan([skip("a")]));
    await t.outbox.retry();
    expect(t.sent).toHaveLength(2);
  });

  it("never sends one person's changes as another, and drops them when the other signs in", async () => {
    const t = setup();
    await t.go(false);
    await t.add(addEvent("n"));
    t.outbox.setUser("someone-else");
    await t.go(true);
    expect(t.sent).toHaveLength(0);
    await t.outbox.clearOthers("someone-else");
    expect(await t.all()).toHaveLength(0);
  });

  it("is carried on by another tab or a reload from what is stored", async () => {
    const store = memoryStore();
    const first = setup({ store });
    first.answers.push(down);
    await first.add(addEvent("n"));
    const second = setup({ store });
    await second.go(true);
    expect(second.sent.map((e) => [e.id, e.attempts])).toEqual([["e1", 2]]);
  });

  /** Runs the waits of one entry out, one after another. */
  const retries = async (t: ReturnType<typeof setup>, times: number) => {
    for (let i = 0; i < times; i++) {
      t.timers[i]!.fn();
      await t.settle();
    }
  };
  const failsOn = (t: ReturnType<typeof setup>, id: string) =>
    t.server.send.mockImplementation(async (entry) => {
      t.sent.push(entry);
      return eventIds(entry.change).includes(id) ? { status: 500 } : { status: 200, savedAt: 1000 };
    });
  const about = (t: ReturnType<typeof setup>) => t.sent.map((e) => eventIds(e.change)[0] ?? e.change.kind);

  it("goes on past a change the server fails on, but not with what depends on it", async () => {
    const t = setup();
    failsOn(t, "n");
    await t.go(false);
    await t.add(addEvent("n"));
    await t.add(replan([skip("n")]));
    await t.add(replan([skip("b")]));
    await t.go(true);
    expect(about(t)).toEqual(["n", "b"]);
    expect((await t.all()).filter((e) => e.savedAt !== undefined)).toHaveLength(1);
  });

  it("tries it five times with growing pauses, then says so and waits for the person", async () => {
    const t = setup();
    failsOn(t, "a");
    await t.add(replan([skip("a")]));
    // A new change is not another attempt at the failing one.
    await t.add(addEvent("n"));
    expect(about(t)).toEqual(["a", "n"]);
    await retries(t, 4);
    expect(t.timers.map((x) => x.ms)).toEqual([3000, 6000, 12_000, 30_000]);
    expect(t.events.filter((e) => e.type === "problem")).toHaveLength(1);
    const [stuck] = (await t.all()).filter(isStuck);
    expect(stuck?.failures).toBe(5);
    await t.outbox.flush();
    await t.outbox.retry();
    expect(about(t)).toEqual(["a", "n", "a", "a", "a", "a"]);

    failsOn(t, "nothing");
    await t.outbox.tryAgain();
    await t.settle();
    expect((await t.all()).every((e) => e.savedAt !== undefined)).toBe(true);
  });

  it("drops what was built on a stuck event when the person dismisses it", async () => {
    const t = setup();
    failsOn(t, "n");
    await t.add(addEvent("n"));
    await t.add(replan([skip("n")]));
    await retries(t, 4);
    await t.outbox.dismiss((await t.all()).find(isStuck)!.id);
    await t.settle();
    expect(await t.all()).toHaveLength(0);
  });

  it("orders a change after every kept one, though the clock was set back or another tab added it", async () => {
    const store = memoryStore();
    const first = setup({ store });
    await first.go(false);
    await first.add(addEvent("a"));
    await first.add(addEvent("b"));
    const second = setup({ store, tab: "f" });
    await second.go(false);
    await second.add(addEvent("c"));
    expect((await second.all()).map((e) => eventIds(e.change)[0])).toEqual(["a", "b", "c"]);
  });

  it("saves none of a change that must go whole when one part of it conflicts (PLAN-12)", async () => {
    const t = setup();
    await t.go(false);
    await t.add({ ...replan([move("a", "11:00"), move("b", "11:00")]), whole: true } as Change);
    t.answers.push(conflict("a"));
    await t.go(true);
    expect(t.sent).toHaveLength(1);
    expect((await t.all()).map((e) => e.problem?.kind)).toEqual(["rejected"]);
    expect((await t.all())[0]!.change).toMatchObject({ changes: [{ id: "a" }, { id: "b" }] });
  });
});
