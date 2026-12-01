import { beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "kysely";
import type { Actor } from "@/server/auth/actor";
import { getAccountTheme } from "@/server/modules/account/account.service";
import { makeActor, makeActorWithoutEmail, reset, testDb } from "./helpers";

const session = vi.hoisted(() => ({ actor: null as Actor | null }));
vi.mock("@/server/auth/session", async () => {
  const { HttpError } = await import("@/server/core/http/errors");
  return {
    currentActor: async () => session.actor,
    requireActor: async () => {
      if (!session.actor) throw new HttpError(401, "unauthenticated", "Sign in to continue.");
      return session.actor;
    },
  };
});

const themeRoute = await import("@/app/api/account/theme/route");

const ORIGIN = "http://localhost:3000";
const patch = (body: unknown, origin: string | null = ORIGIN) =>
  new Request(`${ORIGIN}/api/account/theme`, {
    method: "PATCH",
    headers: { "content-type": "application/json", ...(origin ? { origin } : {}) },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

let owner: Actor, viewer: Actor, wechatOnly: Actor;

beforeEach(async () => {
  await reset();
  owner = await makeActor("owner@example.com", "Link");
  viewer = await makeActor("viewer@example.com", "Sam");
  wechatOnly = await makeActorWithoutEmail("Mei");
  session.actor = null;
});

describe("User.theme migration and constraints (THEME-1)", () => {
  it("defaults new accounts to instrument and falls back to instrument for missing users", async () => {
    const row = await testDb().selectFrom("User").select("theme").where("id", "=", owner.userId).executeTakeFirst();
    expect(row?.theme).toBe("instrument");
    expect(await getAccountTheme(testDb(), owner.userId)).toBe("instrument");
    expect(await getAccountTheme(testDb(), "00000000-0000-4000-8000-000000000000")).toBe("instrument");
  });

  it("enforces the check constraint on User.theme", async () => {
    await expect(
      sql`update "User" set theme = 'dark' where id = ${owner.userId}::uuid`.execute(testDb()),
    ).rejects.toMatchObject({ code: "23514", constraint: "user_theme_valid" });
  });
});

describe("PATCH /api/account/theme (THEME-3)", () => {
  it("saves the theme for any signed-in account, is idempotent, and returns no-store", async () => {
    for (const actor of [owner, viewer, wechatOnly]) {
      session.actor = actor;
      for (const next of ["paper", "archipelago", "archipelago", "instrument"] as const) {
        const res = await themeRoute.PATCH(patch({ theme: next }));
        expect(res.status).toBe(200);
        expect(res.headers.get("cache-control")).toContain("no-store");
        expect(await res.json()).toEqual({ theme: next });
        expect(await getAccountTheme(testDb(), actor.userId)).toBe(next);
      }
    }
  });

  it("returns 422 validation_error for unsupported values or unknown keys without changing stored theme", async () => {
    session.actor = owner;
    expect((await themeRoute.PATCH(patch({ theme: "paper" }))).status).toBe(200);

    for (const bad of [{ theme: "dark" }, { theme: "Paper" }, {}, { theme: "instrument", extra: true }]) {
      const res = await themeRoute.PATCH(patch(bad));
      expect(res.status).toBe(422);
      expect(res.headers.get("cache-control")).toContain("no-store");
      expect((await res.json()).error.code).toBe("validation_error");
    }
    expect((await themeRoute.PATCH(patch("{not-json"))).status).toBe(400);
    expect(await getAccountTheme(testDb(), owner.userId)).toBe("paper");
  });

  it("enforces Origin (403) and session (401) matching the other account routes", async () => {
    // Origin is checked before auth, even when signed out.
    expect((await themeRoute.PATCH(patch({ theme: "paper" }, null))).status).toBe(403);
    expect((await themeRoute.PATCH(patch({ theme: "paper" }, "https://evil.example"))).status).toBe(403);

    // Valid origin without a session is 401.
    const unauth = await themeRoute.PATCH(patch({ theme: "paper" }));
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("cache-control")).toContain("no-store");

    // Signed in with missing or wrong origin is still 403.
    session.actor = owner;
    expect((await themeRoute.PATCH(patch({ theme: "paper" }, null))).status).toBe(403);
    expect((await themeRoute.PATCH(patch({ theme: "paper" }, "https://evil.example"))).status).toBe(403);
    expect(await getAccountTheme(testDb(), owner.userId)).toBe("instrument");
  });

  it("updates only the signed-in caller's row and cannot change another user's theme", async () => {
    session.actor = viewer;
    expect((await themeRoute.PATCH(patch({ theme: "archipelago" }))).status).toBe(200);

    // Attempting to pass another user's id is rejected by strict validation.
    expect((await themeRoute.PATCH(patch({ theme: "paper", userId: owner.userId }))).status).toBe(422);

    expect(await getAccountTheme(testDb(), viewer.userId)).toBe("archipelago");
    expect(await getAccountTheme(testDb(), owner.userId)).toBe("instrument");
    expect(await getAccountTheme(testDb(), wechatOnly.userId)).toBe("instrument");
  });
});
