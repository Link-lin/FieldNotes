import type { PlanItemDTO, TripIdeaDTO, FieldError } from "@/shared/dto";
import { undoChanges, type ReplanChange } from "@/shared/live-day";
import type { CreateExpenseInput, IdeaCreateInput, IdeaPromoteInput, ItemInput } from "@/shared/schemas";

/**
 * TRIP-13: every change that works without internet waits its turn here, online or not, so there is one path. This
 * module decides the order, what each answer from the server means and what is left for the person to sort out. Where
 * the entries are kept and how they are sent is given to it, so it can be tested without a browser.
 */

export type WithId<T> = T & { id: string };

export type Change =
  | {
      kind: "replan";
      changes: ReplanChange[];
      before: PlanItemDTO[];
      after: PlanItemDTO[];
      /** Saved all together or not at all, so a conflict refuses the lot instead of saving the rest. */
      whole?: boolean;
    }
  | { kind: "addEvent"; item: WithId<ItemInput> }
  | { kind: "addIdea"; idea: WithId<IdeaCreateInput> }
  | { kind: "promote"; ideaId: string; body: WithId<IdeaPromoteInput>; idea: TripIdeaDTO }
  | { kind: "addExpense"; expense: WithId<CreateExpenseInput> }
  | { kind: "tickPrep"; itemId: string; packed: boolean };

type EventState = Pick<PlanItemDTO, "localDate" | "localTime" | "outcome">;

/** Why an entry is no longer waiting to be sent. */
export type Problem =
  /** Someone else changed the same thing; `theirs` is null when they deleted the event. */
  | { kind: "conflict"; theirs: (EventState & { title: string }) | null }
  | { kind: "rejected"; reason: string }
  /** The trip can no longer be changed from this account. */
  | { kind: "lost"; reason: string };

export type Entry = {
  id: string;
  userId: string;
  tripId: string;
  tripTitle: string;
  /** Sending order. */
  order: number;
  /** What it does, in words, for the lists of what waits or could not be saved. */
  label: string;
  change: Change;
  /** Sends begun. Once above 0 the server may already have it, so it can't simply be taken back. */
  attempts: number;
  /** It had to wait for the connection, so the person is told when it gets through. */
  held?: boolean;
  /** How many times the server failed on it. */
  failures?: number;
  /** When the server said it saved it (server clock). Kept until every copy of the trip on the device has it. */
  savedAt?: number;
  problem?: Problem;
};

export type Draft = Pick<Entry, "tripId" | "tripTitle" | "label" | "change">;

export type Answer = {
  /** 0 when the server could not be reached or did not answer in time. */
  status: number;
  code?: string;
  message?: string;
  fields?: FieldError[];
  data?: unknown;
  savedAt?: number;
};

export type Store = {
  all: () => Promise<Entry[]>;
  /** Keeps a new entry, ordered after every entry already kept, in one step. */
  append: (entry: Entry) => Promise<Entry>;
  /**
   * Reads and writes one entry in one step, so two tabs can't undo each other. `change` returns the entry to keep,
   * null to remove it, or undefined to leave things as they are. Resolves to what is kept.
   */
  update: (id: string, change: (entry: Entry | undefined) => Entry | null | undefined) => Promise<Entry | undefined>;
  clear: () => Promise<void>;
};

export type Server = {
  send: (entry: Entry) => Promise<Answer>;
  /** An event as it is now; null when it is gone, undefined when that could not be asked. */
  event: (tripId: string, itemId: string) => Promise<PlanItemDTO | null | undefined>;
  /** Whether this account can still read the trip; undefined when that could not be asked. */
  tripReadable: (tripId: string) => Promise<boolean | undefined>;
};

export type Result = { id: string } & Verdict;
type Verdict =
  | { state: "saved"; data: unknown }
  | { state: "queued" }
  /** Refused while the person was still there to correct it, so nothing is kept. */
  | { state: "rejected"; message: string; fields: FieldError[] };

