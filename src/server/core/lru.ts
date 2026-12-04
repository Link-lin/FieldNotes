import "server-only";

type Entry<V> = { value: V; expiresAt: number };
const g = globalThis as unknown as Record<string, unknown>;
const globalSlot = <T>(key: string | undefined, local: T, init: () => T): T =>
  key ? ((g[key] as T | undefined) ?? ((g[key] = init()) as T)) : local;

/** Bounded in-memory LRU cache with per-entry TTL and optional globalThis persistence across hot reloads. */
export class TtlLruCache<K, V> {
  private readonly local = new Map<K, Entry<V>>();
  private readonly maxSize: number;
  private readonly globalKey?: string;
  private readonly clone?: (value: V) => V;

  constructor(opts: { maxSize: number; globalKey?: string; clone?: (value: V) => V }) {
    this.maxSize = opts.maxSize;
    this.globalKey = opts.globalKey;
    this.clone = opts.clone;
  }

  private map = () => globalSlot(this.globalKey, this.local, () => new Map<K, Entry<V>>());

  private fresh(m: Map<K, Entry<V>>, key: K, now: number) {
    const e = m.get(key);
    if (!e || now >= e.expiresAt) return (e && m.delete(key), null);
    return e;
  }

  get(key: K, now = Date.now()): V | null {
    const m = this.map();
    const e = this.fresh(m, key, now);
    if (!e) return null;
    m.delete(key);
    m.set(key, e);
    return this.clone ? this.clone(e.value) : e.value;
  }

  has = (key: K, now = Date.now()): boolean => this.fresh(this.map(), key, now) !== null;

  set(key: K, value: V, ttlMs: number, now = Date.now()): void {
    const m = this.map();
    m.delete(key);
    if (m.size >= this.maxSize) {
      for (const [k, e] of m) if (now >= e.expiresAt) m.delete(k);
      while (m.size >= this.maxSize) {
        const oldest = m.keys().next().value;
        if (oldest === undefined) break;
        m.delete(oldest);
      }
    }
    m.set(key, { value: this.clone ? this.clone(value) : value, expiresAt: now + ttlMs });
  }

  clear = () => this.map().clear();
}

type GateState = { queue: Promise<void>; lastMs: number | undefined };

/** Serialized rate gate enforcing at least `minIntervalMs` between consecutive calls. */
export function createIntervalGate(minIntervalMs: number, globalKey?: string) {
  const local: GateState = { queue: Promise.resolve(), lastMs: undefined };
  const state = () => globalSlot(globalKey, local, () => ({ queue: Promise.resolve(), lastMs: undefined }));

  return {
    async wait(): Promise<void> {
      const s = state();
      const prev = s.queue;
      let release!: () => void;
      const gate = new Promise<void>((r) => {
        release = r;
      });
      s.queue = prev.then(() => gate);
      await prev;
      try {
        const waitMs = s.lastMs !== undefined ? minIntervalMs - (Date.now() - s.lastMs) : 0;
        if (waitMs > 0) await new Promise<void>((r) => setTimeout(r, waitMs));
        s.lastMs = Date.now();
      } finally {
        release();
      }
    },
    reset(): void {
      if (globalKey) g[globalKey] = undefined;
      local.queue = Promise.resolve();
      local.lastMs = undefined;
    },
  };
}

/** Resolves an optional env base URL string into `{ kind: "public" | "disabled" | "custom" }`. */
export function resolveCustomUpstream(
  rawValue: string | undefined,
): { kind: "public" } | { kind: "disabled" } | { kind: "custom"; baseUrl: string } {
  const raw = rawValue?.trim();
  if (!raw) return { kind: "public" };
  if (raw.toLowerCase() === "off") return { kind: "disabled" };
  try {
    const parsed = new URL(raw);
    const valid = (parsed.protocol === "http:" || parsed.protocol === "https:") && !parsed.username && !parsed.password;
    return valid ? { kind: "custom", baseUrl: raw.replace(/\/+$/, "") } : { kind: "disabled" };
  } catch {
    return { kind: "disabled" };
  }
}
