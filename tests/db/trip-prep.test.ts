import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { sql, type Kysely } from "kysely";
import * as m0018 from "../../db/migrations/0018_trip_prep";
import * as m0019 from "../../db/migrations/0019_idea_stars";
import * as m0023 from "../../db/migrations/0023_trip_expenses";
import type { Actor } from "@/server/auth/actor";
import type { MailMessage } from "@/server/core/mail";
import { getDashboard } from "@/server/modules/dashboard/dashboard.service";
import { encryptToken } from "@/server/modules/gmail/crypto";
import { upsertGmailConnection } from "@/server/modules/gmail/gmail.repository";
import { createItem, duplicateItem, updateItemFields } from "@/server/modules/items/items.service";
import { runBookingReminderSweep } from "@/server/modules/reminders/reminders.service";
import { createTrip, deleteTrip, getTripDetail } from "@/server/modules/trips/trips.service";
import type { ChecklistItemDTO, PlanItemDTO, TripIdeaDTO } from "@/shared/dto";
import { event, grant, makeActor, makeActorWithoutEmail, NOW, reset, testDb, tripInput } from "./helpers";

const session = vi.hoisted(() => ({ actor: null as Actor | null }));
vi.mock("@/server/auth/session", async () => {
  const { HttpError } = await import("@/server/core/http/errors");
  return {
    requireActor: async () => {
      if (!session.actor) throw new HttpError(401, "unauthenticated", "Sign in to continue.");
      return session.actor;
    },
  };
});

import * as checklistRoute from "@/app/api/trips/[tripId]/checklist/route";
import * as checklistItemRoute from "@/app/api/trips/[tripId]/checklist/[itemId]/route";
import * as ideasRoute from "@/app/api/trips/[tripId]/ideas/route";
import * as ideaItemRoute from "@/app/api/trips/[tripId]/ideas/[ideaId]/route";
import * as ideaPromoteRoute from "@/app/api/trips/[tripId]/ideas/[ideaId]/promote/route";
import * as preferencesRoute from "@/app/api/account/preferences/route";
import * as remindersRunRoute from "@/app/api/internal/reminders/run/route";
import * as chatRoute from "@/app/api/trips/[tripId]/chat/route";
import * as applyProposalRoute from "@/app/api/trips/[tripId]/proposals/[proposalId]/apply/route";
import type { ApplyProposalResponse, TripProposalDTO } from "@/shared/ai-chat";

const ORIGIN = "http://localhost:3000";