export type OutboxEvent =
  | { type: "saved"; entry: Entry; data: unknown }
  /** A send ended and this many changes that had been waiting got through. */
  | { type: "flushed"; saved: number }
  | { type: "problem"; entry: Entry };

const BACKOFF = [3000, 6000, 12_000, 30_000];
/** After this many failures of the server on one change, the person is told and it waits for them. */
const STUCK_AFTER = 5;
/** How long a caller that wants the server's verdict waits before carrying on. */
const PATIENCE = 3000;

const NOTHING_SAVED = "Some of these events were changed elsewhere, so none of this was saved.";

const unsent = (e: Entry) => e.savedAt === undefined && !e.problem;
/** Still waiting to be sent, but no longer tried until the person says so. */
export const isStuck = (e: Entry) => unsent(e) && (e.failures ?? 0) >= STUCK_AFTER;
/** The changes of an account that still have to reach the server. */
export const waitingOf = (entries: readonly Entry[], userId: string | null) =>
  entries.filter((e) => unsent(e) && e.userId === userId);

/** The events an entry touches: a replan's, or the one it creates. */
export function eventIds(change: Change): string[] {
  if (change.kind === "replan") return change.changes.map((c) => c.id);
  if (change.kind === "addEvent") return [change.item.id];
  if (change.kind === "promote") return [change.body.id];
  return [];
}

/** What an entry is about: a later entry about the same thing has to wait for it. */
function touches(change: Change): string[] {
  if (change.kind === "addIdea") return [change.idea.id];
  if (change.kind === "promote") return [change.ideaId, change.body.id];
  if (change.kind === "addExpense") return [change.expense.id];
  if (change.kind === "tickPrep") return [change.itemId];
  return eventIds(change);
}

const START = ["localDate", "localTime", "timeDisambiguation", "outcome"] as const;
const overlaps = (a: ReplanChange, b: ReplanChange) => START.some((k) => a[k] !== undefined && b[k] !== undefined);

/** A replan narrowed to some of its events. */
function only(change: Extract<Change, { kind: "replan" }>, keep: (id: string) => boolean): Change {
  return {
    ...change,
    changes: change.changes.filter((c) => keep(c.id)),
    before: change.before.filter((i) => keep(i.id)),
    after: change.after.filter((i) => keep(i.id)),
  };
}

