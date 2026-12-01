import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createThemeSaver,
  reconcileObservedTheme,
  shouldKeepThemeLock,
} from "@/components/layout/ThemeProvider/theme-save";
import type { Theme } from "@/shared/theme";

type PendingRequest = {
  theme: Theme;
  ok: () => void;
  failStatus: (status?: number) => void;
  failNetwork: () => void;
};

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("createThemeSaver (THEME-3 serialization)", () => {
  let pending: PendingRequest[];
  let savedHistory: Theme[];
  let serverTheme: Theme | null;
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    pending = [];
    savedHistory = [];
    serverTheme = null;
    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      expect(input).toBe("/api/account/theme");
      expect(init?.method).toBe("PATCH");
      const { theme } = JSON.parse(String(init?.body)) as { theme: Theme };
      return new Promise<Response>((resolve, reject) => {
        pending.push({
          theme,
          ok: () => {
            serverTheme = theme;
            savedHistory.push(theme);
            resolve(
              new Response(JSON.stringify({ theme }), {
                status: 200,
                headers: { "content-type": "application/json" },
              }),
            );
          },
          failStatus: (status = 500) => {
            resolve(
              new Response(JSON.stringify({ error: { code: "error", message: "Failed" } }), {
                status,
                headers: { "content-type": "application/json" },
              }),
            );
          },
          failNetwork: () => {
            reject(new TypeError("Network error"));
          },
        });
      });
    }) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  it("keeps at most one PATCH in flight, coalesces intermediate picks, and saves the last choice", async () => {
    const onError = vi.fn();
    const saver = createThemeSaver({ onError });

    saver.save("paper");
    saver.save("instrument");
    saver.save("archipelago");

    // Only the first PATCH is in flight; intermediate picks are coalesced.
    expect(pending).toHaveLength(1);
    expect(pending[0]!.theme).toBe("paper");

    pending[0]!.ok();
    await flush();

    // After the first settles, only the latest choice ("archipelago") is sent; "instrument" was skipped.
    expect(pending).toHaveLength(2);
    expect(pending[1]!.theme).toBe("archipelago");

    pending[1]!.ok();
    await flush();

    expect(pending).toHaveLength(2);
    expect(savedHistory).toEqual(["paper", "archipelago"]);
    expect(serverTheme).toBe("archipelago");
    expect(onError).not.toHaveBeenCalled();
  });

  it("shows no toast when a superseded save fails and still saves the latest choice", async () => {
    const onError = vi.fn();
    const saver = createThemeSaver({ onError });

    saver.save("paper");
    saver.save("archipelago");

    expect(pending).toHaveLength(1);
    pending[0]!.failNetwork();
    await flush();

    // Superseded failure must not trigger an error toast; the latest choice now runs.
    expect(onError).not.toHaveBeenCalled();
    expect(pending).toHaveLength(2);
    expect(pending[1]!.theme).toBe("archipelago");

    pending[1]!.ok();
    await flush();

    expect(serverTheme).toBe("archipelago");
    expect(onError).not.toHaveBeenCalled();
  });

  it("notifies onError only for the latest choice and lets Try again retry it", async () => {
    const errors: Array<{ theme: Theme; retry: () => void }> = [];
    const saver = createThemeSaver({
      onError: (theme, retry) => errors.push({ theme, retry }),
    });

    saver.save("archipelago");
    expect(pending).toHaveLength(1);
    pending[0]!.failStatus(500);
    await flush();

    expect(errors).toHaveLength(1);
    expect(errors[0]!.theme).toBe("archipelago");
    expect(serverTheme).toBeNull();

    errors[0]!.retry();
    expect(pending).toHaveLength(2);
    expect(pending[1]!.theme).toBe("archipelago");

    pending[1]!.ok();
    await flush();

    expect(serverTheme).toBe("archipelago");
    expect(errors).toHaveLength(1);
  });

  it("ignores a stale Try again callback after the user picks another theme", async () => {
    const errors: Array<{ theme: Theme; retry: () => void }> = [];
    const saver = createThemeSaver({
      onError: (theme, retry) => errors.push({ theme, retry }),
    });

    saver.save("paper");
    pending[0]!.failStatus(500);
    await flush();
    expect(errors).toHaveLength(1);

    saver.save("archipelago");
    pending[1]!.ok();
    await flush();
    expect(serverTheme).toBe("archipelago");

    // Clicking a stale Try again for "paper" must not overwrite "archipelago".
    errors[0]!.retry();
    await flush();
    expect(pending).toHaveLength(2);
    expect(serverTheme).toBe("archipelago");
  });

  it("skips a redundant PATCH when switching back to an in-flight theme that succeeds, but retries if it fails", async () => {
    const onError = vi.fn();
    const saver = createThemeSaver({ onError });

    saver.save("paper");
    saver.save("archipelago");
    saver.save("paper");
    pending[0]!.ok();
    await flush();

    expect(pending).toHaveLength(1);
    expect(serverTheme).toBe("paper");
    expect(onError).not.toHaveBeenCalled();

    // Now test the same sequence when the first PATCH fails: it must retry "paper" with no error toast.
    saver.save("instrument");
    saver.save("archipelago");
    saver.save("instrument");
    pending[1]!.failStatus(503);
    await flush();

    expect(onError).not.toHaveBeenCalled();
    expect(pending).toHaveLength(3);
    expect(pending[2]!.theme).toBe("instrument");

    pending[2]!.ok();
    await flush();

    expect(serverTheme).toBe("instrument");
    expect(onError).not.toHaveBeenCalled();
  });

  it("calls onSuccess only once the latest choice has been saved (including after retry or round-trip)", async () => {
    const onSuccess = vi.fn();
    const errors: Array<{ theme: Theme; retry: () => void }> = [];
    const saver = createThemeSaver({
      onSuccess,
      onError: (theme, retry) => errors.push({ theme, retry }),
    });

    // Save "paper", then supersede with "archipelago": onSuccess must not fire for "paper".
    saver.save("paper");
    saver.save("archipelago");
    pending[0]!.ok();
    await flush();
    expect(onSuccess).not.toHaveBeenCalled();

    // "archipelago" fails: still unsaved, so onSuccess must not fire until Try again succeeds.
    pending[1]!.failStatus(500);
    await flush();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(errors).toHaveLength(1);

    errors[0]!.retry();
    pending[2]!.ok();
    await flush();
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(onSuccess).toHaveBeenLastCalledWith("archipelago");

    // Round-trip while in flight ("paper" -> "instrument" -> "paper"): first PATCH covers it.
    saver.save("paper");
    saver.save("instrument");
    saver.save("paper");
    pending[3]!.ok();
    await flush();
    expect(onSuccess).toHaveBeenCalledTimes(2);
    expect(onSuccess).toHaveBeenLastCalledWith("paper");
  });
});

