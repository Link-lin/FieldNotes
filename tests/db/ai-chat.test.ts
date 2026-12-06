import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/server/auth/actor";
import { resetRateLimits } from "@/server/core/rate-limit";
import {
  createItem,
  restoreItem,
  reviewItems,
  updateItem,
  updateItemBooking,
} from "@/server/modules/items/items.service";
import { createTrip, deleteTrip, getTripDetail } from "@/server/modules/trips/trips.service";
import { createTripExpense } from "@/server/modules/trips/expenses.service";
import {
  aiStreamEventSchema,
  type AiStreamEvent,
  type ApplyProposalResponse,
  type TripChatStateDTO,
} from "@/shared/ai-chat";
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

const tripsRoute = await import("@/app/api/trips/route");
const chatRoute = await import("@/app/api/trips/[tripId]/chat/route");
const applyRoute = await import("@/app/api/trips/[tripId]/proposals/[proposalId]/apply/route");
const dismissRoute = await import("@/app/api/trips/[tripId]/proposals/[proposalId]/dismiss/route");
const draftRoute = await import("@/app/api/ai/chat/draft/route");

type MockReq = { path: string; body: Record<string, unknown> };
type MockStep = (req: MockReq, res: ServerResponse) => void;

let server: Server;
let mockBaseUrl = "";
let queue: MockStep[] = [];
const seenRequests: MockReq[] = [];

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function writeResponsesEvents(res: ServerResponse, events: Array<{ event: string; data: unknown }>) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const e of events) {
    res.write(`event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`);
  }
  res.end();
}

function responsesText(text: string): MockStep {
  return (_req, res) =>
    writeResponsesEvents(res, [
      { event: "response.output_text.delta", data: { type: "response.output_text.delta", delta: text } },
      { event: "response.completed", data: { type: "response.completed", response: { output: [] } } },
    ]);
}

function responsesToolCall(callId: string, name: string, args: unknown, prefixText = ""): MockStep {
  const argsJson = JSON.stringify(args);
  return (_req, res) =>
    writeResponsesEvents(res, [
      ...(prefixText
        ? [{ event: "response.output_text.delta", data: { type: "response.output_text.delta", delta: prefixText } }]
        : []),
      {
        event: "response.output_item.added",
        data: {
          type: "response.output_item.added",
          output_index: 0,
          item: { id: `item_${callId}`, type: "function_call", call_id: callId, name, arguments: "" },
        },
      },
      {
        event: "response.function_call_arguments.delta",
        data: {
          type: "response.function_call_arguments.delta",
          item_id: `item_${callId}`,
          output_index: 0,
          delta: argsJson,
        },
      },
      {
        event: "response.output_item.done",
        data: {
          type: "response.output_item.done",
          output_index: 0,
          item: { id: `item_${callId}`, type: "function_call", call_id: callId, name, arguments: argsJson },
        },
      },
      { event: "response.completed", data: { type: "response.completed", response: { output: [] } } },
    ]);
}

function chatCompletionsToolCall(callId: string, name: string, args: unknown): MockStep {
  const argsJson = JSON.stringify(args);
  return (_req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(
      `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [{ index: 0, id: callId, type: "function", function: { name, arguments: argsJson } }],
            },
            finish_reason: "tool_calls",
          },
        ],
      })}\n\n`,
    );
    res.write("data: [DONE]\n\n");
    res.end();
  };
}

function chatCompletionsText(text: string): MockStep {
  return (_req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: "stop" }] })}\n\n`);
    res.write("data: [DONE]\n\n");
    res.end();
  };
}

async function readSseEvents(res: Response): Promise<AiStreamEvent[]> {
  const text = await res.text();
  const events: AiStreamEvent[] = [];
  for (const chunk of text.split("\n\n")) {
    const line = chunk
      .split("\n")
      .find((l) => l.startsWith("data:"))
      ?.slice(5)
      .trim();
    if (!line) continue;
    events.push(aiStreamEventSchema.parse(JSON.parse(line)));
  }
  return events;
}

const ORIGIN = "http://localhost:3000";
const req = (method: string, body?: unknown, origin: string | null = ORIGIN) =>
  new Request(`${ORIGIN}/api/ai-test`, {
    method,
    headers: { "content-type": "application/json", ...(origin ? { origin } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const ctx = <T extends object>(p: T) => ({ params: Promise.resolve(p) });

let owner: Actor, editor: Actor, viewer: Actor, stranger: Actor;

beforeAll(async () => {
  server = createServer(async (incoming, res) => {
    const raw = await readBody(incoming);
    const parsed: MockReq = {
      path: incoming.url ?? "",
      body: raw ? (JSON.parse(raw) as Record<string, unknown>) : {},
    };
    seenRequests.push(parsed);
    const step = queue.shift();
    if (!step) {
      res.writeHead(500).end("Unexpected AI request");
      return;
    }
    step(parsed, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind mock server");
  mockBaseUrl = `http://127.0.0.1:${addr.port}/v1`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
});

