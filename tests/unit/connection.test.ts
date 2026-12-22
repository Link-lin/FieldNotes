import { describe, expect, it, vi } from "vitest";
import { createConnection, TIMEOUT } from "@/lib/connection";

function setup(browserOnline = true) {
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let id = 0;
  const env = {
    fetch: vi.fn<(input: string, init?: RequestInit) => Promise<Response>>(),
    setTimeout: (fn: () => void, ms: number) => (timers.set(++id, { fn, ms }), id),
    clearTimeout: (t: unknown) => void timers.delete(t as number),
    visible: () => true,
    browserOnline: () => browserOnline,
  };
  const connection = createConnection(env);
  const fire = async (ms: number) => {
    for (const [key, t] of [...timers])
      if (t.ms === ms) {
        timers.delete(key);
        t.fn();
      }
    await new Promise((r) => setImmediate(r));
  };
  return { connection, env, timers, fire, setBrowser: (v: boolean) => (browserOnline = v) };
}

const hang = (_: string, init?: RequestInit) =>
  new Promise<Response>((_resolve, reject) =>
    init!.signal!.addEventListener("abort", () => reject(new Error("aborted"))),
  );

describe("connection (TRIP-13)", () => {
  it("goes offline when a request fails and online on any answer, an error status included", async () => {
    const { connection, env } = setup();
    const seen = vi.fn();
    connection.subscribe(seen);
    env.fetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await expect(connection.request("/x")).rejects.toThrow();
    expect(connection.isOnline()).toBe(false);
    env.fetch.mockResolvedValueOnce(new Response("", { status: 500 }));
    await connection.request("/x");
    expect(connection.isOnline()).toBe(true);
    expect(seen).toHaveBeenCalledTimes(2);
  });

  it("goes offline when nothing answers in time, 8 s for a save and 5 s for a check", async () => {
    const { connection, env, fire, timers } = setup();
    env.fetch.mockImplementation(hang);
    const save = connection.request("/x").catch(() => "gave up");
    expect([...timers.values()].map((t) => t.ms)).toContain(TIMEOUT.save);
    await fire(TIMEOUT.save);
    expect(await save).toBe("gave up");
    expect(connection.isOnline()).toBe(false);
    void connection.check();
    expect([...timers.values()].map((t) => t.ms)).toContain(TIMEOUT.check);
  });

  it("limits the whole answer, not only its first bytes", async () => {
    const { connection, env, fire } = setup();
    env.fetch.mockImplementation(async (_, init) => {
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([123]));
          init!.signal!.addEventListener("abort", () => controller.error(new Error("aborted")));
        },
      });
      return new Response(body, { status: 200 });
    });
    const reply = connection.request("/x").then(
      () => "answered",
      () => "gave up",
    );
    await new Promise((r) => setImmediate(r));
    await fire(TIMEOUT.save);
    expect(await reply).toBe("gave up");
    expect(connection.isOnline()).toBe(false);
  });

  it("stays out of the browser's HTTP cache unless the caller asks for it", async () => {
    const { connection, env } = setup();
    env.fetch.mockImplementation(async () => new Response("ok"));
    await connection.request("/trips/1", { credentials: "same-origin" });
    await connection.request("/_next/static/a.js", { cache: "default" });
    await connection.check();
    expect(env.fetch.mock.calls.map(([, init]) => init!.cache)).toEqual(["no-store", "default", "no-store"]);
  });

  it("is not moved by a request its caller gave up on", async () => {
    const { connection, env } = setup();
    env.fetch.mockImplementation(hang);
    const stop = new AbortController();
    const request = connection.request("/x", { signal: stop.signal }, null).catch(() => "stopped");
    stop.abort();
    env.fetch.mock.calls[0]![1]!.signal!.dispatchEvent(new Event("abort"));
    await request;
    expect(connection.isOnline()).toBe(true);
  });

  it("believes the browser at once when it has no network, and checks before believing it has one", async () => {
    const { connection, env, setBrowser } = setup();
    setBrowser(false);
    connection.browserChanged();
    expect(connection.isOnline()).toBe(false);
    setBrowser(true);
    env.fetch.mockRejectedValueOnce(new TypeError("captive portal"));
    connection.browserChanged();
    await new Promise((r) => setImmediate(r));
    expect(connection.isOnline()).toBe(false);
  });

  it("probes while offline only when no page is polling", async () => {
    const { connection, env, fire, timers } = setup();
    const release = connection.claimPolling();
    env.fetch.mockRejectedValue(new TypeError("down"));
    await connection.request("/x").catch(() => {});
    expect([...timers.values()].map((t) => t.ms)).not.toContain(3000);
    release();
    env.fetch.mockResolvedValue(new Response("ok"));
    await fire(3000);
    expect(connection.isOnline()).toBe(true);
    expect(env.fetch).toHaveBeenLastCalledWith("/api/health", expect.anything());
  });
});