describe("reconcileObservedTheme & shouldKeepThemeLock (router.refresh protection)", () => {
  it("restores the user's chosen theme when router.refresh writes a stale server theme while locked", () => {
    expect(reconcileObservedTheme("paper", "archipelago", true)).toEqual({
      kind: "restore",
      theme: "archipelago",
    });
    expect(reconcileObservedTheme("archipelago", "archipelago", true)).toEqual({ kind: "noop" });
  });

  it("keeps the lock across a late stale router.refresh after PATCH succeeds, and releases once the server matches", () => {
    // Switched paper -> instrument (saved) -> archipelago (saved); an older refresh carrying "instrument" arrives late.
    let locked = true;
    const unsaved = false;
    locked = shouldKeepThemeLock("instrument", "archipelago", unsaved, locked);
    expect(locked).toBe(true);
    expect(reconcileObservedTheme("instrument", "archipelago", locked)).toEqual({
      kind: "restore",
      theme: "archipelago",
    });

    // A later refresh finally renders "archipelago": now the server matches the saved choice and the lock clears.
    locked = shouldKeepThemeLock("archipelago", "archipelago", unsaved, locked);
    expect(locked).toBe(false);
    expect(reconcileObservedTheme("paper", "archipelago", locked)).toEqual({
      kind: "adopt",
      theme: "paper",
    });
  });

  it("never releases the lock while a save is still pending or failed, even if serverTheme happens to match", () => {
    expect(shouldKeepThemeLock("paper", "paper", true, true)).toBe(true);
    expect(shouldKeepThemeLock("instrument", "paper", true, true)).toBe(true);
  });

  it("adopts external theme changes when not locked", () => {
    expect(reconcileObservedTheme("paper", "archipelago", false)).toEqual({
      kind: "adopt",
      theme: "paper",
    });
    expect(reconcileObservedTheme("invalid", "archipelago", false)).toEqual({ kind: "noop" });
    expect(reconcileObservedTheme("archipelago", "archipelago", false)).toEqual({ kind: "noop" });
  });
});
