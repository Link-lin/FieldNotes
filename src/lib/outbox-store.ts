import type { Entry, Store } from "./outbox";

/**
 * TRIP-13: where the queue is kept: IndexedDB, or this tab's memory when the browser will not store anything (private
 * windows, a full disk, storage that broke while the page was open).
 */

const TABLE = "entries";

const nextOrder = (entry: Entry, kept: readonly Entry[]): Entry => ({
  ...entry,
  order: kept.reduce((highest, e) => Math.max(highest, e.order + 1), entry.order),
});

export function memoryStore(): Store & { replace: (entries: readonly Entry[]) => void } {
  const rows = new Map<string, Entry>();
  const all = () => [...rows.values()];
  return {
    all: async () => all(),
    append: async (entry) => {
      const next = nextOrder(entry, all());
      rows.set(next.id, next);
      return next;
    },
    update: async (id, change) => {
      const next = change(rows.get(id));
      if (next === null) rows.delete(id);
      else if (next) rows.set(id, next);
      return rows.get(id);
    },
    clear: async () => rows.clear(),
    replace(entries) {
      rows.clear();
      for (const e of entries) rows.set(e.id, e);
    },
  };
}

export function indexedDbStore(factory: IDBFactory, name: string): Store {
  let opened: Promise<IDBDatabase> | null = null;

  function database(): Promise<IDBDatabase> {
    if (opened) return opened;
    const next = new Promise<IDBDatabase>((resolve, reject) => {
      const open = factory.open(name, 1);
      open.onupgradeneeded = () => open.result.createObjectStore(TABLE, { keyPath: "id" });
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        // Safari closes connections under memory pressure.
        db.onclose = () => void (opened = null);
        db.onversionchange = () => {
          db.close();
          opened = null;
        };
        resolve(db);
      };
    });
    opened = next;
    return next;
  }

  /** Resolves once `work`'s writes are on disk. */
  async function attempt<T>(mode: IDBTransactionMode, work: (table: IDBObjectStore) => () => T): Promise<T> {
    const tx = (await database()).transaction(TABLE, mode, { durability: "strict" });
    return new Promise<T>((resolve, reject) => {
      const result = work(tx.objectStore(TABLE));
      tx.oncomplete = () => resolve(result());
      tx.onabort = () => reject(tx.error);
    });
  }

  // A connection that broke is opened again, once.
  const transaction = <T>(mode: IDBTransactionMode, work: (table: IDBObjectStore) => () => T) =>
    attempt(mode, work).catch(() => {
      opened = null;
      return attempt(mode, work);
    });

  return {
    all: () =>
      transaction("readonly", (table) => {
        const request = table.getAll() as IDBRequest<Entry[]>;
        return () => request.result;
      }),
    append: (entry) =>
      transaction("readwrite", (table) => {
        let next = entry;
        const read = table.getAll() as IDBRequest<Entry[]>;
        read.onsuccess = () => {
          next = nextOrder(entry, read.result);
          table.put(next);
        };
        return () => next;
      }),
    update: (id, change) =>
      transaction("readwrite", (table) => {
        let kept: Entry | undefined;
        const read = table.get(id) as IDBRequest<Entry | undefined>;
        read.onsuccess = () => {
          const next = change(read.result);
          kept = next === undefined ? read.result : (next ?? undefined);
          if (next === null) table.delete(id);
          else if (next) table.put(next);
        };
        return () => kept;
      }),
    clear: () =>
      transaction("readwrite", (table) => {
        table.clear();
        return () => undefined;
      }),
  };
}

/** `durable` while it works; from the first failure, or without it, memory that starts from what was last read. */
export function fallbackStore(durable: Store | null): Store & { inMemory: () => boolean } {
  const memory = memoryStore();
  let broken = durable === null;

  async function through<T>(run: (store: Store) => Promise<T>, mirror: (result: T) => Promise<unknown>): Promise<T> {
    if (!broken) {
      try {
        const result = await run(durable!);
        await mirror(result);
        return result;
      } catch (err) {
        console.warn("This browser can't store changes; they are kept in this tab.", err);
        broken = true;
      }
    }
    return run(memory);
  }

  return {
    inMemory: () => broken,
    all: () =>
      through(
        (s) => s.all(),
        async (entries) => memory.replace(entries),
      ),
    append: (entry) =>
      through(
        (s) => s.append(entry),
        (next) => memory.update(next.id, () => next),
      ),
    update: (id, change) =>
      through(
        (s) => s.update(id, change),
        (kept) => memory.update(id, () => kept ?? null),
      ),
    clear: () =>
      through(
        (s) => s.clear(),
        () => memory.clear(),
      ),
  };
}