beforeEach(async () => {
  await reset();
  resetRateLimits();
  queue = [];
  seenRequests.length = 0;
  owner = await makeActor("owner@example.com", "Link");
  editor = await makeActor("editor@example.com", "Alex");
  viewer = await makeActor("viewer@example.com", "Sam");
  stranger = await makeActor("stranger@example.com", "Eve");
  session.actor = null;
  vi.stubEnv("AI_BASE_URL", mockBaseUrl);
  vi.stubEnv("AI_API_KEY", "test-key");
  vi.stubEnv("AI_MODEL", "gpt-5.4");
  vi.stubEnv("AI_API_MODE", "responses");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("AI chat authorization, origin checks, and unconfigured fallback (CHAT-2, CHAT-6, CHAT-7)", () => {
  it("returns 503 on chat/draft turns and aiConfigured: false on GET when AI_BASE_URL is unset", async () => {
    vi.stubEnv("AI_BASE_URL", "");
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    session.actor = owner;

    const getRes = await chatRoute.GET(req("GET"), ctx({ tripId: trip.id }));
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("cache-control")).toContain("no-store");
    const state = (await getRes.json()) as TripChatStateDTO;
    expect(state).toEqual({
      aiConfigured: false,
      gmailStatus: "disconnected",
      messages: [],
      pendingProposals: [],
      activeRun: null,
    });

    const postRes = await chatRoute.POST(req("POST", { message: "Hi" }), ctx({ tripId: trip.id }));
    expect(postRes.status).toBe(503);
    expect((await postRes.json()).error.code).toBe("ai_not_configured");

    const draftRes = await draftRoute.POST(req("POST", { messages: [{ role: "user", content: "Plan Kyoto" }] }));
    expect(draftRes.status).toBe(503);
    expect((await draftRes.json()).error.code).toBe("ai_not_configured");
  });

  it("enforces session, Origin, and viewer/editor/stranger role boundaries", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    await grant(trip.id, viewer, "accepted", "viewer");
    await grant(trip.id, editor, "accepted", "editor");

    // Unauthenticated -> 401
    expect((await chatRoute.GET(req("GET"), ctx({ tripId: trip.id }))).status).toBe(401);
    expect((await draftRoute.POST(req("POST", { messages: [{ role: "user", content: "Hi" }] }))).status).toBe(401);

    // Bad Origin -> 403
    session.actor = owner;
    expect(
      (await chatRoute.POST(req("POST", { message: "Hi" }, "https://evil.example"), ctx({ tripId: trip.id }))).status,
    ).toBe(403);
    expect((await chatRoute.DELETE(req("DELETE", undefined, null), ctx({ tripId: trip.id }))).status).toBe(403);
    expect((await draftRoute.POST(req("POST", { messages: [{ role: "user", content: "Hi" }] }, null))).status).toBe(
      403,
    );

    // Viewer -> 403 everywhere
    session.actor = viewer;
    expect((await chatRoute.GET(req("GET"), ctx({ tripId: trip.id }))).status).toBe(403);
    expect((await chatRoute.POST(req("POST", { message: "Hi" }), ctx({ tripId: trip.id }))).status).toBe(403);
    expect((await chatRoute.DELETE(req("DELETE"), ctx({ tripId: trip.id }))).status).toBe(403);
    expect((await draftRoute.POST(req("POST", { messages: [{ role: "user", content: "Hi" }] }))).status).toBe(403);

    // Stranger -> 404 on trip chat, 403 on draft
    session.actor = stranger;
    expect((await chatRoute.GET(req("GET"), ctx({ tripId: trip.id }))).status).toBe(404);
    expect((await chatRoute.POST(req("POST", { message: "Hi" }), ctx({ tripId: trip.id }))).status).toBe(404);
    expect((await draftRoute.POST(req("POST", { messages: [{ role: "user", content: "Hi" }] }))).status).toBe(403);

    // Non-allowlisted editor -> allowed on trip chat, denied on /api/ai/chat/draft
    session.actor = editor;
    expect((await chatRoute.GET(req("GET"), ctx({ tripId: trip.id }))).status).toBe(200);
    expect((await draftRoute.POST(req("POST", { messages: [{ role: "user", content: "Hi" }] }))).status).toBe(403);
  });
});

