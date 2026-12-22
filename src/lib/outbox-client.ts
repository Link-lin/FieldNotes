import { useSyncExternalStore } from "react";
import type { ApiError, PlanItemDTO } from "@/shared/dto";
import { QUEUED_BY } from "@/shared/offline";
import { markOwnWrite } from "./api";
import { connection, TIMEOUT } from "./connection";
import { newDeviceId } from "./device-id";
import { createOutbox, type Answer, type Entry, type OutboxEvent, type Server } from "./outbox";
import { fallbackStore, indexedDbStore } from "./outbox-store";

/** TRIP-13: the queue as it runs in the browser: stored, sent by one tab at a time, shared with the rest. */
// Without the lock that keeps two tabs from sending at once, each tab keeps its own queue and can't send another's.
const locks = typeof navigator === "undefined" ? undefined : (navigator.locks as LockManager | undefined);
const shared = locks && typeof indexedDB !== "undefined" ? locks : null;
const store = fallbackStore(shared ? indexedDbStore(indexedDB, "fn-outbox") : null);

function requestOf({ tripId, change }: Entry): [method: "POST" | "PATCH", path: string, body: unknown] {
  const trip = `/api/trips/${tripId}`;
  switch (change.kind) {
    case "replan":
      return ["POST", `${trip}/items/replan`, { changes: change.changes }];
    case "addEvent":
      return ["POST", `${trip}/items`, change.item];
    case "addIdea":
      return ["POST", `${trip}/ideas`, change.idea];
    case "promote":
      return ["POST", `${trip}/ideas/${change.ideaId}/promote`, change.body];
    case "addExpense":
      return ["POST", `${trip}/expenses`, change.expense];
    case "tickPrep":
      return ["PATCH", `${trip}/checklist/${change.itemId}`, { packed: change.packed }];
  }
}

const get = (url: string) => connection.request(url, { credentials: "same-origin" }, TIMEOUT.check).catch(() => null);

const server: Server = {
  async send(entry): Promise<Answer> {
    const [method, path, body] = requestOf(entry);
    try {
      const res = await connection.request(
        path,
        {
          method,
          credentials: "same-origin",
          headers: { "Content-Type": "application/json", [QUEUED_BY]: entry.userId },
          body: JSON.stringify(body),
        },
        TIMEOUT.save,
      );
      const data: unknown = await res.json().catch(() => null);
      const error = res.ok ? undefined : (data as ApiError | null)?.error;
      return {
        status: res.status,
        code: error?.code,
        message: error?.message,
        fields: error?.fields,
        data,
        savedAt: Number(res.headers.get("x-saved-at")) || undefined,
      };
    } catch {
      return { status: 0 };
    }
  },
  async event(tripId, itemId) {
    const res = await get(`/api/trips/${tripId}/items/${itemId}`);
    if (res?.status === 404) return null;
    return res?.ok ? ((await res.json()) as PlanItemDTO) : undefined;
  },
  async tripReadable(tripId) {
    const res = await get(`/api/trips/${tripId}/revision`);
    if (res?.ok) return true;
    return res?.status === 404 ? false : undefined;
  },
};

const NONE: readonly Entry[] = [];
let entries = NONE;
const listeners = new Set<() => void>();
const events = new Set<(event: OutboxEvent) => void>();
let channel: BroadcastChannel | null = null;

async function reload() {
  entries = await outbox.entries();
  listeners.forEach((l) => l());
}

export const outbox = createOutbox({
  store,
  server,
  online: connection.isOnline,
  exclusive: async (run) => {
    if (shared) await shared.request("fn-outbox", run);
    else await run();
  },
  changed: () => {
    channel?.postMessage("changed");
    void reload();
  },
  notify: (event) => {
    if (event.type === "saved") markOwnWrite();
    events.forEach((l) => l(event));
  },
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  newId: newDeviceId,
  now: () => Date.now(),
});

let started = false;
function start() {
  if (started || typeof window === "undefined") return;
  started = true;
  channel = new BroadcastChannel("fn-outbox");
  channel.onmessage = () => void reload();
  // No Background Sync, which Safari lacks: what waits goes on opening, on reconnecting and on coming back to the tab.
  connection.subscribe(() => void (connection.isOnline() && outbox.flush()));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void outbox.flush();
  });
  void reload();
}

function subscribe(listener: () => void) {
  start();
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Every change on this device that is waiting, saved but not yet in every copy, or needs the person. */
export const useOutbox = (): readonly Entry[] =>
  useSyncExternalStore(
    subscribe,
    () => entries,
    () => NONE,
  );

export function onOutbox(listener: (event: OutboxEvent) => void) {
  events.add(listener);
  return () => void events.delete(listener);
}

/** A conflict the person asked to see. It waits until its trip's page takes it. */
type Question = { id: string; tripId: string };
let question: Question | null = null;
let answerer: ((question: Question) => boolean) | null = null;

function hand() {
  if (question && answerer?.(question)) question = null;
}

export function askQuestion(entry: Entry) {
  question = { id: entry.id, tripId: entry.tripId };
  hand();
}

/** `show` takes a question of its own trip and returns true. */
export function onQuestion(show: (question: Question) => boolean) {
  answerer = show;
  hand();
  return () => {
    if (answerer === show) answerer = null;
  };
}

/** How many of this device's changes have not reached the server. */
export const useWaitingCount = () => useOutbox().filter((e) => e.savedAt === undefined && !e.problem).length;

/** Whether something waits that would be lost with this tab. */
export function useUnstored(): boolean {
  const waiting = useWaitingCount();
  return waiting > 0 && store.inMemory();
}
