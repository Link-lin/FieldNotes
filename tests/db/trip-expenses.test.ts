import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sql, type Kysely } from "kysely";
import * as m0023 from "../../db/migrations/0023_trip_expenses";
import type { Actor } from "@/server/auth/actor";
import { getDashboard } from "@/server/modules/dashboard/dashboard.service";
import { createItem, duplicateItem, updateItemBooking, updateItemFields } from "@/server/modules/items/items.service";
import { listActiveTripMembers } from "@/server/modules/trips/expenses.repository";
import { MAX_TRIP_EXPENSES, validatePaidByUserId } from "@/server/modules/trips/expenses.service";
import { createTrip, deleteTrip, getTripDetail } from "@/server/modules/trips/trips.service";
import type { TripExpenseDTO } from "@/shared/dto";
import { event, grant, makeActor, NOW, reset, testDb, tripInput } from "./helpers";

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

const postExpenseRoute = await import("@/app/api/trips/[tripId]/expenses/route");
const expenseItemRoute = await import("@/app/api/trips/[tripId]/expenses/[expenseId]/route");

const ORIGIN = "http://localhost:3000";

function jsonReq(method: string, path: string, body?: unknown, origin: string | null = ORIGIN): Request {
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(origin ? { origin } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const ctx = <T extends object>(p: T) => ({ params: Promise.resolve(p) });

async function tableExists(name: string): Promise<boolean> {
  const row = await sql<{ exists: boolean }>`
    select exists (
      select 1 from information_schema.tables where table_schema = 'public' and table_name = ${name}
    ) as exists
  `.execute(testDb());
  return row.rows[0]?.exists === true;
}

async function columnExists(table: string, column: string): Promise<boolean> {
  const row = await sql<{ exists: boolean }>`
    select exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = ${table} and column_name = ${column}
    ) as exists
  `.execute(testDb());
  return row.rows[0]?.exists === true;
}

describe("0023_trip_expenses migration, constraints, and FK behavior", () => {
  beforeEach(async () => {
    await reset();
  });

  it("enforces category/amount checks, cascade delete on trip, set null on User delete, and clean down/re-up", async () => {
    expect(await tableExists("trip_expenses")).toBe(true);
    expect(await columnExists("plan_items", "paid_by_user_id")).toBe(true);

    const owner = await makeActor("owner@example.com", "Owner");
    const editor = await makeActor("editor@example.com", "Editor");
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    await grant(trip.id, editor, "accepted", "editor");

    // Category check constraint
    await expect(
      sql`
        insert into trip_expenses (trip_id, title, category, amount, currency, expense_date)
        values (${trip.id}, 'Invalid cat', 'flights', 10.00, 'USD', '2026-11-15')
      `.execute(testDb()),
    ).rejects.toMatchObject({ code: "23514" });

    // Nonnegative amount check constraint
    await expect(
      sql`
        insert into trip_expenses (trip_id, title, category, amount, currency, expense_date)
        values (${trip.id}, 'Negative', 'other', -5.00, 'USD', '2026-11-15')
      `.execute(testDb()),
    ).rejects.toMatchObject({ code: "23514" });

    // Blank title, bad currency, bad date, notes > 500 chars check constraints
    await expect(
      sql`
        insert into trip_expenses (trip_id, title, category, amount, currency, expense_date)
        values (${trip.id}, '   ', 'other', 5.00, 'USD', '2026-11-15')
      `.execute(testDb()),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      sql`
        insert into trip_expenses (trip_id, title, category, amount, currency, expense_date)
        values (${trip.id}, 'Bad cur', 'other', 5.00, 'usd', '2026-11-15')
      `.execute(testDb()),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      sql`
        insert into trip_expenses (trip_id, title, category, amount, currency, expense_date)
        values (${trip.id}, 'Bad date', 'other', 5.00, 'USD', '2026-11-1')
      `.execute(testDb()),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      sql`
        insert into trip_expenses (trip_id, title, category, amount, currency, expense_date, notes)
        values (${trip.id}, 'Long notes', 'other', 5.00, 'USD', '2026-11-15', ${"a".repeat(501)})
      `.execute(testDb()),
    ).rejects.toMatchObject({ code: "23514" });

    // plan_items_paid_by_requires_paid check constraint
    const unpaidItem = await createItem(testDb(), owner, trip.id, event({ paidPrice: null }), NOW);
    await expect(
      sql`update plan_items set paid_by_user_id = ${editor.userId} where id = ${unpaidItem.id}`.execute(testDb()),
    ).rejects.toMatchObject({ code: "23514" });

    // ON DELETE SET NULL when paid_by_user_id user is deleted
    const paidItem = await createItem(
      testDb(),
      owner,
      trip.id,
      event({
        paidPrice: { amount: "50.00", currency: "USD", paidDate: "2026-11-15", paidByUserId: editor.userId },
      }),
      NOW,
    );
    await testDb()
      .insertInto("trip_expenses")
      .values({
        trip_id: trip.id,
        title: "Fuel",
        category: "transport",
        amount: "42.50",
        currency: "USD",
        expense_date: "2026-11-16",
        paid_by_user_id: editor.userId,
        notes: null,
      })
      .execute();

    await testDb().deleteFrom("User").where("id", "=", editor.userId).execute();

    const itemAfterUserDelete = await testDb()
      .selectFrom("plan_items")
      .select("paid_by_user_id")
      .where("id", "=", paidItem.id)
      .executeTakeFirstOrThrow();
    const expAfterUserDelete = await testDb()
      .selectFrom("trip_expenses")
      .select("paid_by_user_id")
      .where("trip_id", "=", trip.id)
      .executeTakeFirstOrThrow();
    expect(itemAfterUserDelete.paid_by_user_id).toBeNull();
    expect(expAfterUserDelete.paid_by_user_id).toBeNull();

    // ON DELETE CASCADE when trip is deleted
    const detail = await getTripDetail(testDb(), owner, trip.id, NOW);
    await deleteTrip(testDb(), owner, trip.id, detail.trip.version);
    const remaining = await testDb().selectFrom("trip_expenses").selectAll().execute();
    expect(remaining).toHaveLength(0);

    // Clean down() and re-up()
    const unknownDb = testDb() as unknown as Kysely<unknown>;
    await m0023.down(unknownDb);
    expect(await tableExists("trip_expenses")).toBe(false);
    expect(await columnExists("plan_items", "paid_by_user_id")).toBe(false);

    await m0023.up(unknownDb);
    expect(await tableExists("trip_expenses")).toBe(true);
    expect(await columnExists("plan_items", "paid_by_user_id")).toBe(true);
  });
});

describe("Standalone trip expenses & paidBy attribution API (M13)", () => {
  let owner: Actor;
  let editor: Actor;
  let viewer: Actor;
  let stranger: Actor;

  beforeEach(async () => {
    await reset();
    owner = await makeActor("owner@example.com", "Link");
    editor = await makeActor("editor@example.com", "Sam");
    viewer = await makeActor("viewer@example.com", "Pat");
    stranger = await makeActor("stranger@example.com", "Jordan");
    session.actor = owner;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("enforces role matrix, Origin check, no-store headers, cross-trip 404, and Dashboard RecordedSpending", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    const otherTrip = await createTrip(testDb(), owner, { ...tripInput, title: "Other trip" }, NOW);
    await grant(trip.id, editor, "accepted", "editor");
    await grant(trip.id, viewer, "accepted", "viewer");

    // Origin check -> 403
    const badOrigin = await postExpenseRoute.POST(
      jsonReq(
        "POST",
        `/api/trips/${trip.id}/expenses`,
        { title: "Fuel", category: "transport", amount: "40", currency: "USD", expenseDate: "2026-11-16" },
        "https://evil.example",
      ),
      ctx({ tripId: trip.id }),
    );
    expect(badOrigin.status).toBe(403);

    // Viewer -> 403
    session.actor = viewer;
    const viewerPost = await postExpenseRoute.POST(
      jsonReq("POST", `/api/trips/${trip.id}/expenses`, {
        title: "Fuel",
        category: "transport",
        amount: "40",
        currency: "USD",
        expenseDate: "2026-11-16",
      }),
      ctx({ tripId: trip.id }),
    );
    expect(viewerPost.status).toBe(403);

    // Stranger -> 404
    session.actor = stranger;
    const strangerPost = await postExpenseRoute.POST(
      jsonReq("POST", `/api/trips/${trip.id}/expenses`, {
        title: "Fuel",
        category: "transport",
        amount: "40",
        currency: "USD",
        expenseDate: "2026-11-16",
      }),
      ctx({ tripId: trip.id }),
    );
    expect(strangerPost.status).toBe(404);

    // Accepted editor creates expense -> 201, no-store, bumps trip version
    const v0 = (await getTripDetail(testDb(), owner, trip.id, NOW)).trip.version;
    session.actor = editor;
    const createdRes = await postExpenseRoute.POST(
      jsonReq("POST", `/api/trips/${trip.id}/expenses`, {
        title: "Groceries",
        category: "food",
        amount: "32.50",
        currency: "USD",
        expenseDate: "2026-11-16",
        paidByUserId: editor.userId,
        notes: "Snacks & water",
      }),
      ctx({ tripId: trip.id }),
    );
    expect(createdRes.status).toBe(201);
    expect(createdRes.headers.get("cache-control")).toBe("private, no-store");
    const created = (await createdRes.json()) as TripExpenseDTO;
    expect(created).toMatchObject({
      title: "Groceries",
      category: "food",
      amount: "32.5",
      currency: "USD",
      expenseDate: "2026-11-16",
      paidByUserId: editor.userId,
      notes: "Snacks & water",
    });

    const detail1 = await getTripDetail(testDb(), owner, trip.id, NOW);
    expect(detail1.trip.version).toBe(v0 + 1);
    expect(detail1.paidTotals).toEqual([{ currency: "USD", total: "32.5", paidCount: 1 }]);

    // Dashboard RecordedSpending includes live standalone expenses on owned trips
    const dash1 = await getDashboard(testDb(), owner, NOW);
    expect(dash1.recordedSpending).toEqual([
      { year: "2026", totals: [{ currency: "USD", total: "32.5", paidCount: 1 }] },
    ]);

    // Cross-trip PATCH/DELETE -> 404
    session.actor = owner;
    const crossPatch = await expenseItemRoute.PATCH(
      jsonReq("PATCH", `/api/trips/${otherTrip.id}/expenses/${created.id}`, { title: "Hijack" }),
      ctx({ tripId: otherTrip.id, expenseId: created.id }),
    );
    expect(crossPatch.status).toBe(404);

    // Owner updates expense -> 200
    const patchRes = await expenseItemRoute.PATCH(
      jsonReq("PATCH", `/api/trips/${trip.id}/expenses/${created.id}`, {
        amount: "45.00",
        paidByUserId: owner.userId,
      }),
      ctx({ tripId: trip.id, expenseId: created.id }),
    );
    expect(patchRes.status).toBe(200);
    const updated = (await patchRes.json()) as TripExpenseDTO;
    expect(updated.amount).toBe("45");
    expect(updated.paidByUserId).toBe(owner.userId);

    // Viewer cannot PATCH or DELETE -> 403
    session.actor = viewer;
    expect(
      (
        await expenseItemRoute.PATCH(
          jsonReq("PATCH", `/api/trips/${trip.id}/expenses/${created.id}`, { title: "Nope" }),
          ctx({ tripId: trip.id, expenseId: created.id }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await expenseItemRoute.DELETE(
          jsonReq("DELETE", `/api/trips/${trip.id}/expenses/${created.id}`),
          ctx({ tripId: trip.id, expenseId: created.id }),
        )
      ).status,
    ).toBe(403);

    // Editor deletes expense -> 204, removed from paidTotals and Dashboard RecordedSpending
    session.actor = editor;
    const delRes = await expenseItemRoute.DELETE(
      jsonReq("DELETE", `/api/trips/${trip.id}/expenses/${created.id}`),
      ctx({ tripId: trip.id, expenseId: created.id }),
    );
    expect(delRes.status).toBe(204);

    const detail2 = await getTripDetail(testDb(), owner, trip.id, NOW);
    expect(detail2.expenses).toHaveLength(0);
    expect(detail2.paidTotals).toEqual([]);
    const dash2 = await getDashboard(testDb(), owner, NOW);
    expect(dash2.recordedSpending).toEqual([]);
  });

  it("hides pending/link/revoked users from TripDetailDTO.members and rejects non-member paidByUserId with 422", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    const pendingUser = await makeActor("pending@example.com", "Pending");
    const revokedUser = await makeActor("revoked@example.com", "Revoked");
    await grant(trip.id, editor, "accepted", "editor");
    await grant(trip.id, pendingUser, "pending", "editor");
    await grant(trip.id, revokedUser, "revoked", "editor");
    // Link invitation (never accepted)
    await testDb()
      .insertInto("trip_viewers")
      .values({
        trip_id: trip.id,
        label: "Secret WeChat friend",
        role: "editor",
        status: "pending",
        invitation_token_hash: Buffer.from(randomUUID()),
        expires_at: new Date(Date.now() + 864e5),
      })
      .execute();

    const members = await listActiveTripMembers(testDb(), trip.id);
    expect(members.map((m) => m.id).sort()).toEqual([owner.userId, editor.userId].sort());
    expect(JSON.stringify(members)).not.toContain("Secret WeChat friend");
    expect(JSON.stringify(members)).not.toContain("Pending");
    expect(JSON.stringify(members)).not.toContain("Revoked");

    // Non-member, pending, revoked, or random UUID paidByUserId -> 422 on expenses & items
    for (const badId of [stranger.userId, pendingUser.userId, revokedUser.userId, randomUUID()]) {
      session.actor = owner;
      const res = await postExpenseRoute.POST(
        jsonReq("POST", `/api/trips/${trip.id}/expenses`, {
          title: "Bad payer",
          category: "other",
          amount: "10",
          currency: "USD",
          expenseDate: "2026-11-16",
          paidByUserId: badId,
        }),
        ctx({ tripId: trip.id }),
      );
      expect(res.status).toBe(422);

      await expect(
        createItem(
          testDb(),
          owner,
          trip.id,
          event({
            paidPrice: { amount: "10", currency: "USD", paidDate: "2026-11-16", paidByUserId: badId },
          }),
          NOW,
        ),
      ).rejects.toMatchObject({ status: 422 });
    }
  });

  it("persists paidByUserId via items & quick-confirm, clears paid_by_user_id when paidPrice cleared, and strips it on duplicate", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    await grant(trip.id, editor, "accepted", "editor");

    // 1. Booking quick-confirm records paidPrice with paidByUserId
    const item = await createItem(
      testDb(),
      owner,
      trip.id,
      event({
        bookingStatus: "needs_booking",
        plannedPrice: { amount: "120.00", currency: "USD", label: "quote" },
      }),
      NOW,
    );
    const booked = await updateItemBooking(
      testDb(),
      editor,
      trip.id,
      item.id,
      {
        bookingStatus: "booked",
        bookingDueDate: null,
        expectedVersion: item.version,
        recordPaid: true,
        paidByUserId: editor.userId,
      },
      NOW,
    );
    expect(booked.paidPrice).toEqual({
      amount: "120",
      currency: "USD",
      paidDate: "2026-09-26",
      paidByUserId: editor.userId,
    });

    // 2. duplicateItem strips paidPrice and paid_by_user_id
    const dup = await duplicateItem(testDb(), owner, trip.id, booked.id, booked.version, NOW);
    expect(dup.paidPrice).toBeNull();
    const dupRow = await testDb()
      .selectFrom("plan_items")
      .select("paid_by_user_id")
      .where("id", "=", dup.id)
      .executeTakeFirstOrThrow();
    expect(dupRow.paid_by_user_id).toBeNull();

    // 3. Clearing paidPrice to null clears paid_by_user_id in DB
    const cleared = await updateItemFields(
      testDb(),
      owner,
      trip.id,
      booked.id,
      {
        changes: { paidPrice: null },
        base: { paidPrice: booked.paidPrice },
      },
      NOW,
    );
    expect(cleared.paidPrice).toBeNull();
    const clearedRow = await testDb()
      .selectFrom("plan_items")
      .select("paid_by_user_id")
      .where("id", "=", booked.id)
      .executeTakeFirstOrThrow();
    expect(clearedRow.paid_by_user_id).toBeNull();
  });

  it("never leaks raw email for blank-name users and excludes non-allowlisted creators from members & attribution", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    const blankNameEditor = await makeActor("secret-personal-email@example.com", "   ");
    await grant(trip.id, blankNameEditor, "accepted", "editor");

    const detail = await getTripDetail(testDb(), owner, trip.id, NOW);
    expect(detail.members).toEqual([
      { id: owner.userId, name: "Link", role: "owner" },
      { id: blankNameEditor.userId, name: "Member", role: "editor" },
    ]);
    expect(JSON.stringify(detail.members)).not.toContain("secret-personal-email@example.com");

    // Remove creator from TRIP_OWNER_EMAILS -> excluded from members and rejected (422) by validatePaidByUserId
    vi.stubEnv("TRIP_OWNER_EMAILS", "second-owner@example.com");
    const membersAfterAllowlistRemoval = await listActiveTripMembers(testDb(), trip.id);
    expect(membersAfterAllowlistRemoval).toEqual([{ id: blankNameEditor.userId, name: "Member", role: "editor" }]);
    await expect(validatePaidByUserId(testDb(), trip.id, owner.userId)).rejects.toMatchObject({ status: 422 });
  });

  it("preserves unchanged historical paidByUserId after collaborator revocation while rejecting new assignments with 422", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    await grant(trip.id, editor, "accepted", "editor");

    const paidItem = await createItem(
      testDb(),
      owner,
      trip.id,
      event({
        title: "JR Pass",
        paidPrice: { amount: "300.00", currency: "USD", paidDate: "2026-11-10", paidByUserId: editor.userId },
      }),
      NOW,
    );
    const expRes = await postExpenseRoute.POST(
      jsonReq("POST", `/api/trips/${trip.id}/expenses`, {
        title: "ICOCA deposit",
        category: "transport",
        amount: "20.00",
        currency: "USD",
        expenseDate: "2026-11-15",
        paidByUserId: editor.userId,
      }),
      ctx({ tripId: trip.id }),
    );
    expect(expRes.status).toBe(201);
    const expense = (await expRes.json()) as TripExpenseDTO;

    // Revoke collaborator
    await testDb()
      .updateTable("trip_viewers")
      .set({ status: "revoked", revoked_at: new Date(), invitation_token_hash: null })
      .where("trip_id", "=", trip.id)
      .where("viewer_user_id", "=", editor.userId)
      .execute();

    // Editing unrelated fields on the item (including sending the unchanged paidPrice) succeeds and preserves paidByUserId
    const editedItem = await updateItemFields(
      testDb(),
      owner,
      trip.id,
      paidItem.id,
      {
        changes: { title: "JR Pass (7-day)", paidPrice: paidItem.paidPrice },
        base: { title: paidItem.title, paidPrice: paidItem.paidPrice },
      },
      NOW,
    );
    expect(editedItem.title).toBe("JR Pass (7-day)");
    expect(editedItem.paidPrice?.paidByUserId).toBe(editor.userId);

    // Editing unrelated fields on the standalone expense succeeds and preserves paidByUserId
    session.actor = owner;
    const patchedExpRes = await expenseItemRoute.PATCH(
      jsonReq("PATCH", `/api/trips/${trip.id}/expenses/${expense.id}`, {
        title: "ICOCA card + deposit",
        amount: "25.00",
        paidByUserId: editor.userId,
      }),
      ctx({ tripId: trip.id, expenseId: expense.id }),
    );
    expect(patchedExpRes.status).toBe(200);
    const patchedExp = (await patchedExpRes.json()) as TripExpenseDTO;
    expect(patchedExp.title).toBe("ICOCA card + deposit");
    expect(patchedExp.amount).toBe("25");
    expect(patchedExp.paidByUserId).toBe(editor.userId);

    // Assigning a NEW expense to the revoked user fails with 422
    const badNewExpRes = await postExpenseRoute.POST(
      jsonReq("POST", `/api/trips/${trip.id}/expenses`, {
        title: "New expense",
        category: "other",
        amount: "10.00",
        currency: "USD",
        expenseDate: "2026-11-16",
        paidByUserId: editor.userId,
      }),
      ctx({ tripId: trip.id }),
    );
    expect(badNewExpRes.status).toBe(422);

    // Reassigning an unassigned item to the revoked user fails with 422
    const otherItem = await createItem(
      testDb(),
      owner,
      trip.id,
      event({
        title: "Tea ceremony",
        paidPrice: { amount: "45.00", currency: "USD", paidDate: "2026-11-12", paidByUserId: null },
      }),
      NOW,
    );
    await expect(
      updateItemFields(
        testDb(),
        owner,
        trip.id,
        otherItem.id,
        {
          changes: {
            paidPrice: { amount: "45", currency: "USD", paidDate: "2026-11-12", paidByUserId: editor.userId },
          },
          base: { paidPrice: otherItem.paidPrice },
        },
        NOW,
      ),
    ).rejects.toMatchObject({ status: 422 });
  });

  it("enforces MAX_TRIP_EXPENSES cap (409 expense_cap)", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    const rows = Array.from({ length: MAX_TRIP_EXPENSES }, (_, i) => ({
      trip_id: trip.id,
      title: `Expense ${i + 1}`,
      category: "other" as const,
      amount: "1.00",
      currency: "USD",
      expense_date: "2026-11-15",
      paid_by_user_id: null,
      notes: null,
    }));
    await testDb().insertInto("trip_expenses").values(rows).execute();

    session.actor = owner;
    const overCapRes = await postExpenseRoute.POST(
      jsonReq("POST", `/api/trips/${trip.id}/expenses`, {
        title: "One too many",
        category: "other",
        amount: "1.00",
        currency: "USD",
        expenseDate: "2026-11-15",
      }),
      ctx({ tripId: trip.id }),
    );
    expect(overCapRes.status).toBe(409);
    expect(await overCapRes.json()).toMatchObject({ error: { code: "expense_cap" } });
  });
});