export function createOutbox(env: {
  store: Store;
  server: Server;
  online: () => boolean;
  /** Runs one sender at a time across tabs. */
  exclusive: (run: () => Promise<void>) => Promise<void>;
  /** Something in the store changed, here. */
  changed: () => void;
  notify: (event: OutboxEvent) => void;
  setTimeout: (fn: () => void, ms: number) => unknown;
  newId: () => string;
  now: () => number;
}) {
  const { store, server } = env;
  let userId: string | null = null;
  let failures = 0;
  // Which pause after a send that got nowhere is in force, 0 when none. The person ends it by asking or by changing
  // something; a reconnect does not, because one save can keep failing while everything else gets through.
  let pause = 0;
  let pauses = 0;
  // The same for one entry the server failed on, while the others go on.
  const resting = new Map<string, number>();
  let running: Promise<void> | null = null;
  let again = false;
  const waiting = new Map<string, (verdict: Verdict) => void>();
  // What was made here, so it can still be taken back after every copy has it and the entry is gone.
  const made = new Map<string, Entry>();

  const sorted = async () => (await store.all()).sort((a, b) => a.order - b.order);
  const update: Store["update"] = async (id, change) => {
    const kept = await store.update(id, change);
    env.changed();
    return kept;
  };
  const put = (entry: Entry) => update(entry.id, () => entry);
  const remove = (id: string) => update(id, () => null);
  function answer(id: string, verdict: Verdict) {
    waiting.get(id)?.(verdict);
    waiting.delete(id);
  }

  async function setProblem(entry: Entry, problem: Problem) {
    const next = { ...entry, problem };
    await put(next);
    env.notify({ type: "problem", entry: next });
  }

  /** What was built on something that was never created goes with it. */
  async function removeBuiltOn(entry: Entry) {
    const { change } = entry;
    if (change.kind !== "addEvent" && change.kind !== "promote" && change.kind !== "addIdea") return;
    const created = change.kind === "addIdea" ? [change.idea.id] : eventIds(change);
    for (const later of await sorted())
      if (later.order > entry.order && unsent(later) && touches(later.change).some((i) => created.includes(i)))
        await remove(later.id);
  }

  /** The server refused this change for good. */
  async function refuse(entry: Entry, result: Extract<Verdict, { state: "rejected" }>) {
    await removeBuiltOn(entry);
    if (waiting.has(entry.id)) {
      await remove(entry.id);
      answer(entry.id, result);
    } else await setProblem(entry, { kind: "rejected", reason: result.message });
  }

  async function loseTrip(tripId: string, reason: string) {
    for (const entry of await sorted())
      if (entry.tripId === tripId && entry.userId === userId && unsent(entry)) {
        answer(entry.id, { state: "queued" });
        await setProblem(entry, { kind: "lost", reason });
      }
  }

  /** Sets the conflicting events of a replan aside for the person; the rest is sent again. */
  async function split(entry: Entry, change: Extract<Change, { kind: "replan" }>, ids: Set<string>) {
    const theirs = new Map<string, PlanItemDTO | null>();
    for (const id of ids) {
      const item = await server.event(entry.tripId, id);
      if (item === undefined) return false;
      theirs.set(id, item);
    }
    const later = (await sorted()).filter((e) => e.order > entry.order && unsent(e) && e.tripId === entry.tripId);
    for (const [id, item] of theirs) {
      const mine = change.changes.find((c) => c.id === id)!;
      let wanted = mine;
      let after = change.after.find((i) => i.id === id)!;
      // Later changes to the same thing belong to the same question: the person answers once, with their latest.
      for (const next of later) {
        if (next.change.kind !== "replan" || next.change.whole) continue;
        const step = next.change.changes.find((c) => c.id === id);
        if (!step || !overlaps(wanted, step)) continue;
        wanted = { ...wanted, ...step, expected: { ...step.expected, ...wanted.expected } };
        after = next.change.after.find((i) => i.id === id) ?? after;
        const rest = only(next.change, (other) => other !== id);
        if (rest.kind === "replan" && rest.changes.length) await put({ ...next, change: rest });
        else await remove(next.id);
        next.change = rest;
      }
      await setProblem(
        {
          ...entry,
          id: env.newId(),
          label: after.title,
          change: {
            kind: "replan",
            changes: [wanted],
            before: change.before.filter((i) => i.id === id),
            after: [after],
          },
        },
        {
          kind: "conflict",
          theirs: item && {
            title: item.title,
            localDate: item.localDate,
            localTime: item.localTime,
            outcome: item.outcome,
          },
        },
      );
    }
    const rest = only(change, (id) => !ids.has(id));
    if (rest.kind === "replan" && rest.changes.length) await put({ ...entry, change: rest });
    else await remove(entry.id);
    answer(entry.id, { state: "queued" });
    return true;
  }

  /**
   * What an answer means. "next" goes on with the queue, "later" holds everything back for a while, "failed" holds back
   * this entry and what depends on it, "stop" waits for a sign-in.
   */
  async function settleAnswer(entry: Entry, a: Answer): Promise<"saved" | "next" | "later" | "failed" | "stop"> {
    const saved = async (savedAt: number) => {
      // Taken back while it was on its way: the change that undoes it is already queued behind it.
      await update(entry.id, (e) => e && { ...e, savedAt });
      env.notify({ type: "saved", entry: { ...entry, savedAt }, data: a.data });
      answer(entry.id, { state: "saved", data: a.data });
      return "saved" as const;
    };
    if (a.status >= 200 && a.status < 300) return saved(a.savedAt ?? env.now());
    // Created by an earlier send, and deleted since: the change did arrive.
    if (a.status === 410 && a.code === "already_saved") return saved(a.savedAt ?? env.now());
    if (a.status === 0 || a.status === 429) return "later";
    if (a.status >= 500 || a.code === "version_conflict") return "failed";
    if (a.status === 401) return "stop";
    const message = a.fields?.[0]?.message ?? a.message ?? "The server didn't accept it.";
    if (a.status === 403) {
      await loseTrip(entry.tripId, message);
      return "next";
    }
    if (a.status === 404) {
      const readable = await server.tripReadable(entry.tripId);
      if (readable === undefined) return "failed";
      if (!readable) {
        await loseTrip(entry.tripId, "The trip was deleted, or you no longer have access to it.");
        return "next";
      }
    }
    const whole = entry.change.kind === "replan" && entry.change.whole;
    if (a.code === "field_conflict" && entry.change.kind === "replan" && !whole && a.fields?.length) {
      const ids = new Set(a.fields.map((f) => f.path));
      return (await split(entry, entry.change, ids)) ? "next" : "failed";
    }
    const reason = whole && a.code === "field_conflict" ? NOTHING_SAVED : message;
    await refuse(entry, { state: "rejected", message: reason, fields: a.fields ?? [] });
    return "next";
  }

  function rest(failures: number, over: () => void) {
    env.setTimeout(over, BACKOFF[Math.min(failures, BACKOFF.length) - 1]!);
  }

  /** The first entry that may be sent now: not one the server keeps failing on, nor one that depends on it. */
  async function nextToSend() {
    const blocked = new Set<string>();
    for (const e of await sorted()) {
      if (e.userId !== userId || !unsent(e)) continue;
      const about = touches(e.change);
      if (!resting.has(e.id) && !isStuck(e) && !about.some((i) => blocked.has(i))) return e;
      about.forEach((i) => blocked.add(i));
    }
  }

  async function run() {
    let saved = 0;
    while (userId && env.online() && !pause) {
      const entry = await nextToSend();
      if (!entry) break;
      const sending = await update(entry.id, (e) => e && { ...e, attempts: e.attempts + 1 });
      if (!sending) continue;
      const step = await settleAnswer(sending, await server.send(sending));
      if (step === "saved" && sending.held) saved += 1;
      if (step === "later") {
        await update(entry.id, (e) => e && { ...e, held: true });
        answer(entry.id, { state: "queued" });
        const own = (pause = ++pauses);
        rest(++failures, () => {
          if (pause === own) pause = 0;
          void flush();
        });
        break;
      }
      if (step === "stop") break;
      failures = 0;
      if (step === "failed") {
        const failed = (sending.failures ?? 0) + 1;
        const own = ++pauses;
        if (failed < STUCK_AFTER) resting.set(entry.id, own);
        const kept = await update(entry.id, (e) => e && { ...e, held: true, failures: failed });
        answer(entry.id, { state: "queued" });
        if (failed >= STUCK_AFTER) {
          if (kept) env.notify({ type: "problem", entry: kept });
        } else
          rest(failed, () => {
            if (resting.get(entry.id) === own) resting.delete(entry.id);
            void flush();
          });
      }
    }
    // Whoever still waits for a verdict is not getting one now.
    for (const id of [...waiting.keys()]) answer(id, { state: "queued" });
    if (saved) env.notify({ type: "flushed", saved });
  }

  /** Sends what is waiting, in order. A call during a send makes it look again afterwards. */
  function flush(): Promise<void> {
    if (running) {
      again = true;
      return running;
    }
    running = env
      .exclusive(run)
      .finally(() => (running = null))
      .then(() => {
        if (again) {
          again = false;
          return flush();
        }
      });
    return running;
  }

  async function add(draft: Draft, { wait = false } = {}): Promise<Result> {
    if (!userId) throw new Error("No one is signed in to the queue.");
    const id = env.newId();
    const entry: Entry = {
      ...draft,
      userId,
      id,
      order: env.now() * 1000,
      attempts: 0,
      ...(!env.online() && { held: true }),
    };
    const verdict =
      wait && env.online()
        ? new Promise<Verdict>((resolve) => {
            waiting.set(id, resolve);
            env.setTimeout(() => answer(id, { state: "queued" }), PATIENCE);
          })
        : null;
    made.set(id, entry);
    // Kept before anything is said about it.
    await store.append(entry);
    env.changed();
    pause = 0;
    void flush();
    return { id, ...((await verdict) ?? { state: "queued" }) };
  }

  function retry() {
    pause = 0;
    resting.clear();
    return flush();
  }

  /** Gives the changes the server kept failing on another round. */
  async function tryAgain() {
    for (const entry of await sorted())
      if (entry.userId === userId && isStuck(entry)) await update(entry.id, (e) => e && { ...e, failures: 0 });
    await retry();
  }

  async function dismiss(entryId: string) {
    const entry = (await store.all()).find((e) => e.id === entryId);
    if (!entry) return;
    await remove(entryId);
    if (isStuck(entry)) await removeBuiltOn(entry);
    void flush();
  }

  /**
   * Takes a change back. One that never left is simply removed; one the server may already have is followed by the
   * change that restores what was there.
   */
  async function undo(entryId: string): Promise<void> {
    let taken: Entry | undefined;
    await update(entryId, (e) => {
      if (!e || e.change.kind !== "replan" || !(e.attempts === 0 || e.problem)) return undefined;
      taken = e;
      return null;
    });
    if (taken) return;
    // Gone from the store means the server has it and so does every copy.
    const entry = (await store.all()).find((e) => e.id === entryId) ?? made.get(entryId);
    if (!entry || entry.change.kind !== "replan") return;
    const changes = undoChanges(entry.change.before, entry.change.after);
    if (!changes.length) return;
    const { tripId, tripTitle, label, change } = entry;
    await add({
      tripId,
      tripTitle,
      label: `Undo: ${label}`,
      change: { kind: "replan", changes, before: change.after, after: change.before, whole: change.whole },
    });
  }

  /**
   * The person's answer to a conflict: keep what is there now, or send theirs over it. Their change is turned back into
   * one to send in a single step, so it is never missing from the store.
   */
  async function resolve(entryId: string, use: "server" | "mine"): Promise<void> {
    await update(entryId, (entry) => {
      if (entry?.problem?.kind !== "conflict" || entry.change.kind !== "replan") return undefined;
      const { theirs } = entry.problem;
      if (use === "server" || !theirs) return null;
      const expected = { localDate: theirs.localDate, localTime: theirs.localTime, outcome: theirs.outcome };
      return {
        ...entry,
        problem: undefined,
        failures: undefined,
        attempts: 0,
        held: env.online() ? undefined : true,
        change: { ...entry.change, changes: [{ ...entry.change.changes[0]!, expected }] },
      };
    });
    pause = 0;
    void flush();
  }

  return {
    add,
    undo,
    resolve,
    flush,
    retry,
    tryAgain,
    dismiss,
    entries: sorted,
    /** Whose changes are sent. Someone else's are never sent. */
    setUser(next: string | null) {
      userId = next;
    },
    /** Forgets what the server has saved and every copy of the trip on the device shows. */
    async settle(tripId: string, copiedAt: number) {
      for (const e of await store.all())
        if (e.tripId === tripId && e.savedAt !== undefined && e.savedAt < copiedAt) await remove(e.id);
    },
    async clearOthers(keep: string) {
      for (const e of await store.all()) if (e.userId !== keep) await remove(e.id);
    },
    async clear() {
      await store.clear();
      env.changed();
    },
  };
}

export type Outbox = ReturnType<typeof createOutbox>;