describe("direct apply, self-correction, and chat/completions fallback (CHAT-3, CHAT-4, CHAT-5)", () => {
  it("self-corrects when the model emits Booked or an invalid date, then direct-applies add_item and update_item with Undo metadata", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    const existing = await createItem(testDb(), owner, trip.id, event({ title: "Ramen", localTime: "18:00" }), NOW);
    session.actor = owner;

    // Turn 1: model first tries Booked (rejected by server) -> self-corrects in step 2 to needs_booking -> succeeds!
    queue.push(
      responsesToolCall("call_bad", "apply_small_change", {
        action: "add_item",
        summary: "Add tea ceremony",
        item: {
          type: "activity",
          title: "Uji Tea Ceremony",
          bookingStatus: "booked",
          localDate: "2026-02-30",
          localTime: "14:00",
        },
      }),
      responsesToolCall("call_good", "apply_small_change", {
        action: "add_item",
        summary: "Add Uji Tea Ceremony",
        item: {
          type: "activity",
          title: "Uji Tea Ceremony",
          bookingStatus: "needs_booking",
          localDate: "2026-11-18",
          localTime: "14:00",
          location: "Uji, Kyoto",
          plannedPrice: { amount: "35", currency: "USD" },
        },
      }),
      responsesText("Added Uji Tea Ceremony on Nov 18 at 14:00 as an unverified estimate."),
    );

    const res = await chatRoute.POST(req("POST", { message: "Add a tea ceremony in Uji" }), ctx({ tripId: trip.id }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(res.headers.get("x-accel-buffering")).toBe("no");

    const events = await readSseEvents(res);
    expect(seenRequests).toHaveLength(3);
    // Verify the error feedback was passed back in step 2
    const step2Input = seenRequests[1]!.body.input as Array<{ type: string; output?: string }>;
    const toolErrOutput = step2Input.find((i) => i.type === "function_call_output")?.output ?? "";
    expect(toolErrOutput).toContain('"ok":false');

    const directEvt = events.find((e) => e.type === "direct_change");
    expect(directEvt).toBeDefined();
    if (directEvt?.type === "direct_change") {
      expect(directEvt.receipt.kind).toBe("add_item");
      expect(directEvt.receipt.title).toBe("Uji Tea Ceremony");
      expect(directEvt.receipt.undoPayload).toEqual({ kind: "delete_created" });
    }
    const doneEvt = events.find((e) => e.type === "done");
    expect(doneEvt?.type).toBe("done");

    const detailAfterAdd = await getTripDetail(testDb(), owner, trip.id, NOW);
    const added = detailAfterAdd.items.find((i) => i.title === "Uji Tea Ceremony")!;
    expect(added.source).toBe("ai");
    expect(added.bookingStatus).toBe("needs_booking");
    expect(added.plannedPrice).toEqual({ amount: "35", currency: "USD", label: "estimate", source: "ai" });
    expect(added.reviewedAt).toBeNull();

    // Mark AI draft reviewed, then update it via chat completions mode to test both mode="chat" and update Undo metadata
    await reviewItems(
      testDb(),
      owner,
      trip.id,
      { items: [{ id: added.id, expectedVersion: added.version }], reviewed: true },
      NOW,
    );

    vi.stubEnv("AI_API_MODE", "chat");
    queue.push(
      chatCompletionsToolCall("call_upd", "apply_small_change", {
        action: "update_item",
        summary: "Move Ramen to 19:30",
        itemId: existing.id,
        patch: { localTime: "19:30", plannedPrice: { amount: "22", currency: "USD" } },
      }),
      chatCompletionsText("Moved Ramen to 19:30."),
    );

    const res2 = await chatRoute.POST(req("POST", { message: "Move Ramen to 19:30" }), ctx({ tripId: trip.id }));
    const events2 = await readSseEvents(res2);
    expect(seenRequests.at(-1)!.path).toBe("/v1/chat/completions");

    const updEvt = events2.find((e) => e.type === "direct_change");
    expect(updEvt?.type).toBe("direct_change");
    if (updEvt?.type === "direct_change") {
      expect(updEvt.receipt.kind).toBe("update_item");
      expect(updEvt.receipt.undoPayload).toEqual({
        kind: "restore_fields",
        before: { localTime: "18:00", plannedPrice: null },
      });
    }

    const detailAfterUpd = await getTripDetail(testDb(), owner, trip.id, NOW);
    const updatedRamen = detailAfterUpd.items.find((i) => i.id === existing.id)!;
    expect(updatedRamen.localTime).toBe("19:30");
    expect(updatedRamen.plannedPrice).toEqual({ amount: "22", currency: "USD", label: "estimate", source: "ai" });

    // Check GET /chat returns messages in exact order with metadata
    const chatState = (await (await chatRoute.GET(req("GET"), ctx({ tripId: trip.id }))).json()) as TripChatStateDTO;
    expect(chatState.aiConfigured).toBe(true);
    expect(chatState.messages.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(chatState.messages[1]!.metadata?.directChanges?.[0]?.title).toBe("Uji Tea Ceremony");
    expect(chatState.messages[3]!.metadata?.directChanges?.[0]?.undoPayload?.kind).toBe("restore_fields");

    // Verify AI cannot alter booking status of a user-Booked item
    await updateItemBooking(
      testDb(),
      owner,
      trip.id,
      updatedRamen.id,
      { bookingStatus: "booked", bookingDueDate: null, expectedVersion: updatedRamen.version },
      NOW,
    );
    vi.stubEnv("AI_API_MODE", "responses");
    queue.push(
      responsesToolCall("call_booked_err", "apply_small_change", {
        action: "update_item",
        summary: "Unbook Ramen",
        itemId: updatedRamen.id,
        patch: { bookingStatus: "Not required" },
      }),
      responsesText("That item is already marked Booked, so only you can change its booking status."),
    );
    const res3 = await chatRoute.POST(req("POST", { message: "Mark Ramen not required" }), ctx({ tripId: trip.id }));
    await readSseEvents(res3);
    const stillBooked = (await getTripDetail(testDb(), owner, trip.id, NOW)).items.find(
      (i) => i.id === updatedRamen.id,
    )!;
    expect(stillBooked.bookingStatus).toBe("booked");
  });
});

describe("staged proposals: apply, partial apply, conflicts, dismiss, roles, and clear chat (CHAT-4, CHAT-5, CHAT-6)", () => {
  it("supports staging all 4 op kinds, partial apply, baseVersion conflict detection, role enforcement, and clear chat", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    await grant(trip.id, editor, "accepted", "editor");
    const itemA = await createItem(testDb(), owner, trip.id, event({ title: "Temple Walk", localTime: "09:00" }), NOW);
    const itemB = await createItem(testDb(), owner, trip.id, event({ title: "Old Transfer", localTime: "11:00" }), NOW);

    session.actor = owner;
    queue.push(
      responsesToolCall("call_prop", "propose_changes", {
        summary: "Refresh Kyoto schedule",
        ops: [
          { kind: "set_trip_details", title: "Kyoto & Osaka Autumn", budget: { amount: "4200", currency: "USD" } },
          {
            kind: "add_item",
            item: {
              type: "meal",
              title: "Nishiki Market Lunch",
              localDate: "2026-11-17",
              localTime: "12:30",
              location: "Nishiki Market, Kyoto",
              plannedPrice: { amount: "2500", currency: "JPY" },
            },
          },
          { kind: "update_item", itemId: itemA.id, patch: { localTime: "08:30" } },
          { kind: "delete_item", itemId: itemB.id, reason: "Walking is faster" },
        ],
      }),
      responsesText("I proposed 4 changes on the trip page for your review."),
    );

    const streamRes = await chatRoute.POST(
      req("POST", { message: "Optimize my day and bump budget" }),
      ctx({ tripId: trip.id }),
    );
    const events = await readSseEvents(streamRes);
    const propEvt = events.find((e) => e.type === "proposal");
    expect(propEvt?.type).toBe("proposal");
    if (propEvt?.type !== "proposal") throw new Error("Expected proposal event");
    const proposal = propEvt.proposal;
    expect(proposal.ops).toHaveLength(4);
    const [detailsOp, addOp, updateOp, deleteOp] = proposal.ops;

    // Editor cannot apply a proposal containing set_trip_details (neither batch nor single-op)
    session.actor = editor;
    expect(
      (await applyRoute.POST(req("POST", { opId: detailsOp!.opId }), ctx({ tripId: trip.id, proposalId: proposal.id })))
        .status,
    ).toBe(403);
    expect((await applyRoute.POST(req("POST", {}), ctx({ tripId: trip.id, proposalId: proposal.id }))).status).toBe(
      403,
    );

    // Editor CAN partially apply the add_item op alone
    const partialRes = await applyRoute.POST(
      req("POST", { opId: addOp!.opId }),
      ctx({ tripId: trip.id, proposalId: proposal.id }),
    );
    expect(partialRes.status).toBe(200);
    const partialBody = (await partialRes.json()) as ApplyProposalResponse;
    expect(partialBody.appliedItemIds).toHaveLength(1);
    expect(partialBody.conflicts).toEqual([]);
    expect(partialBody.proposal.status).toBe("pending");
    expect(partialBody.proposal.ops.find((o) => o.opId === addOp!.opId)?.status).toBe("applied");

    // Manual edit to itemA bumps its version -> updateOp now has stale baseVersion!
    await updateItem(
      testDb(),
      owner,
      trip.id,
      itemA.id,
      { item: event({ title: "Temple Walk (Manual)", localTime: "09:15" }), expectedVersion: itemA.version },
      NOW,
    );

    // Owner batch-applies remaining pending ops: detailsOp and deleteOp succeed, updateOp reports conflict without overwriting!
    session.actor = owner;
    const batchRes = await applyRoute.POST(req("POST", {}), ctx({ tripId: trip.id, proposalId: proposal.id }));
    expect(batchRes.status).toBe(200);
    const batchBody = (await batchRes.json()) as ApplyProposalResponse;
    expect(batchBody.conflicts).toHaveLength(1);
    expect(batchBody.conflicts[0]!.opId).toBe(updateOp!.opId);
    expect(batchBody.proposal.status).toBe("pending");
    expect(batchBody.proposal.ops.find((o) => o.opId === detailsOp!.opId)?.status).toBe("applied");
    expect(batchBody.proposal.ops.find((o) => o.opId === deleteOp!.opId)?.status).toBe("applied");
    expect(batchBody.proposal.ops.find((o) => o.opId === updateOp!.opId)?.status).toBe("pending");

    const detail = await getTripDetail(testDb(), owner, trip.id, NOW);
    expect(detail.trip.title).toBe("Kyoto & Osaka Autumn");
    expect(detail.trip.budget).toEqual({ amount: "4200", currency: "USD" });
    // Manual edit was preserved!
    const keptA = detail.items.find((i) => i.id === itemA.id)!;
    expect(keptA.title).toBe("Temple Walk (Manual)");
    expect(keptA.localTime).toBe("09:15");
    // Deleted itemB is soft-deleted and still restorable within 10 minutes
    expect(detail.items.find((i) => i.id === itemB.id)).toBeUndefined();
    const restored = await restoreItem(testDb(), owner, trip.id, itemB.id, NOW);
    expect(restored.title).toBe("Old Transfer");

    // Dismiss the conflicting op -> no pending ops remain, proposal resolves to "applied" (since other ops applied)
    const dismissRes = await dismissRoute.POST(
      req("POST", { opId: updateOp!.opId }),
      ctx({ tripId: trip.id, proposalId: proposal.id }),
    );
    expect(dismissRes.status).toBe(200);
    const dismissed = await dismissRes.json();
    expect(dismissed.proposal.status).toBe("applied");
    expect(dismissed.proposal.resolvedAt).not.toBeNull();

    // Stage a second proposal, then DELETE /chat -> messages cleared & pending proposal discarded
    queue.push(
      responsesToolCall("call_prop2", "propose_changes", {
        summary: "Extra stop",
        ops: [{ kind: "add_item", item: { type: "activity", title: "Arashiyama", localDate: "2026-11-19" } }],
      }),
      responsesText("Proposed Arashiyama."),
    );
    await readSseEvents(await chatRoute.POST(req("POST", { message: "Add Arashiyama" }), ctx({ tripId: trip.id })));

    const delRes = await chatRoute.DELETE(req("DELETE"), ctx({ tripId: trip.id }));
    expect(delRes.status).toBe(204);
    expect(delRes.headers.get("cache-control")).toContain("no-store");

    const afterClear = (await (await chatRoute.GET(req("GET"), ctx({ tripId: trip.id }))).json()) as TripChatStateDTO;
    expect(afterClear.messages).toEqual([]);
    expect(afterClear.pendingProposals).toEqual([]);
    // Clear chat deletes proposal rows outright so no ops_json content lingers (CHAT-6).
    expect(await testDb().selectFrom("trip_proposals").select("id").where("trip_id", "=", trip.id).execute()).toEqual(
      [],
    );

    // Whole-proposal dismiss test
    queue.push(
      responsesToolCall("call_prop3", "propose_changes", {
        summary: "Discard me",
        ops: [{ kind: "add_item", item: { type: "activity", title: "Skipped Stop", localDate: "2026-11-19" } }],
      }),
      responsesText("Proposed Skipped Stop."),
    );
    const evts3 = await readSseEvents(
      await chatRoute.POST(req("POST", { message: "Suggest one more" }), ctx({ tripId: trip.id })),
    );
    const prop3 = evts3.find((e) => e.type === "proposal");
    if (prop3?.type !== "proposal") throw new Error("Expected proposal");
    const discardRes = await dismissRoute.POST(
      req("POST", {}),
      ctx({ tripId: trip.id, proposalId: prop3.proposal.id }),
    );
    expect(discardRes.status).toBe(200);
    expect((await discardRes.json()).proposal.status).toBe("discarded");
  });
});

describe("/api/ai/chat/draft, extended POST /api/trips, cascade delete, and rate limit (CHAT-1, CHAT-6)", () => {
  it("streams draft proposals without writing to DB, commits initialItems + initialMessages on POST /api/trips, and cascades on delete", async () => {
    session.actor = owner;
    queue.push(
      responsesToolCall("call_draft", "propose_changes", {
        summary: "5 days in Kyoto",
        ops: [
          {
            kind: "set_trip_details",
            title: "Kyoto First Timer",
            destination: "Kyoto, Japan",
            startDate: "2026-11-15",
            endDate: "2026-11-19",
            timeZone: "Asia/Tokyo",
            budget: { amount: "2800", currency: "USD" },
          },
          {
            kind: "add_item",
            item: {
              type: "activity",
              title: "Kiyomizu-dera Morning",
              localDate: "2026-11-16",
              localTime: "08:00",
              location: "Kiyomizu-dera, Kyoto",
              plannedPrice: { amount: "500", currency: "JPY" },
            },
          },
        ],
      }),
      responsesText("Here is a starter Kyoto plan on the left!"),
    );

    const draftRes = await draftRoute.POST(
      req("POST", {
        messages: [{ role: "user", content: "Plan 5 days in Kyoto" }],
        draftTrip: {},
        draftItems: [],
      }),
    );
    expect(draftRes.status).toBe(200);
    expect(draftRes.headers.get("content-type")).toContain("text/event-stream");
    expect(draftRes.headers.get("cache-control")).toContain("no-store");

    const draftEvents = await readSseEvents(draftRes);
    const draftProposal = draftEvents.find((e) => e.type === "draft_proposal");
    expect(draftProposal?.type).toBe("draft_proposal");
    if (draftProposal?.type !== "draft_proposal") throw new Error("Expected draft_proposal");
    expect(draftProposal.ops).toHaveLength(2);

    // No trip row created yet
    const tripsBefore = await testDb().selectFrom("trips").select("id").execute();
    expect(tripsBefore).toHaveLength(0);

    // Commit trip atomically via POST /api/trips with initialItems & initialMessages
    const addOp = draftProposal.ops[1]!;
    if (addOp.kind !== "add_item") throw new Error("Expected add_item");

    const createRes = await tripsRoute.POST(
      req("POST", {
        title: "Kyoto First Timer",
        destination: "Kyoto, Japan",
        startDate: "2026-11-15",
        endDate: "2026-11-19",
        timeZone: "Asia/Tokyo",
        budget: { amount: "2800", currency: "USD" },
        initialItems: [addOp.item],
        initialMessages: [
          { role: "user", content: "Plan 5 days in Kyoto" },
          { role: "assistant", content: "Here is a starter Kyoto plan on the left!" },
        ],
      }),
    );
    expect(createRes.status).toBe(201);
    const createdTrip = await createRes.json();

    const detail = await getTripDetail(testDb(), owner, createdTrip.id, NOW);
    expect(detail.items).toHaveLength(1);
    expect(detail.items[0]!.source).toBe("ai");
    expect(detail.items[0]!.plannedPrice).toEqual({ amount: "500", currency: "JPY", label: "estimate", source: "ai" });

    const chatState = (await (
      await chatRoute.GET(req("GET"), ctx({ tripId: createdTrip.id }))
    ).json()) as TripChatStateDTO;
    expect(chatState.messages.map((m) => ({ role: m.role, content: m.content }))).toEqual([
      { role: "user", content: "Plan 5 days in Kyoto" },
      { role: "assistant", content: "Here is a starter Kyoto plan on the left!" },
    ]);

    // Usage recorded ai_trip_created + ai_item_created
    const usageRows = await testDb().selectFrom("usage_counts").selectAll().execute();
    expect(usageRows.find((r) => r.name === "ai_trip_created")?.count).toBe(1);
    expect(usageRows.find((r) => r.name === "ai_item_created")?.count).toBe(1);

    // Invalid schedule in initialItems fails atomically without creating a trip row
    const badCreate = await tripsRoute.POST(
      req("POST", {
        ...tripInput,
        timeZone: "America/Los_Angeles",
        initialItems: [
          {
            type: "activity",
            title: "DST Gap Event",
            localDate: "2026-03-08",
            localTime: "02:30",
          },
        ],
      }),
    );
    expect(badCreate.status).toBe(422);
    expect(await testDb().selectFrom("trips").select("id").execute()).toHaveLength(1);

    // Deleting the trip cascades chat messages and proposals
    await deleteTrip(testDb(), owner, createdTrip.id, detail.trip.version);
    expect(await testDb().selectFrom("trip_chat_messages").select("id").execute()).toHaveLength(0);
    expect(await testDb().selectFrom("trip_proposals").select("id").execute()).toHaveLength(0);
  });

  it("caps direct apply at 1 per turn, separates multi-step text, and auto-dismisses orphaned proposal ops", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    const existing = await createItem(
      testDb(),
      owner,
      trip.id,
      event({ title: "Temp Stop", localDate: "2026-11-16", localTime: "10:00" }),
      NOW,
    );
    session.actor = owner;

    // Emit two apply_small_change calls in one response (plus prefix text across steps).
    queue.push(
      (_req, res) =>
        writeResponsesEvents(res, [
          {
            event: "response.output_text.delta",
            data: { type: "response.output_text.delta", delta: "First pass for you." },
          },
          {
            event: "response.output_item.done",
            data: {
              type: "response.output_item.done",
              output_index: 0,
              item: {
                id: "fc_1",
                type: "function_call",
                call_id: "call_small_1",
                name: "apply_small_change",
                arguments: JSON.stringify({
                  action: "add_item",
                  summary: "Added Coffee",
                  item: { type: "meal", title: "Coffee", localDate: "2026-11-16", localTime: "08:00" },
                }),
              },
            },
          },
          {
            event: "response.output_item.done",
            data: {
              type: "response.output_item.done",
              output_index: 1,
              item: {
                id: "fc_2",
                type: "function_call",
                call_id: "call_small_2",
                name: "apply_small_change",
                arguments: JSON.stringify({
                  action: "add_item",
                  summary: "Added Lunch",
                  item: { type: "meal", title: "Lunch", localDate: "2026-11-16", localTime: "12:30" },
                }),
              },
            },
          },
          { event: "response.completed", data: { type: "response.completed", response: { output: [] } } },
        ]),
      responsesText("I've added Coffee directly."),
    );

    const turnEvents = await readSseEvents(
      await chatRoute.POST(req("POST", { message: "Add coffee and lunch" }), ctx({ tripId: trip.id })),
    );
    const directEvents = turnEvents.filter((e) => e.type === "direct_change");
    expect(directEvents).toHaveLength(1);
    const doneEvt = turnEvents.find((e) => e.type === "done");
    expect(doneEvt?.type).toBe("done");
    if (doneEvt?.type === "done") {
      expect(doneEvt.message.content).toBe("First pass for you.\n\nI've added Coffee directly.");
    }
    // Second tool call received the direct_apply_limit error in the continuation request.
    const secondReqInput = seenRequests[seenRequests.length - 1]!.body.input as Array<Record<string, unknown>>;
    const secondToolOut = secondReqInput.find((m) => m.type === "function_call_output" && m.call_id === "call_small_2");
    expect(String(secondToolOut?.output ?? "")).toContain("direct_apply_limit");

    // Stage an update_item proposal, delete the target item manually, then apply -> op is auto-dismissed.
    queue.push(
      responsesToolCall("call_orphan", "propose_changes", {
        summary: "Adjust temp stop",
        ops: [{ kind: "update_item", itemId: existing.id, patch: { localTime: "11:00" } }],
      }),
      responsesText("Proposed adjusting Temp Stop."),
    );
    const propEvts = await readSseEvents(
      await chatRoute.POST(req("POST", { message: "Move Temp Stop" }), ctx({ tripId: trip.id })),
    );
    const prop = propEvts.find((e) => e.type === "proposal");
    if (prop?.type !== "proposal") throw new Error("Expected proposal");

    const { deleteItem } = await import("@/server/modules/items/items.service");
    await deleteItem(testDb(), owner, trip.id, existing.id, existing.version);

    const applyRes = await applyRoute.POST(req("POST", {}), ctx({ tripId: trip.id, proposalId: prop.proposal.id }));
    expect(applyRes.status).toBe(200);
    const applied = (await applyRes.json()) as ApplyProposalResponse;
    expect(applied.conflicts).toHaveLength(1);
    expect(applied.proposal.status).toBe("discarded");
    expect(applied.proposal.ops[0]?.status).toBe("dismissed");
  });

  it("clamps >8,000-char draft assistant replies so subsequent draft turns never fail with 422", async () => {
    session.actor = owner;
    const hugeReply = "Day 1 itinerary details. ".repeat(400); // > 9,000 chars
    expect(hugeReply.length).toBeGreaterThan(8000);
    queue.push(responsesText(hugeReply), responsesText("Shorter follow-up."));

    const turn1 = await readSseEvents(
      await draftRoute.POST(
        req("POST", {
          messages: [{ role: "user", content: "Write a very detailed 7-day Japan itinerary" }],
          draftTrip: {},
          draftItems: [],
        }),
      ),
    );
    const done1 = turn1.find((e) => e.type === "done");
    if (done1?.type !== "done") throw new Error("Expected done");
    expect(done1.message.content.length).toBe(8000);
    expect(done1.message.content.endsWith("…")).toBe(true);

    // Sending that exact returned assistant message back on turn 2 must pass validation (200, not 422).
    const turn2Res = await draftRoute.POST(
      req("POST", {
        messages: [
          { role: "user", content: "Write a very detailed 7-day Japan itinerary" },
          { role: "assistant", content: done1.message.content },
          { role: "user", content: "Now add Kyoto" },
        ],
        draftTrip: {},
        draftItems: [],
      }),
    );
    expect(turn2Res.status).toBe(200);
    const turn2 = await readSseEvents(turn2Res);
    expect(turn2.some((e) => e.type === "done")).toBe(true);
  });

  it("supports edit-before-apply overrides for add_item, update_item, and set_trip_details with CHAT-5 & role guards", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    await grant(trip.id, editor, "accepted", "editor");

    const bookedItem = await createItem(
      testDb(),
      owner,
      trip.id,
      {
        type: "lodging",
        title: "Hoshinoya Kyoto",
        location: "Arashiyama",
        notes: null,
        links: [],
        mapUrl: null,
        bookingStatus: "booked",
        bookingDueDate: null,
        plannedPrice: { amount: "900", currency: "USD", label: "quote" },
        paidPrice: null,
        confirmationRef: null,
        localDate: "2026-11-15",
        localTime: "15:00",
        timeZone: null,
        timeDisambiguation: null,
        durationMinutes: null,
      },
      NOW,
    );

    const editableItem = await createItem(
      testDb(),
      owner,
      trip.id,
      {
        type: "meal",
        title: "Ramen dinner",
        location: "Pontocho",
        notes: null,
        links: [],
        mapUrl: null,
        bookingStatus: "not_required",
        bookingDueDate: null,
        plannedPrice: null,
        paidPrice: null,
        confirmationRef: null,
        localDate: "2026-11-16",
        localTime: "18:30",
        timeZone: null,
        timeDisambiguation: null,
        durationMinutes: 60,
      },
      NOW,
    );

    session.actor = owner;
    queue.push(
      responsesToolCall("call_override_prop", "propose_changes", {
        summary: "Adjust trip details and stops",
        ops: [
          { kind: "set_trip_details", title: "AI Title", budget: { amount: "3000", currency: "USD" } },
          {
            kind: "add_item",
            item: {
              type: "activity",
              title: "AI Temple Walk",
              localDate: "2026-11-16",
              localTime: "09:00",
              durationMinutes: 90,
              location: "Higashiyama",
              bookingStatus: "not_required",
              plannedPrice: { amount: "20", currency: "USD" },
            },
          },
          { kind: "update_item", itemId: editableItem.id, patch: { localTime: "19:00" } },
          { kind: "update_item", itemId: bookedItem.id, patch: { notes: "Ask for river view" } },
          { kind: "delete_item", itemId: editableItem.id, reason: "Skip if full" },
        ],
      }),
      responsesText("Staged changes for review."),
    );

    const evts = await readSseEvents(
      await chatRoute.POST(req("POST", { message: "Stage editable proposals" }), ctx({ tripId: trip.id })),
    );
    const propEvt = evts.find((e) => e.type === "proposal");
    if (propEvt?.type !== "proposal") throw new Error("Expected proposal event");
    const proposal = propEvt.proposal;
    const tripOp = proposal.ops.find((o) => o.kind === "set_trip_details")!;
    const addOp = proposal.ops.find((o) => o.kind === "add_item")!;
    const updEditableOp = proposal.ops.find((o) => o.kind === "update_item" && o.itemId === editableItem.id)!;
    const updBookedOp = proposal.ops.find((o) => o.kind === "update_item" && o.itemId === bookedItem.id)!;
    const delOp = proposal.ops.find((o) => o.kind === "delete_item")!;

    // 1. Override without opId -> 422
    const noOpId = await applyRoute.POST(
      req("POST", { override: { tripDetails: { title: "No opId" } } }),
      ctx({ tripId: trip.id, proposalId: proposal.id }),
    );
    expect(noOpId.status).toBe(422);

    // 2. Mismatched override kind & delete_item override -> 422
    const mismatch = await applyRoute.POST(
      req("POST", { opId: addOp.opId, override: { patch: { title: "Wrong kind" } } }),
      ctx({ tripId: trip.id, proposalId: proposal.id }),
    );
    expect(mismatch.status).toBe(422);
    const onDelete = await applyRoute.POST(
      req("POST", { opId: delOp.opId, override: { patch: { title: "No" } } }),
      ctx({ tripId: trip.id, proposalId: proposal.id }),
    );
    expect(onDelete.status).toBe(422);

    // 3. Editor gets 403 on set_trip_details override
    session.actor = editor;
    const editorDenied = await applyRoute.POST(
      req("POST", { opId: tripOp.opId, override: { tripDetails: { title: "Editor hijack" } } }),
      ctx({ tripId: trip.id, proposalId: proposal.id }),
    );
    expect(editorDenied.status).toBe(403);

    // 4. Owner applies set_trip_details with edited override
    session.actor = owner;
    const tripRes = await applyRoute.POST(
      req("POST", {
        opId: tripOp.opId,
        override: { tripDetails: { title: "Kyoto Custom Title", budget: { amount: "4100", currency: "USD" } } },
      }),
      ctx({ tripId: trip.id, proposalId: proposal.id }),
    );
    expect(tripRes.status).toBe(200);
    const afterTrip = await getTripDetail(testDb(), owner, trip.id, NOW);
    expect(afterTrip.trip.title).toBe("Kyoto Custom Title");
    expect(afterTrip.trip.budget?.amount).toBe("4100");

    // 5. Apply add_item with edited override -> persists edited values as AI draft + estimate price
    const addRes = await applyRoute.POST(
      req("POST", {
        opId: addOp.opId,
        override: {
          item: {
            type: "activity",
            title: "Edited Sunrise Temple Walk",
            localDate: "2026-11-16",
            localTime: "07:15",
            durationMinutes: 120,
            location: "Kiyomizu-dera, Kyoto",
            bookingStatus: "needs_booking",
            notes: "Bring cash for entrance fee.",
            plannedPrice: { amount: "35", currency: "USD" },
          },
        },
      }),
      ctx({ tripId: trip.id, proposalId: proposal.id }),
    );
    expect(addRes.status).toBe(200);
    const addBody = (await addRes.json()) as ApplyProposalResponse;
    expect(addBody.appliedItemIds).toHaveLength(1);
    const afterAdd = await getTripDetail(testDb(), owner, trip.id, NOW);
    const created = afterAdd.items.find((i) => i.id === addBody.appliedItemIds[0])!;
    expect(created.title).toBe("Edited Sunrise Temple Walk");
    expect(created.localTime).toBe("07:15");
    expect(created.source).toBe("ai");
    expect(created.plannedPrice).toEqual({ amount: "35", currency: "USD", label: "estimate", source: "ai" });

    // 6. CHAT-5 Booked guard on update_item override -> 422 and op stays pending
    const bookedGuard = await applyRoute.POST(
      req("POST", {
        opId: updBookedOp.opId,
        override: { patch: { bookingStatus: "Not required", notes: "Try clearing booked" } },
      }),
      ctx({ tripId: trip.id, proposalId: proposal.id }),
    );
    expect(bookedGuard.status).toBe(422);
    const stillPending = await testDb()
      .selectFrom("trip_proposals")
      .selectAll()
      .where("id", "=", proposal.id)
      .executeTakeFirstOrThrow();
    const stillBookedOp = (stillPending.ops_json as Array<{ opId: string; status: string }>).find(
      (o) => o.opId === updBookedOp.opId,
    );
    expect(stillBookedOp?.status).toBe("pending");

    // 7. Apply update_item with edited override -> persists edited fields
    const updRes = await applyRoute.POST(
      req("POST", {
        opId: updEditableOp.opId,
        override: { patch: { title: "Late Ramen in Gion", localTime: "20:15", notes: "Counter seats" } },
      }),
      ctx({ tripId: trip.id, proposalId: proposal.id }),
    );
    expect(updRes.status).toBe(200);
    const afterUpd = await getTripDetail(testDb(), owner, trip.id, NOW);
    const updatedEditable = afterUpd.items.find((i) => i.id === editableItem.id)!;
    expect(updatedEditable.title).toBe("Late Ramen in Gion");
    expect(updatedEditable.localTime).toBe("20:15");
    expect(updatedEditable.notes).toBe("Counter seats");

    // 8. baseVersion conflict check still runs when item was mutated meanwhile (editableItem is now version 2)
    const staleDel = await applyRoute.POST(
      req("POST", { opId: delOp.opId }),
      ctx({ tripId: trip.id, proposalId: proposal.id }),
    );
    expect(staleDel.status).toBe(200);
    const staleDelBody = (await staleDel.json()) as ApplyProposalResponse;
    expect(staleDelBody.conflicts).toHaveLength(1);
  });

  it("rate-limits excessive chat turns with 429", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    session.actor = owner;
    for (let i = 0; i < 20; i++) {
      queue.push(responsesText(`ok ${i}`));
      const res = await chatRoute.POST(req("POST", { message: `msg ${i}` }), ctx({ tripId: trip.id }));
      expect(res.status).toBe(200);
      await res.text();
    }
    const limited = await chatRoute.POST(req("POST", { message: "too many" }), ctx({ tripId: trip.id }));
    expect(limited.status).toBe(429);
    expect((await limited.json()).error.code).toBe("rate_limited");
  });

  it("emits tool_status SSE frames before tool execution across trip and draft chat turns (CHAT-8)", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    session.actor = owner;

    // Trip chat: apply_small_change + propose_changes (including completed-output fallback without output_item.added)
    queue.push(
      responsesToolCall("call_small", "apply_small_change", {
        action: "add_item",
        summary: "Add morning coffee",
        item: {
          type: "meal",
          title: "Arsicault Coffee",
          localDate: "2026-11-16",
          localTime: "09:00",
          bookingStatus: "not_required",
        },
      }),
      (_req, res) =>
        writeResponsesEvents(res, [
          {
            event: "response.completed",
            data: {
              type: "response.completed",
              response: {
                output: [
                  {
                    type: "function_call",
                    call_id: "call_prop_completed",
                    name: "propose_changes",
                    arguments: JSON.stringify({
                      summary: "Add afternoon walk",
                      ops: [
                        {
                          kind: "add_item",
                          item: {
                            type: "activity",
                            title: "Presidio Walk",
                            localDate: "2026-11-16",
                            localTime: "14:00",
                            bookingStatus: "not_required",
                          },
                        },
                      ],
                    }),
                  },
                ],
              },
            },
          },
        ]),
      responsesText("Done!"),
    );

    const tripRes = await chatRoute.POST(
      req("POST", { message: "Add coffee and propose a walk" }),
      ctx({ tripId: trip.id }),
    );
    expect(tripRes.status).toBe(200);
    const tripEvents = await readSseEvents(tripRes);

    const applyingIdx = tripEvents.findIndex(
      (e) => e.type === "tool_status" && e.step === "applying_change" && e.detail === "Updating itinerary…",
    );
    const directIdx = tripEvents.findIndex((e) => e.type === "direct_change");
    const stagingIdx = tripEvents.findIndex(
      (e) =>
        e.type === "tool_status" &&
        e.step === "staging_proposal" &&
        e.detail === "Staging proposed changes on itinerary…",
    );
    const proposalIdx = tripEvents.findIndex((e) => e.type === "proposal");
    expect(applyingIdx).toBeGreaterThanOrEqual(0);
    expect(directIdx).toBeGreaterThan(applyingIdx);
    expect(stagingIdx).toBeGreaterThan(directIdx);
    expect(proposalIdx).toBeGreaterThan(stagingIdx);

    // Draft chat (/trips/new): updating_draft emitted before draft_proposal
    queue.push(
      responsesToolCall("call_draft", "propose_changes", {
        summary: "Draft Kyoto starter",
        ops: [
          {
            kind: "set_trip_details",
            title: "Kyoto Autumn",
            destination: "Kyoto, Japan",
            startDate: "2026-11-15",
            endDate: "2026-11-18",
            timeZone: "Asia/Tokyo",
          },
        ],
      }),
      responsesText("Drafted Kyoto."),
    );

    const draftRes = await draftRoute.POST(
      req("POST", {
        messages: [{ role: "user", content: "Plan 3 days in Kyoto" }],
        draftTrip: {},
        draftItems: [],
      }),
    );
    expect(draftRes.status).toBe(200);
    const draftEvents = await readSseEvents(draftRes);
    const draftStatusIdx = draftEvents.findIndex(
      (e) => e.type === "tool_status" && e.step === "updating_draft" && e.detail === "Updating draft trip preview…",
    );
    const draftPropIdx = draftEvents.findIndex((e) => e.type === "draft_proposal");
    expect(draftStatusIdx).toBeGreaterThanOrEqual(0);
    expect(draftPropIdx).toBeGreaterThan(draftStatusIdx);
  });

  it("supports Milestone 15 supersedeOpIds, proposalSummaries, uiContext + expenses/FX prompt context, and draft update/delete", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    const dinner = await createItem(
      testDb(),
      owner,
      trip.id,
      event({ title: "Gion Dinner", localDate: "2026-11-16", localTime: "18:30" }),
      NOW,
    );
    await createTripExpense(testDb(), owner, trip.id, {
      title: "JR Pass",
      category: "transport",
      amount: "290",
      currency: "USD",
      expenseDate: "2026-10-05",
      notes: null,
    });

    session.actor = owner;

    // 1. Stage initial pending proposal + verify GET /chat returns proposalSummaries and uiContext reaches prompt
    queue.push(
      responsesToolCall("call_p1", "propose_changes", {
        summary: "Push dinner to 19:00",
        ops: [{ kind: "update_item", itemId: dinner.id, patch: { localTime: "19:00" } }],
      }),
      responsesText("Staged dinner move."),
    );
    const r1 = await chatRoute.POST(
      req("POST", {
        message: "Move dinner to 19:00",
        uiContext: { activeView: "itinerary", activeDay: "2026-11-16" },
      }),
      ctx({ tripId: trip.id }),
    );
    expect(r1.status).toBe(200);
    const ev1 = await readSseEvents(r1);
    const prop1 = ev1.find((e) => e.type === "proposal");
    expect(prop1?.type).toBe("proposal");
    const op1Id = prop1 && prop1.type === "proposal" ? prop1.proposal.ops[0]!.opId : "";
    expect(op1Id).toBeTruthy();

    const firstPromptText = JSON.stringify(seenRequests[seenRequests.length - 1]!.body);
    expect(firstPromptText).toContain("Day 2 (2026-11-16)");
    expect(firstPromptText).toContain("JR Pass");

    const chatStateBeforeRes = await chatRoute.GET(req("GET"), ctx({ tripId: trip.id }));
    const chatStateBefore = (await chatStateBeforeRes.json()) as TripChatStateDTO;
    expect(chatStateBefore.proposalSummaries?.[prop1!.type === "proposal" ? prop1!.proposal.id : ""]).toMatchObject({
      status: "pending",
      summary: "Push dinner to 19:00",
      previewTitles: ["Gion Dinner"],
      totalCount: 1,
    });

    // 2. User asks to tweak in chat -> AI stages new proposal with supersedeOpIds: [op1Id], emitting proposal_updated
    queue.push(
      responsesToolCall("call_p2", "propose_changes", {
        summary: "Push dinner to 20:00",
        supersedeOpIds: [op1Id],
        ops: [{ kind: "update_item", itemId: dinner.id, patch: { localTime: "20:00" } }],
      }),
      responsesText("Updated to 20:00 instead."),
    );
    const r2 = await chatRoute.POST(req("POST", { message: "Actually make that 20:00" }), ctx({ tripId: trip.id }));
    expect(r2.status).toBe(200);
    const ev2 = await readSseEvents(r2);
    const updatedEv = ev2.find((e) => e.type === "proposal_updated");
    expect(updatedEv?.type).toBe("proposal_updated");
    if (updatedEv?.type === "proposal_updated") {
      expect(updatedEv.proposal.id).toBe(prop1!.type === "proposal" ? prop1!.proposal.id : "");
      expect(updatedEv.proposal.status).toBe("discarded");
      expect(updatedEv.proposal.ops[0]?.status).toBe("dismissed");
    }

    const chatStateAfterRes = await chatRoute.GET(req("GET"), ctx({ tripId: trip.id }));
    const chatStateAfter = (await chatStateAfterRes.json()) as TripChatStateDTO;
    expect(chatStateAfter.pendingProposals).toHaveLength(1);
    expect(chatStateAfter.pendingProposals[0]?.summary).toBe("Push dinner to 20:00");

    // 3. Draft chat (/trips/new): update_item and delete_item update persisted draft state
    queue.push(
      responsesToolCall("call_d1", "propose_changes", {
        summary: "Update & trim draft items",
        ops: [
          { kind: "update_item", itemId: "draft-op-1", patch: { localTime: "10:30" } },
          { kind: "delete_item", itemId: "draft-op-2", reason: "Not needed" },
        ],
      }),
      responsesText("Updated draft items."),
    );
    const draftEditRes = await draftRoute.POST(
      req("POST", {
        messages: [{ role: "user", content: "Move the first stop to 10:30 and remove the second" }],
        draftTrip: { destination: "Kyoto", startDate: "2026-11-15", endDate: "2026-11-18", timeZone: "Asia/Tokyo" },
        draftItems: [
          {
            opId: "draft-op-1",
            item: {
              type: "activity",
              title: "Kiyomizu-dera",
              bookingStatus: "not_required",
              localDate: "2026-11-16",
              localTime: "09:00",
              timeZone: null,
              durationMinutes: 90,
              location: "Kyoto",
              notes: null,
              links: [],
              plannedPrice: null,
            },
          },
          {
            opId: "draft-op-2",
            item: {
              type: "meal",
              title: "Extra Snack",
              bookingStatus: "not_required",
              localDate: "2026-11-16",
              localTime: "11:00",
              timeZone: null,
              durationMinutes: 45,
              location: null,
              notes: null,
              links: [],
              plannedPrice: null,
            },
          },
        ],
      }),
    );
    expect(draftEditRes.status).toBe(200);
    const draftEvents = await readSseEvents(draftEditRes);
    const dp = draftEvents.find((e) => e.type === "draft_proposal");
    expect(dp?.type).toBe("draft_proposal");
    if (dp?.type === "draft_proposal") {
      expect(dp.ops.map((o) => o.kind)).toEqual(["update_item", "delete_item"]);
    }
  });
});
