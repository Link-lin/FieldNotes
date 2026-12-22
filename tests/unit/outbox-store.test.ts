import { describe, expect, it, vi } from "vitest";
import { newDeviceId } from "@/lib/device-id";
import type { Entry, Store } from "@/lib/outbox";
import { fallbackStore, memoryStore } from "@/lib/outbox-store";
import { z } from "zod";
import { withDeviceId } from "@/shared/schemas";

const entry = (id: string) => ({ id, order: 1 }) as Entry;
const ids = async (store: Store) => (await store.all()).map((e) => e.id);

/** A store that stops working when told to, the way a closed or full database does. */
function breakable() {
  const inner = memoryStore();
  let broken = false;
  const guard =
    <A extends unknown[], R>(run: (...args: A) => Promise<R>) =>
    async (...args: A) => {
      if (broken) throw new Error("InvalidStateError");
      return run(...args);
    };
  const store: Store = {
    all: guard(inner.all),
    append: guard(inner.append),
    update: guard(inner.update),
    clear: guard(inner.clear),
  };
  return { store, break: () => (broken = true) };
}

describe("outbox store (TRIP-13)", () => {
  it("keeps the queue in memory when the browser stores nothing", async () => {
    const store = fallbackStore(null);
    await store.append(entry("a"));
    expect(store.inMemory()).toBe(true);
    expect(await ids(store)).toEqual(["a"]);
  });

  it("carries on in memory, with what was kept, when storage breaks while the page is open", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const durable = breakable();
    const store = fallbackStore(durable.store);
    await store.append(entry("a"));
    expect(store.inMemory()).toBe(false);
    durable.break();
    await store.append(entry("b"));
    expect(store.inMemory()).toBe(true);
    expect(await ids(store)).toEqual(["a", "b"]);
  });

  it("makes ids the server accepts without crypto.randomUUID", () => {
    const made = Array.from({ length: 50 }, newDeviceId);
    expect(new Set(made).size).toBe(50);
    for (const id of made) expect(withDeviceId(z.object({})).safeParse({ id }).success).toBe(true);
  });
});