function req(method: string, path: string, body?: unknown, extraHeaders: Record<string, string> = {}) {
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers: {
      ...(method !== "GET" ? { origin: ORIGIN } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...extraHeaders,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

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

async function readSseEvents(res: Response): Promise<Array<{ type: string; [k: string]: unknown }>> {
  const text = await res.text();
  const events: Array<{ type: string; [k: string]: unknown }> = [];
  for (const block of text.split("\n\n")) {
    const dataLine = block
      .split("\n")
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trim())
      .join("\n");
    if (dataLine) events.push(JSON.parse(dataLine) as { type: string; [k: string]: unknown });
  }
  return events;
}

function responsesToolCall(callId: string, name: string, args: unknown): string {
  return [
    `event: response.output_item.added\ndata: ${JSON.stringify({ type: "response.output_item.added", item: { type: "function_call", call_id: callId, name } })}`,
    `event: response.output_item.done\ndata: ${JSON.stringify({ type: "response.output_item.done", item: { type: "function_call", call_id: callId, name, arguments: JSON.stringify(args) } })}`,
    `event: response.completed\ndata: ${JSON.stringify({ type: "response.completed" })}`,
    "",
  ].join("\n\n");
}

function responsesText(text: string): string {
  return [
    `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: text })}`,
    `event: response.completed\ndata: ${JSON.stringify({ type: "response.completed" })}`,
    "",
  ].join("\n\n");
}

describe("0018_trip_prep migration, constraints, and cascades", () => {
  beforeEach(async () => {
    await reset();
  });

  it("enforces check constraints, cascades on trip/user/item deletion, and cleanly runs down() and up()", async () => {
    const owner = await makeActor("owner@example.com", "Link");
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    const item = await createItem(testDb(), owner, trip.id, event(), NOW);

    // Checklist category and source checks
    await expect(
      sql`insert into trip_checklist_items (trip_id, category, label) values (${trip.id}, 'invalid_cat', 'Pass')`.execute(
        testDb(),
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      sql`insert into trip_checklist_items (trip_id, category, label, source) values (${trip.id}, 'other', 'Pass', 'bot')`.execute(
        testDb(),
      ),
    ).rejects.toMatchObject({ code: "23514" });

    // Ideas type (no flight) & paired/nonneg estimated price checks
    await expect(
      sql`insert into trip_ideas (trip_id, type, title) values (${trip.id}, 'flight', 'No flight ideas')`.execute(
        testDb(),
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      sql`insert into trip_ideas (trip_id, type, title, estimated_amount) values (${trip.id}, 'meal', 'Ramen', 15.00)`.execute(
        testDb(),
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      sql`insert into trip_ideas (trip_id, type, title, estimated_amount, estimated_currency) values (${trip.id}, 'meal', 'Ramen', -5.00, 'USD')`.execute(
        testDb(),
      ),
    ).rejects.toMatchObject({ code: "23514" });

    // plan_items paid_* paired & nonneg & confirmation_ref length checks
    await expect(
      sql`update plan_items set paid_amount = 100.00, paid_currency = 'USD', paid_date = null where id = ${item.id}`.execute(
        testDb(),
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      sql`update plan_items set paid_amount = -1.00, paid_currency = 'USD', paid_date = '2026-09-10' where id = ${item.id}`.execute(
        testDb(),
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      sql`update plan_items set confirmation_ref = ${"X".repeat(81)} where id = ${item.id}`.execute(testDb()),
    ).rejects.toMatchObject({ code: "23514" });

    // User reminder_lead_days check
    await expect(
      sql`update "User" set reminder_lead_days = 5 where id = ${owner.userId}`.execute(testDb()),
    ).rejects.toMatchObject({ code: "23514" });

    // booking_reminder_log kind check & unique index
    await expect(
      sql`insert into booking_reminder_log (user_id, item_id, due_date, kind) values (${owner.userId}, ${item.id}, '2026-10-01', 'invalid')`.execute(
        testDb(),
      ),
    ).rejects.toMatchObject({ code: "23514" });

    await sql`insert into booking_reminder_log (user_id, item_id, due_date, kind) values (${owner.userId}, ${item.id}, '2026-10-01', 'upcoming')`.execute(
      testDb(),
    );
    await expect(
      sql`insert into booking_reminder_log (user_id, item_id, due_date, kind) values (${owner.userId}, ${item.id}, '2026-10-01', 'upcoming')`.execute(
        testDb(),
      ),
    ).rejects.toMatchObject({ code: "23505" });

    // Insert checklist + idea and verify cascade delete on trip delete
    await sql`insert into trip_checklist_items (trip_id, category, label) values (${trip.id}, 'documents', 'Passport')`.execute(
      testDb(),
    );
    await sql`insert into trip_ideas (trip_id, type, title) values (${trip.id}, 'activity', 'Arashiyama')`.execute(
      testDb(),
    );
    const detail = await getTripDetail(testDb(), owner, trip.id, NOW);
    await deleteTrip(testDb(), owner, trip.id, detail.trip.version);

    const remainingChecklist = await testDb().selectFrom("trip_checklist_items").selectAll().execute();
    const remainingIdeas = await testDb().selectFrom("trip_ideas").selectAll().execute();
    const remainingLogs = await testDb().selectFrom("booking_reminder_log").selectAll().execute();
    expect(remainingChecklist).toHaveLength(0);
    expect(remainingIdeas).toHaveLength(0);
    expect(remainingLogs).toHaveLength(0);

    // Clean down() and re-up() (step down dependent 0023_trip_expenses and 0019_idea_stars first, then restore all)
    const unknownDb = testDb() as unknown as Kysely<unknown>;
    await m0023.down(unknownDb);
    await m0019.down(unknownDb);
    await m0018.down(unknownDb);
    expect(await tableExists("trip_checklist_items")).toBe(false);
    expect(await tableExists("trip_ideas")).toBe(false);
    expect(await tableExists("booking_reminder_log")).toBe(false);
    expect(await columnExists("plan_items", "paid_amount")).toBe(false);
    expect(await columnExists("plan_items", "confirmation_ref")).toBe(false);
    expect(await columnExists("User", "booking_reminders_enabled")).toBe(false);

    await m0018.up(unknownDb);
    await m0019.up(unknownDb);
    await m0023.up(unknownDb);
    expect(await tableExists("trip_checklist_items")).toBe(true);
    expect(await tableExists("trip_ideas")).toBe(true);
    expect(await tableExists("booking_reminder_log")).toBe(true);
    expect(await columnExists("plan_items", "paid_amount")).toBe(true);
    expect(await columnExists("plan_items", "confirmation_ref")).toBe(true);
    expect(await columnExists("User", "booking_reminders_enabled")).toBe(true);
  });
});

describe("Checklist & Ideas routes (PREP-1..2, IDEA-1..2)", () => {
  let owner: Actor;
  let editor: Actor;
  let viewer: Actor;
  let stranger: Actor;

  beforeEach(async () => {
    await reset();
    owner = await makeActor("owner@example.com", "Link");
    editor = await makeActor("editor@example.com", "Alex");
    viewer = await makeActor("viewer@example.com", "Sam");
    stranger = await makeActor("stranger@example.com", "Pat");
    session.actor = owner;
  });

  it("enforces role matrix, cross-trip 404, trip version bumps, batch creation, and 200-item cap for checklist", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    const otherTrip = await createTrip(testDb(), owner, { ...tripInput, title: "Other" }, NOW);
    await grant(trip.id, editor, "accepted", "editor");
    await grant(trip.id, viewer, "accepted", "viewer");

    // Viewer denied (403)
    session.actor = viewer;
    const viewerRes = await checklistRoute.POST(req("POST", `/api/trips/${trip.id}/checklist`, { label: "Passport" }), {
      params: Promise.resolve({ tripId: trip.id }),
    });
    expect(viewerRes.status).toBe(403);
    expect(viewerRes.headers.get("cache-control")).toBe("private, no-store");

    // Stranger gets 404
    session.actor = stranger;
    const strangerRes = await checklistRoute.POST(
      req("POST", `/api/trips/${trip.id}/checklist`, { label: "Passport" }),
      { params: Promise.resolve({ tripId: trip.id }) },
    );
    expect(strangerRes.status).toBe(404);

    // Editor creates single item + batch
    session.actor = editor;
    const vBefore = (await getTripDetail(testDb(), owner, trip.id, NOW)).trip.version;
    const singleRes = await checklistRoute.POST(
      req("POST", `/api/trips/${trip.id}/checklist`, {
        label: "Passport",
        category: "documents",
        note: "Check expiry",
      }),
      { params: Promise.resolve({ tripId: trip.id }) },
    );
    expect(singleRes.status).toBe(201);
    const singleBody = (await singleRes.json()) as { items: ChecklistItemDTO[] };
    expect(singleBody.items).toHaveLength(1);
    const itemId = singleBody.items[0]!.id;

    const batchRes = await checklistRoute.POST(
      req("POST", `/api/trips/${trip.id}/checklist`, {
        items: [
          { label: "USB-C charger", category: "tech" },
          { label: "Rain shell", category: "clothing" },
        ],
      }),
      { params: Promise.resolve({ tripId: trip.id }) },
    );
    expect(batchRes.status).toBe(201);
    expect(((await batchRes.json()) as { items: ChecklistItemDTO[] }).items).toHaveLength(2);

    // Toggle packed and edit label
    const patchRes = await checklistItemRoute.PATCH(
      req("PATCH", `/api/trips/${trip.id}/checklist/${itemId}`, { packed: true, note: "Renewed" }),
      { params: Promise.resolve({ tripId: trip.id, itemId }) },
    );
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as ChecklistItemDTO;
    expect(patched.packed).toBe(true);
    expect(patched.note).toBe("Renewed");

    // Cross-trip PATCH/DELETE returns 404
    session.actor = owner;
    const crossPatch = await checklistItemRoute.PATCH(
      req("PATCH", `/api/trips/${otherTrip.id}/checklist/${itemId}`, { packed: false }),
      { params: Promise.resolve({ tripId: otherTrip.id, itemId }) },
    );
    expect(crossPatch.status).toBe(404);
    const crossDel = await checklistItemRoute.DELETE(req("DELETE", `/api/trips/${otherTrip.id}/checklist/${itemId}`), {
      params: Promise.resolve({ tripId: otherTrip.id, itemId }),
    });
    expect(crossDel.status).toBe(404);

    // Delete works on owning trip and bumps trips.version
    const delRes = await checklistItemRoute.DELETE(req("DELETE", `/api/trips/${trip.id}/checklist/${itemId}`), {
      params: Promise.resolve({ tripId: trip.id, itemId }),
    });
    expect(delRes.status).toBe(204);

    const detail = await getTripDetail(testDb(), viewer, trip.id, NOW);
    expect(detail.trip.version).toBeGreaterThan(vBefore);
    expect(detail.checklist).toHaveLength(2);

    // Cap enforcement at 200 (currently 2 exist -> insert 198 -> next fails with 422)
    await testDb()
      .insertInto("trip_checklist_items")
      .values(
        Array.from({ length: 198 }, (_, i) => ({
          trip_id: trip.id,
          category: "other" as const,
          label: `Fill ${i}`,
          note: null,
          packed: false,
          source: "manual" as const,
          sort_order: i + 10,
        })),
      )
      .execute();

    const capRes = await checklistRoute.POST(req("POST", `/api/trips/${trip.id}/checklist`, { label: "Item 201" }), {
      params: Promise.resolve({ tripId: trip.id }),
    });
    expect(capRes.status).toBe(422);
  });

  it("supports Ideas CRUD, 100-idea cap, role/cross-trip isolation, and atomic promote with MAP-2 auto-pin", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    const otherTrip = await createTrip(testDb(), owner, { ...tripInput, title: "Other" }, NOW);
    await grant(trip.id, editor, "accepted", "editor");
    await grant(trip.id, viewer, "accepted", "viewer");

    // Viewer gets 403
    session.actor = viewer;
    const viewerRes = await ideasRoute.POST(req("POST", `/api/trips/${trip.id}/ideas`, { title: "Tea house" }), {
      params: Promise.resolve({ tripId: trip.id }),
    });
    expect(viewerRes.status).toBe(403);

    // Editor creates idea with estimatedPrice and link
    session.actor = editor;
    const createRes = await ideasRoute.POST(
      req("POST", `/api/trips/${trip.id}/ideas`, {
        type: "meal",
        title: "Kikunoi Kaiseki",
        location: "Higashiyama, Kyoto",
        notes: "Reserve counter seats",
        links: [{ label: "Website", url: "https://kikunoi.jp" }],
        estimatedPrice: { amount: "180.50", currency: "USD" },
      }),
      { params: Promise.resolve({ tripId: trip.id }) },
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as TripIdeaDTO;
    expect(created.estimatedPrice).toEqual({ amount: "180.5", currency: "USD" });

    // Ideas do not affect plannedTotals, paidTotals, or booking counts
    const detailBefore = await getTripDetail(testDb(), owner, trip.id, NOW);
    expect(detailBefore.ideas).toHaveLength(1);
    expect(detailBefore.plannedTotals).toEqual([]);
    expect(detailBefore.paidTotals).toEqual([]);

    // Patch idea
    const patchRes = await ideaItemRoute.PATCH(
      req("PATCH", `/api/trips/${trip.id}/ideas/${created.id}`, { title: "Kikunoi Honten" }),
      { params: Promise.resolve({ tripId: trip.id, ideaId: created.id }) },
    );
    expect(patchRes.status).toBe(200);
    expect(((await patchRes.json()) as TripIdeaDTO).title).toBe("Kikunoi Honten");

    // Cross-trip promote returns 404
    session.actor = owner;
    const crossPromote = await ideaPromoteRoute.POST(
      req("POST", `/api/trips/${otherTrip.id}/ideas/${created.id}/promote`, { localDate: "2026-11-16" }),
      { params: Promise.resolve({ tripId: otherTrip.id, ideaId: created.id }) },
    );
    expect(crossPromote.status).toBe(404);

    // Atomic promote creates live PlanItem and deletes idea
    const promoteRes = await ideaPromoteRoute.POST(
      req("POST", `/api/trips/${trip.id}/ideas/${created.id}/promote`, {
        localDate: "2026-11-16",
        localTime: "18:30",
        durationMinutes: 120,
        bookingStatus: "needs_booking",
      }),
      { params: Promise.resolve({ tripId: trip.id, ideaId: created.id }) },
    );
    expect(promoteRes.status).toBe(201);
    const promoted = (await promoteRes.json()) as { item: PlanItemDTO; deletedIdeaId: string };
    expect(promoted.deletedIdeaId).toBe(created.id);
    expect(promoted.item).toMatchObject({
      type: "meal",
      title: "Kikunoi Honten",
      location: "Higashiyama, Kyoto",
      notes: "Reserve counter seats",
      bookingStatus: "needs_booking",
      localDate: "2026-11-16",
      localTime: "18:30",
      durationMinutes: 120,
      source: "manual",
      plannedPrice: { amount: "180.5", currency: "USD", label: "estimate", source: "owner" },
    });

    const detailAfter = await getTripDetail(testDb(), owner, trip.id, NOW);
    expect(detailAfter.ideas).toHaveLength(0);
    expect(detailAfter.items).toHaveLength(1);
    expect(detailAfter.trip.version).toBeGreaterThan(detailBefore.trip.version);

    // 100-idea cap enforcement
    await testDb()
      .insertInto("trip_ideas")
      .values(
        Array.from({ length: 100 }, (_, i) => ({
          trip_id: trip.id,
          type: "activity" as const,
          title: `Idea ${i}`,
          location: null,
          notes: null,
          links: JSON.stringify([]),
          estimated_amount: null,
          estimated_currency: null,
          source: "manual" as const,
        })),
      )
      .execute();

    const capRes = await ideasRoute.POST(req("POST", `/api/trips/${trip.id}/ideas`, { title: "Idea 101" }), {
      params: Promise.resolve({ tripId: trip.id }),
    });
    expect(capRes.status).toBe(422);
  });
});

describe("Paid spend, confirmationRef, duplicateItem, and Dashboard recordedSpending (BUDGET-8..9)", () => {
  beforeEach(async () => {
    await reset();
  });

  it("tracks paidTotals, omits paid/confirmationRef on duplicate, and scopes recordedSpending to owned trips only", async () => {
    const owner = await makeActor("owner@example.com", "Link");
    const coOwner = await makeActor("second-owner@example.com", "Mina");
    const friend = await makeActor("friend@example.com", "Sam");

    const ownedTrip = await createTrip(testDb(), owner, tripInput, NOW);
    const coOwnedTrip = await createTrip(testDb(), coOwner, { ...tripInput, title: "Co-owned" }, NOW);
    const editorTrip = await createTrip(testDb(), coOwner, { ...tripInput, title: "Editor-only" }, NOW);
    const viewerTrip = await createTrip(testDb(), coOwner, { ...tripInput, title: "Viewer-only" }, NOW);

    await grant(coOwnedTrip.id, owner, "accepted", "owner");
    await grant(editorTrip.id, owner, "accepted", "editor");
    await grant(viewerTrip.id, owner, "accepted", "viewer");
    await grant(ownedTrip.id, friend, "accepted", "viewer");

    const hotel = await createItem(
      testDb(),
      owner,
      ownedTrip.id,
      event({
        type: "lodging",
        title: "Hotel Okura",
        bookingStatus: "booked",
        paidPrice: { amount: "400.10", currency: "USD", paidDate: "2026-08-15" },
        confirmationRef: "OKURA-99",
      }),
      NOW,
    );
    expect(hotel.paidPrice).toEqual({ amount: "400.1", currency: "USD", paidDate: "2026-08-15" });
    expect(hotel.confirmationRef).toBe("OKURA-99");

    // Field-level save updates paidPrice & confirmationRef
    const updated = await updateItemFields(
      testDb(),
      owner,
      ownedTrip.id,
      hotel.id,
      {
        changes: {
          paidPrice: { amount: "400.20", currency: "USD", paidDate: "2026-08-15" },
          confirmationRef: "OKURA-100",
        },
        base: {
          paidPrice: { amount: "400.1", currency: "USD", paidDate: "2026-08-15" },
          confirmationRef: "OKURA-99",
        },
      },
      NOW,
    );
    expect(updated.paidPrice?.amount).toBe("400.2");
    expect(updated.confirmationRef).toBe("OKURA-100");

    // Duplicate does NOT copy paidPrice or confirmationRef
    const copy = await duplicateItem(testDb(), owner, ownedTrip.id, hotel.id, updated.version, NOW);
    expect(copy.paidPrice).toBeNull();
    expect(copy.confirmationRef).toBeNull();
    expect(copy.bookingStatus).toBe("needs_booking");

    // Second paid item in JPY on owned trip (year 2025)
    await createItem(
      testDb(),
      owner,
      ownedTrip.id,
      event({
        title: "JR Pass",
        paidPrice: { amount: "50000", currency: "JPY", paidDate: "2025-12-20" },
      }),
      NOW,
    );
    // Paid item on co-owned trip (included for owner)
    await createItem(
      testDb(),
      coOwner,
      coOwnedTrip.id,
      event({
        title: "Co-owned Ferry",
        paidPrice: { amount: "99.80", currency: "USD", paidDate: "2026-09-01" },
      }),
      NOW,
    );
    // Paid items on editor-only and viewer-only trips (MUST be excluded for owner)
    await createItem(
      testDb(),
      coOwner,
      editorTrip.id,
      event({
        title: "Editor trip item",
        paidPrice: { amount: "777.00", currency: "USD", paidDate: "2026-09-02" },
      }),
      NOW,
    );
    await createItem(
      testDb(),
      coOwner,
      viewerTrip.id,
      event({
        title: "Viewer trip item",
        paidPrice: { amount: "888.00", currency: "EUR", paidDate: "2026-09-03" },
      }),
      NOW,
    );

    const detail = await getTripDetail(testDb(), owner, ownedTrip.id, NOW);
    expect(detail.paidTotals).toEqual([
      { currency: "JPY", total: "50000", paidCount: 1 },
      { currency: "USD", total: "400.2", paidCount: 1 },
    ]);

    // Dashboard recordedSpending for owner: 2026 USD (400.20 + 99.80 = 500) + 2025 JPY (50000)
    const ownerDash = await getDashboard(testDb(), owner, NOW);
    expect(ownerDash.recordedSpending).toEqual([
      { year: "2026", totals: [{ currency: "USD", total: "500", paidCount: 2 }] },
      { year: "2025", totals: [{ currency: "JPY", total: "50000", paidCount: 1 }] },
    ]);

    // Viewer has 0 owned trips -> empty recordedSpending
    const viewerDash = await getDashboard(testDb(), friend, NOW);
    expect(viewerDash.recordedSpending).toEqual([]);
  });
});

describe("GMAIL-6 & AI Prep/Ideas proposals end-to-end", () => {
  let aiServer: Server;
  let gmailServer: Server;
  let aiQueue: string[];
  let receivedAiBodies: Array<Record<string, unknown>>;
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(async () => {
    await reset();
    aiQueue = [];
    receivedAiBodies = [];

    for (const k of ["AI_BASE_URL", "AI_API_KEY", "AI_MODEL", "AI_API_MODE", "GMAIL_API_BASE_URL", "AUTH_SECRET"]) {
      savedEnv[k] = process.env[k];
    }

    aiServer = createServer(async (reqNode, resNode) => {
      const chunks: Buffer[] = [];
      for await (const c of reqNode) chunks.push(c as Buffer);
      receivedAiBodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
      const body = aiQueue.shift() ?? responsesText("Done.");
      resNode.writeHead(200, { "content-type": "text/event-stream" });
      resNode.end(body);
    });
    await new Promise<void>((resolve) => aiServer.listen(0, "127.0.0.1", resolve));
    const aiPort = (aiServer.address() as AddressInfo).port;

    gmailServer = createServer((reqNode, resNode) => {
      const url = new URL(reqNode.url ?? "/", "http://127.0.0.1");
      if (url.pathname.endsWith("/messages/msg_hotel_pdf")) {
        resNode.writeHead(200, { "content-type": "application/json" });
        resNode.end(
          JSON.stringify({
            id: "msg_hotel_pdf",
            payload: {
              mimeType: "multipart/mixed",
              headers: [
                { name: "Subject", value: "Your Hotel Okura Kyoto Confirmation" },
                { name: "From", value: "Hotel Okura <book@okura.jp>" },
                { name: "Date", value: "Mon, 14 Sep 2026 10:00:00 +0900" },
              ],
              parts: [
                {
                  mimeType: "text/plain",
                  body: {
                    data: Buffer.from("Confirmed! Ref OKURA-7788. Total USD 450.00.", "utf8").toString("base64url"),
                  },
                },
                {
                  mimeType: "application/pdf",
                  filename: "Okura_Receipt.pdf",
                  body: { attachmentId: "att-pdf-1", size: 41200 },
                },
              ],
            },
          }),
        );
        return;
      }
      resNode.writeHead(404);
      resNode.end();
    });
    await new Promise<void>((resolve) => gmailServer.listen(0, "127.0.0.1", resolve));
    const gmailPort = (gmailServer.address() as AddressInfo).port;

    process.env.AI_BASE_URL = `http://127.0.0.1:${aiPort}/v1`;
    process.env.AI_API_KEY = "test-key";
    process.env.AI_MODEL = "gpt-5.4";
    process.env.AI_API_MODE = "responses";
    process.env.GMAIL_API_BASE_URL = `http://127.0.0.1:${gmailPort}`;
    process.env.AUTH_SECRET = "test-auth-secret-32-bytes-minimum-len";
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => aiServer.close(() => resolve()));
    await new Promise<void>((resolve) => gmailServer.close(() => resolve()));
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("extracts PDF metadata from Gmail, attaches server-built Gmail link & confirmationRef, and applies cleanly", async () => {
    const owner = await makeActor("owner@example.com", "Link");
    session.actor = owner;
    const trip = await createTrip(testDb(), owner, tripInput, NOW);

    await upsertGmailConnection(testDb(), {
      userId: owner.userId,
      gmailEmail: "owner@gmail.com",
      accessTokenEnc: encryptToken("fake-access-token"),
      refreshTokenEnc: encryptToken("fake-refresh-token"),
      accessExpiresAt: new Date(Date.now() + 3600_000),
      connectedAt: NOW,
    });

    aiQueue.push(
      responsesToolCall("call_read", "read_gmail_message", { messageId: "msg_hotel_pdf" }),
      responsesToolCall("call_prop", "propose_changes", {
        summary: "Add confirmed Hotel Okura booking",
        ops: [
          {
            kind: "add_item",
            emailMessageId: "msg_hotel_pdf",
            verifiedBookingStatus: "booked",
            verifiedPriceLabel: "quote",
            confirmationRef: "OKURA-7788",
            item: {
              type: "lodging",
              title: "Hotel Okura Kyoto",
              location: "Kyoto",
              localDate: "2026-11-15",
              plannedPrice: { amount: "450", currency: "USD" },
              notes: "Confirmed stay (PDF Okura_Receipt.pdf attached in Gmail).",
            },
          },
        ],
      }),
      responsesText("Found your Hotel Okura booking and staged it for review."),
    );

    const res = await chatRoute.POST(req("POST", `/api/trips/${trip.id}/chat`, { message: "Scan my hotel email" }), {
      params: Promise.resolve({ tripId: trip.id }),
    });
    expect(res.status).toBe(200);
    const events = await readSseEvents(res);
    const propEvent = events.find((e) => e.type === "proposal");
    expect(propEvent).toBeDefined();
    const proposal = propEvent!.proposal as TripProposalDTO;
    const op = proposal.ops[0]!;
    expect(op.kind).toBe("add_item");
    if (op.kind === "add_item") {
      expect(op.emailEvidence?.pdfFilenames).toEqual(["Okura_Receipt.pdf"]);
      expect(op.emailVerifiedBooking?.confirmationRef).toBe("OKURA-7788");
      expect(op.item.links).toEqual([
        { label: "Confirmation email & PDF (Gmail)", url: "https://mail.google.com/mail/#all/msg_hotel_pdf" },
      ]);
    }

    // Verify pdfAttachments was wrapped inside <untrusted_email_content> in model input
    const secondCallInput = JSON.stringify(receivedAiBodies[1]);
    expect(secondCallInput).toContain("<untrusted_email_content>");
    expect(secondCallInput).toContain("Okura_Receipt.pdf");

    // Apply proposal and verify live item has confirmationRef + Gmail link + Booked + quote
    const applyRes = await applyProposalRoute.POST(
      req("POST", `/api/trips/${trip.id}/proposals/${proposal.id}/apply`, {}),
      { params: Promise.resolve({ tripId: trip.id, proposalId: proposal.id }) },
    );
    expect(applyRes.status).toBe(200);
    const applied = (await applyRes.json()) as ApplyProposalResponse;
    expect(applied.appliedItemIds).toHaveLength(1);

    const detail = await getTripDetail(testDb(), owner, trip.id, NOW);
    expect(detail.items[0]).toMatchObject({
      title: "Hotel Okura Kyoto",
      bookingStatus: "booked",
      confirmationRef: "OKURA-7788",
      paidPrice: null,
      plannedPrice: { amount: "450", currency: "USD", label: "quote", source: "owner" },
      links: [{ label: "Confirmation email & PDF (Gmail)", url: "https://mail.google.com/mail/#all/msg_hotel_pdf" }],
    });
  });

  it("applies AI add_checklist_items (dedup + cap), add_ideas, and promote_idea (never booked)", async () => {
    const owner = await makeActor("owner@example.com", "Link");
    session.actor = owner;
    const trip = await createTrip(testDb(), owner, tripInput, NOW);

    // Pre-seed one checklist item and one idea
    await checklistRoute.POST(
      req("POST", `/api/trips/${trip.id}/checklist`, { category: "documents", label: "Passport" }),
      { params: Promise.resolve({ tripId: trip.id }) },
    );
    const ideaRes = await ideasRoute.POST(
      req("POST", `/api/trips/${trip.id}/ideas`, {
        type: "activity",
        title: "Arashiyama Bamboo Grove",
        location: "Arashiyama, Kyoto",
        estimatedPrice: { amount: "10", currency: "USD" },
      }),
      { params: Promise.resolve({ tripId: trip.id }) },
    );
    const savedIdea = (await ideaRes.json()) as TripIdeaDTO;

    aiQueue.push(
      responsesToolCall("call_prep", "propose_changes", {
        summary: "Add packing items, ideas, and promote Arashiyama",
        ops: [
          {
            kind: "add_checklist_items",
            items: [
              // Case-insensitive duplicate in same category -> skipped on apply
              { category: "documents", label: "passport" },
              // Same label in different category -> kept
              { category: "other", label: "Passport copy" },
              { category: "tech", label: "Portable battery" },
              // Duplicate within same batch -> skipped
              { category: "tech", label: "portable battery" },
            ],
          },
          {
            kind: "add_ideas",
            items: [
              { type: "meal", title: "Gion Udon", location: "Gion", estimatedPrice: { amount: "12", currency: "USD" } },
            ],
          },
          {
            kind: "promote_idea",
            ideaId: savedIdea.id,
            localDate: "2026-11-16",
            localTime: "08:00",
            bookingStatus: "not_required",
          },
        ],
      }),
      responsesText("Staged packing, ideas, and promoted Arashiyama."),
    );

    const chatRes = await chatRoute.POST(
      req("POST", `/api/trips/${trip.id}/chat`, { message: "Help me pack and schedule Arashiyama" }),
      { params: Promise.resolve({ tripId: trip.id }) },
    );
    const events = await readSseEvents(chatRes);
    const proposal = events.find((e) => e.type === "proposal")!.proposal as TripProposalDTO;
    expect(proposal.ops).toHaveLength(3);

    const applyRes = await applyProposalRoute.POST(
      req("POST", `/api/trips/${trip.id}/proposals/${proposal.id}/apply`, {}),
      { params: Promise.resolve({ tripId: trip.id, proposalId: proposal.id }) },
    );
    expect(applyRes.status).toBe(200);
    const applied = (await applyRes.json()) as ApplyProposalResponse;
    expect(applied.conflicts).toEqual([]);
    expect(applied.proposal.status).toBe("applied");

    const detail = await getTripDetail(testDb(), owner, trip.id, NOW);
    // 1 existing ("Passport") + 2 unique AI ("Passport copy", "Portable battery") = 3
    expect(detail.checklist).toHaveLength(3);
    expect(detail.checklist.filter((c) => c.source === "ai")).toHaveLength(2);
    // Original idea was promoted & deleted; new AI idea "Gion Udon" remains
    expect(detail.ideas).toHaveLength(1);
    expect(detail.ideas[0]).toMatchObject({ title: "Gion Udon", source: "ai" });
    // Promoted idea is now a live itinerary item (not booked)
    expect(detail.items).toHaveLength(1);
    expect(detail.items[0]).toMatchObject({
      title: "Arashiyama Bamboo Grove",
      localDate: "2026-11-16",
      localTime: "08:00",
      bookingStatus: "not_required",
      plannedPrice: { amount: "10", currency: "USD", label: "estimate", source: "owner" },
    });
  });

  it("applies AI promote_idea with Google Maps coordinates pinned and Amap links kept unpinned for MAP-2", async () => {
    const owner = await makeActor("owner@example.com", "Link");
    session.actor = owner;
    const trip = await createTrip(testDb(), owner, tripInput, NOW);

    const googleIdeaRes = await ideasRoute.POST(
      req("POST", `/api/trips/${trip.id}/ideas`, {
        type: "activity",
        title: "Fushimi Inari",
        location: "Fushimi, Kyoto",
        links: [
          {
            label: "Google Maps",
            url: "https://www.google.com/maps/place/Fushimi+Inari/@34.96710,135.77270,17z?entry=ttu",
          },
        ],
      }),
      { params: Promise.resolve({ tripId: trip.id }) },
    );
    const googleIdea = (await googleIdeaRes.json()) as TripIdeaDTO;

    const amapIdeaRes = await ideasRoute.POST(
      req("POST", `/api/trips/${trip.id}/ideas`, {
        type: "activity",
        title: "The Bund",
        location: "Waitan, Shanghai",
        links: [{ label: "Amap", url: "https://amap.com/place/B00155" }],
      }),
      { params: Promise.resolve({ tripId: trip.id }) },
    );
    const amapIdea = (await amapIdeaRes.json()) as TripIdeaDTO;

    aiQueue.push(
      responsesToolCall("call_promote_links", "propose_changes", {
        summary: "Promote both map-linked ideas",
        ops: [
          {
            kind: "promote_idea",
            ideaId: googleIdea.id,
            localDate: "2026-11-16",
            localTime: "09:00",
            bookingStatus: "not_required",
          },
          {
            kind: "promote_idea",
            ideaId: amapIdea.id,
            localDate: "2026-11-16",
            localTime: "15:00",
            bookingStatus: "not_required",
          },
        ],
      }),
      responsesText("Promoted both ideas onto Day 2."),
    );

    const chatRes = await chatRoute.POST(
      req("POST", `/api/trips/${trip.id}/chat`, { message: "Schedule both ideas" }),
      { params: Promise.resolve({ tripId: trip.id }) },
    );
    const events = await readSseEvents(chatRes);
    const proposal = events.find((e) => e.type === "proposal")!.proposal as TripProposalDTO;

    const applyRes = await applyProposalRoute.POST(
      req("POST", `/api/trips/${trip.id}/proposals/${proposal.id}/apply`, {}),
      { params: Promise.resolve({ tripId: trip.id, proposalId: proposal.id }) },
    );
    expect(applyRes.status).toBe(200);

    const detail = await getTripDetail(testDb(), owner, trip.id, NOW);
    const fushimi = detail.items.find((i) => i.title === "Fushimi Inari")!;
    expect(fushimi.mapUrl).toBe("https://www.google.com/maps/place/Fushimi+Inari/@34.96710,135.77270,17z");
    expect(fushimi.coordinates).toEqual({ latitude: 34.9671, longitude: 135.7727, source: "map_link" });

    // Amap link stays in item.links and stays unpinned so MAP-2 auto-pinning on location is not suppressed
    const bund = detail.items.find((i) => i.title === "The Bund")!;
    expect(bund.links).toEqual([{ label: "Amap", url: "https://amap.com/place/B00155" }]);
    expect(bund.mapUrl).toBeNull();
    expect(bund.coordinates).toBeNull();
  });
});

describe("Opt-in Booking-Due Email Reminders (BOOK-5..6)", () => {
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(async () => {
    await reset();
    for (const k of ["SMTP_URL", "MAIL_FROM", "REMINDER_CRON_SECRET"]) {
      savedEnv[k] = process.env[k];
    }
    delete process.env.SMTP_URL;
    delete process.env.MAIL_FROM;
    delete process.env.REMINDER_CRON_SECRET;
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("reads and updates /api/account/preferences with auth, Origin, and availability checks", async () => {
    const owner = await makeActor("owner@example.com", "Link");
    const noEmail = await makeActorWithoutEmail("Mei");

    // Unauthenticated -> 401
    session.actor = null;
    expect((await preferencesRoute.GET(req("GET", "/api/account/preferences"))).status).toBe(401);

    // Owner defaults
    session.actor = owner;
    const getRes = await preferencesRoute.GET(req("GET", "/api/account/preferences"));
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("cache-control")).toBe("private, no-store");
    expect(await getRes.json()).toEqual({
      bookingRemindersEnabled: false,
      reminderLeadDays: 3,
      emailAvailable: true,
      mailConfigured: false,
    });

    // Bad Origin -> 403
    const badOrigin = await preferencesRoute.PATCH(
      new Request(`${ORIGIN}/api/account/preferences`, {
        method: "PATCH",
        headers: { origin: "https://evil.example", "content-type": "application/json" },
        body: JSON.stringify({ bookingRemindersEnabled: true }),
      }),
    );
    expect(badOrigin.status).toBe(403);

    // Invalid lead days -> 422
    const invalidRes = await preferencesRoute.PATCH(req("PATCH", "/api/account/preferences", { reminderLeadDays: 5 }));
    expect(invalidRes.status).toBe(422);

    // Valid update with SMTP configured
    process.env.SMTP_URL = "smtp://127.0.0.1:2525";
    process.env.MAIL_FROM = "Field Notes <notes@example.com>";
    const patchRes = await preferencesRoute.PATCH(
      req("PATCH", "/api/account/preferences", { bookingRemindersEnabled: true, reminderLeadDays: 7 }),
    );
    expect(patchRes.status).toBe(200);
    expect(await patchRes.json()).toEqual({
      bookingRemindersEnabled: true,
      reminderLeadDays: 7,
      emailAvailable: true,
      mailConfigured: true,
    });

    // Account without email sees emailAvailable: false
    session.actor = noEmail;
    const noEmailRes = await preferencesRoute.GET(req("GET", "/api/account/preferences"));
    expect(await noEmailRes.json()).toMatchObject({ emailAvailable: false });
  });

  it("batches reminders per user, respects time zones and roles, stays privacy-safe, idempotent, and retries SMTP failures", async () => {
    const owner = await makeActor("owner@example.com", "Link");
    const editor = await makeActor("editor@example.com", "Alex");
    const viewer = await makeActor("viewer@example.com", "Sam");
    const optedOut = await makeActor("second-owner@example.com", "Mina");

    // Opt in owner (3 days), editor (1 day), viewer (7 days); leave optedOut disabled
    await testDb()
      .updateTable("User")
      .set({ booking_reminders_enabled: true, reminder_lead_days: 3 })
      .where("id", "=", owner.userId)
      .execute();
    await testDb()
      .updateTable("User")
      .set({ booking_reminders_enabled: true, reminder_lead_days: 1 })
      .where("id", "=", editor.userId)
      .execute();
    await testDb()
      .updateTable("User")
      .set({ booking_reminders_enabled: true, reminder_lead_days: 7 })
      .where("id", "=", viewer.userId)
      .execute();

    // At 2026-10-01T16:00:00Z:
    // - Asia/Tokyo (+9) is 2026-10-02 01:00 -> today = 2026-10-02
    // - America/Los_Angeles (-7) is 2026-10-01 09:00 -> today = 2026-10-01
    const sweepNow = new Date("2026-10-01T16:00:00Z");

    const tokyoTrip = await createTrip(testDb(), owner, { ...tripInput, timeZone: "Asia/Tokyo" }, NOW);
    const laTrip = await createTrip(
      testDb(),
      owner,
      { ...tripInput, title: "LA Weekend", destination: "Los Angeles", timeZone: "America/Los_Angeles" },
      NOW,
    );
    const optedOutTrip = await createTrip(testDb(), optedOut, { ...tripInput, title: "Opted Out Trip" }, NOW);

    await grant(tokyoTrip.id, editor, "accepted", "editor");
    await grant(tokyoTrip.id, viewer, "accepted", "viewer");

    // On Tokyo trip (today = 2026-10-02):
    // 1) due 2026-10-01 -> overdue! Includes private notes/price/location/confirmationRef that MUST NOT leak into email.
    await createItem(
      testDb(),
      owner,
      tokyoTrip.id,
      event({
        title: "Book Ryokan",
        location: "Secret Ryokan Address 123",
        notes: "TOP_SECRET_NOTE_XYZ",
        bookingStatus: "needs_booking",
        bookingDueDate: "2026-10-01",
        plannedPrice: { amount: "987.65", currency: "USD", label: "estimate" },
        confirmationRef: "SECRET-REF-999",
      }),
      NOW,
    );
    // 2) due 2026-10-05 -> upcoming in 3 days (qualifies for owner lead=3, NOT for editor lead=1)
    await createItem(
      testDb(),
      owner,
      tokyoTrip.id,
      event({
        title: "TeamLab Tickets",
        bookingStatus: "needs_booking",
        bookingDueDate: "2026-10-05",
      }),
      NOW,
    );
    // 3) On LA trip (today = 2026-10-01): due 2026-10-01 -> due_today (NOT overdue, proving trip timezone is used!)
    await createItem(
      testDb(),
      owner,
      laTrip.id,
      event({
        title: "Getty Villa Entry",
        bookingStatus: "needs_booking",
        bookingDueDate: "2026-10-01",
      }),
      NOW,
    );
    // 4) Opted-out owner's overdue item -> never emailed
    await createItem(
      testDb(),
      optedOut,
      optedOutTrip.id,
      event({
        title: "Silent Item",
        bookingStatus: "needs_booking",
        bookingDueDate: "2026-09-20",
      }),
      NOW,
    );

    const sent: MailMessage[] = [];
    const first = await runBookingReminderSweep(testDb(), {
      now: sweepNow,
      send: async (msg) => {
        sent.push(msg);
      },
    });

    // Owner gets 1 batched digest with 3 items; editor gets 1 email with 1 item (overdue only); viewer & optedOut get 0.
    expect(first).toEqual({ usersEmailed: 2, itemsReminded: 4, failed: 0 });
    expect(sent).toHaveLength(2);
    expect(sent.map((m) => m.to).sort()).toEqual(["editor@example.com", "owner@example.com"]);

    const ownerMail = sent.find((m) => m.to === "owner@example.com")!;
    expect(ownerMail.text).toContain("Book Ryokan");
    expect(ownerMail.text).toContain("Overdue (book by 2026-10-01)");
    expect(ownerMail.text).toContain("TeamLab Tickets");
    expect(ownerMail.text).toContain("Due in 3 days (book by 2026-10-05)");
    expect(ownerMail.text).toContain("Getty Villa Entry");
    expect(ownerMail.text).toContain("Due today (book by 2026-10-01)");
    expect(ownerMail.text).toContain(`/trips/${tokyoTrip.id}?view=bookings`);
    expect(ownerMail.text).toContain(`/trips/${laTrip.id}?view=bookings`);

    // Privacy check: zero notes, prices, addresses, or confirmation refs in subject, text, or html
    const combined = `${ownerMail.subject}\n${ownerMail.text}\n${ownerMail.html}`;
    expect(combined).not.toContain("TOP_SECRET_NOTE_XYZ");
    expect(combined).not.toContain("987.65");
    expect(combined).not.toContain("Secret Ryokan Address 123");
    expect(combined).not.toContain("SECRET-REF-999");

    // Idempotency: immediate second run sends 0 emails
    const second = await runBookingReminderSweep(testDb(), {
      now: sweepNow,
      send: async (msg) => {
        sent.push(msg);
      },
    });
    expect(second).toEqual({ usersEmailed: 0, itemsReminded: 0, failed: 0 });

    // Failed SMTP retries cleanly: add a new due item, fail first send, verify no log written, then succeed on retry
    const retryItem = await createItem(
      testDb(),
      owner,
      laTrip.id,
      event({
        title: "Retry Item",
        bookingStatus: "needs_booking",
        bookingDueDate: "2026-10-01",
      }),
      NOW,
    );
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const failedRun = await runBookingReminderSweep(testDb(), {
      now: sweepNow,
      send: async () => {
        throw new Error("SMTP connection refused for owner@example.com");
      },
    });
    expect(failedRun).toEqual({ usersEmailed: 0, itemsReminded: 0, failed: 1 });
    // Error log never contains email address
    expect(errSpy).toHaveBeenCalled();
    expect(errSpy.mock.calls.flat().join(" ")).not.toContain("owner@example.com");
    errSpy.mockRestore();

    const logAfterFail = await testDb()
      .selectFrom("booking_reminder_log")
      .selectAll()
      .where("item_id", "=", retryItem.id)
      .execute();
    expect(logAfterFail).toHaveLength(0);

    const retrySent: MailMessage[] = [];
    const retryRun = await runBookingReminderSweep(testDb(), {
      now: sweepNow,
      send: async (msg) => {
        retrySent.push(msg);
      },
    });
    expect(retryRun).toEqual({ usersEmailed: 1, itemsReminded: 1, failed: 0 });
    expect(retrySent[0]!.text).toContain("Retry Item");
  });

  it("guards POST /api/internal/reminders/run with 503 when unconfigured and constant-time Bearer auth", async () => {
    // 503 when REMINDER_CRON_SECRET or SMTP is unset
    const unconf1 = await remindersRunRoute.POST(
      new Request(`${ORIGIN}/api/internal/reminders/run`, { method: "POST" }),
    );
    expect(unconf1.status).toBe(503);
    expect(unconf1.headers.get("cache-control")).toBe("private, no-store");

    process.env.REMINDER_CRON_SECRET = "super-secret-cron-token";
    // Still 503 because SMTP is not configured
    const unconf2 = await remindersRunRoute.POST(
      new Request(`${ORIGIN}/api/internal/reminders/run`, {
        method: "POST",
        headers: { authorization: "Bearer super-secret-cron-token" },
      }),
    );
    expect(unconf2.status).toBe(503);

    process.env.SMTP_URL = "smtp://127.0.0.1:2525";
    process.env.MAIL_FROM = "Field Notes <notes@example.com>";

    // Missing or wrong Bearer token -> 401
    const noAuth = await remindersRunRoute.POST(
      new Request(`${ORIGIN}/api/internal/reminders/run`, { method: "POST" }),
    );
    expect(noAuth.status).toBe(401);
    expect(noAuth.headers.get("cache-control")).toBe("private, no-store");

    const badAuth = await remindersRunRoute.POST(
      new Request(`${ORIGIN}/api/internal/reminders/run`, {
        method: "POST",
        headers: { authorization: "Bearer wrong-token" },
      }),
    );
    expect(badAuth.status).toBe(401);

    // Valid Bearer token -> 200 with aggregate counts (0 opted-in users -> no SMTP call needed)
    const okRes = await remindersRunRoute.POST(
      new Request(`${ORIGIN}/api/internal/reminders/run`, {
        method: "POST",
        headers: { authorization: "Bearer super-secret-cron-token" },
      }),
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("cache-control")).toBe("private, no-store");
    expect(await okRes.json()).toEqual({ usersEmailed: 0, itemsReminded: 0, failed: 0 });
  });

  it("prevents overlapping reminder sweeps via PostgreSQL advisory lock and unlocks cleanly", async () => {
    const owner = await makeActor("owner@example.com", "Link");
    await testDb()
      .updateTable("User")
      .set({ booking_reminders_enabled: true, reminder_lead_days: 3 })
      .where("id", "=", owner.userId)
      .execute();

    const trip = await createTrip(testDb(), owner, { ...tripInput, timeZone: "Asia/Tokyo" }, NOW);
    await createItem(
      testDb(),
      owner,
      trip.id,
      event({ title: "Overlap Guard Item", bookingStatus: "needs_booking", bookingDueDate: "2026-10-01" }),
      NOW,
    );

    const sweepNow = new Date("2026-10-01T16:00:00Z");
    let releaseFirst!: () => void;
    let enteredFirst!: () => void;
    const firstEntered = new Promise<void>((r) => {
      enteredFirst = r;
    });
    const gate = new Promise<void>((r) => {
      releaseFirst = r;
    });

    const sent: MailMessage[] = [];
    const firstPromise = runBookingReminderSweep(testDb(), {
      now: sweepNow,
      send: async (msg) => {
        enteredFirst();
        await gate;
        sent.push(msg);
      },
    });

    await firstEntered;

    // Concurrent second sweep skips immediately while first holds the advisory lock
    const overlapping = await runBookingReminderSweep(testDb(), {
      now: sweepNow,
      send: async (msg) => {
        sent.push(msg);
      },
    });
    expect(overlapping).toEqual({ usersEmailed: 0, itemsReminded: 0, failed: 0 });

    releaseFirst();
    const firstResult = await firstPromise;
    expect(firstResult).toEqual({ usersEmailed: 1, itemsReminded: 1, failed: 0 });
    expect(sent).toHaveLength(1);

    // Lock is released: a subsequent sweep with a new due item acquires the lock and succeeds
    await createItem(
      testDb(),
      owner,
      trip.id,
      event({ title: "After Unlock Item", bookingStatus: "needs_booking", bookingDueDate: "2026-10-01" }),
      NOW,
    );
    const afterUnlock = await runBookingReminderSweep(testDb(), {
      now: sweepNow,
      send: async (msg) => {
        sent.push(msg);
      },
    });
    expect(afterUnlock).toEqual({ usersEmailed: 1, itemsReminded: 1, failed: 0 });
    expect(sent).toHaveLength(2);
  });

  it("extracts map_url and coordinates (pin_source = null) when promoting an idea with a Google Maps link (IDEA-3)", async () => {
    const owner = await makeActor("owner@example.com", "Link");
    session.actor = owner;
    const trip = await createTrip(testDb(), owner, tripInput, NOW);

    const createRes = await ideasRoute.POST(
      req("POST", `/api/trips/${trip.id}/ideas`, {
        type: "activity",
        title: "Kiyomizu-dera",
        location: "Higashiyama, Kyoto",
        links: [
          { label: "Website", url: "https://www.kiyomizudera.or.jp/" },
          {
            label: "Google Maps",
            url: "https://www.google.com/maps/place/Kiyomizu-dera/@34.99490,135.78500,17z?utm_source=ig&entry=ttu",
          },
        ],
      }),
      { params: Promise.resolve({ tripId: trip.id }) },
    );
    expect(createRes.status).toBe(201);
    const createdIdea = (await createRes.json()) as TripIdeaDTO;

    const promoteRes = await ideaPromoteRoute.POST(
      req("POST", `/api/trips/${trip.id}/ideas/${createdIdea.id}/promote`, {
        localDate: "2026-11-16",
        localTime: "10:00",
      }),
      { params: Promise.resolve({ tripId: trip.id, ideaId: createdIdea.id }) },
    );
    expect(promoteRes.status).toBe(201);
    const promoted = (await promoteRes.json()) as { item: PlanItemDTO; deletedIdeaId: string };
    expect(promoted.deletedIdeaId).toBe(createdIdea.id);
    expect(promoted.item.mapUrl).toBe("https://www.google.com/maps/place/Kiyomizu-dera/@34.99490,135.78500,17z");
    expect(promoted.item.coordinates).toEqual({
      latitude: 34.9949,
      longitude: 135.785,
      source: "map_link",
    });

    const row = await testDb()
      .selectFrom("plan_items")
      .select(["map_url", "latitude", "longitude", "pin_source"])
      .where("id", "=", promoted.item.id)
      .executeTakeFirstOrThrow();
    expect(row.map_url).toBe("https://www.google.com/maps/place/Kiyomizu-dera/@34.99490,135.78500,17z");
    expect(row.latitude).toBe("34.99490");
    expect(row.longitude).toBe("135.78500");
    expect(row.pin_source).toBeNull();
  });
});
