import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { sql, type Kysely } from "kysely";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as m0020 from "../../db/migrations/0020_ai_background_runs";
import type { Actor } from "@/server/auth/actor";
import { resetRateLimits } from "@/server/core/rate-limit";
import { getDashboard } from "@/server/modules/dashboard/dashboard.service";
import { encryptToken } from "@/server/modules/gmail/crypto";
import { createTrip, getTripDetail } from "@/server/modules/trips/trips.service";
import { aiStreamEventSchema, type AiStreamEvent, type TripChatStateDTO } from "@/shared/ai-chat";
import { grant, makeActor, NOW, reset, testDb, tripInput } from "./helpers";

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

const chatRoute = await import("@/app/api/trips/[tripId]/chat/route");
const streamRoute = await import("@/app/api/trips/[tripId]/chat/stream/route");
const cancelRoute = await import("@/app/api/trips/[tripId]/chat/runs/[runId]/cancel/route");

const ORIGIN = "http://localhost:3000";
const req = (
  method: string,
  path = "/api/trips/x/chat",
  body?: unknown,
  origin: string | null = ORIGIN,
  signal?: AbortSignal,
) =>
  new Request(`${ORIGIN}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(origin ? { origin } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
const ctx = <T extends object>(p: T) => ({ params: Promise.resolve(p) });

type MockReq = { path: string; body: Record<string, unknown> };
type MockStep = (req: MockReq, res: ServerResponse) => void;

let server: Server;
let mockOrigin = "";
let mockAiBaseUrl = "";
let queue: MockStep[] = [];
const seenRequests: MockReq[] = [];

function readBody(incoming: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    incoming.on("data", (c: Buffer) => chunks.push(c));
    incoming.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    incoming.on("error", reject);
  });
}

function writeResponsesEvents(res: ServerResponse, events: Array<{ event: string; data: unknown }>) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const e of events) {
    res.write(`event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`);
  }
  res.end();
}

function responsesToolCall(callId: string, name: string, args: unknown): MockStep {
  const argsJson = JSON.stringify(args);
  return (_req, res) =>
    writeResponsesEvents(res, [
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

function responsesText(text: string): MockStep {
  return (_req, res) =>
    writeResponsesEvents(res, [
      { event: "response.output_text.delta", data: { type: "response.output_text.delta", delta: text } },
      { event: "response.completed", data: { type: "response.completed", response: { output: [] } } },
    ]);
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

/** Reads SSE frames incrementally until `predicate` returns true, then stops reading. */
async function readSseUntil(res: Response, predicate: (events: AiStreamEvent[]) => boolean): Promise<AiStreamEvent[]> {
  if (!res.body) return [];
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const events: AiStreamEvent[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      let sep = buffer.indexOf("\n\n");
      while (sep !== -1) {
        const frame = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        const line = frame
          .split("\n")
          .find((l) => l.startsWith("data:"))
          ?.slice(5)
          .trim();
        if (line) {
          events.push(aiStreamEventSchema.parse(JSON.parse(line)));
          if (predicate(events)) return events;
        }
        sep = buffer.indexOf("\n\n");
      }
    }
    return events;
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Ignore already closed stream.
    }
    reader.releaseLock();
  }
}

async function waitFor(condition: () => Promise<boolean>, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`Timed out waiting after ${timeoutMs}ms`);
}

function clearInMemoryRuns() {
  const store = globalThis.__fnAiRuns;
  if (!store) return;
  for (const run of store.values()) {
    run.cancelledByUser = true;
    clearTimeout(run.safetyTimer);
    if (run.evictTimer) clearTimeout(run.evictTimer);
    run.controller.abort();
  }
  store.clear();
}

async function tableExists(name: string): Promise<boolean> {
  const row = await sql<{ exists: boolean }>`
    select exists (
      select 1 from information_schema.tables where table_schema = 'public' and table_name = ${name}
    ) as exists
  `.execute(testDb());
  return row.rows[0]?.exists === true;
}

let owner: Actor, coOwner: Actor, editor: Actor, viewer: Actor, stranger: Actor;

beforeAll(async () => {
  server = createServer(async (incoming, res) => {
    const path = incoming.url ?? "";
    if (path.startsWith("/gmail/v1/users/me/messages?")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ messages: [{ id: "msg_1" }] }));
      return;
    }
    if (path.startsWith("/gmail/v1/users/me/messages/msg_1")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          id: "msg_1",
          payload: {
            mimeType: "text/plain",
            headers: [
              { name: "Subject", value: "Hotel booking confirmed" },
              { name: "From", value: "reservations@example.com" },
              { name: "Date", value: "Mon, 01 Oct 2026 10:00:00 +0000" },
            ],
            body: { data: Buffer.from("Confirmed reservation REF-1234", "utf8").toString("base64url") },
          },
        }),
      );
      return;
    }

    const raw = await readBody(incoming);
    const parsed: MockReq = {
      path,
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
  mockOrigin = `http://127.0.0.1:${addr.port}`;
  mockAiBaseUrl = `${mockOrigin}/v1`;
});

afterAll(async () => {
  clearInMemoryRuns();
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
});

beforeEach(async () => {
  clearInMemoryRuns();
  await reset();
  resetRateLimits();
  queue = [];
  seenRequests.length = 0;
  owner = await makeActor("owner@example.com", "Link");
  coOwner = await makeActor("coowner@example.com", "Maya");
  editor = await makeActor("editor@example.com", "Alex");
  viewer = await makeActor("viewer@example.com", "Sam");
  stranger = await makeActor("stranger@example.com", "Eve");
  session.actor = null;
  vi.stubEnv("AI_BASE_URL", mockAiBaseUrl);
  vi.stubEnv("AI_API_KEY", "test-key");
  vi.stubEnv("AI_MODEL", "gpt-5.4");
  vi.stubEnv("AI_API_MODE", "responses");
  vi.stubEnv("GMAIL_API_BASE_URL", `${mockOrigin}/gmail/v1`);
  vi.stubEnv("TOKEN_ENCRYPTION_KEY", "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef");
});

afterEach(() => {
  clearInMemoryRuns();
  vi.unstubAllEnvs();
});

describe("0020_ai_background_runs migration & constraints", () => {
  it("enforces partial unique index, status check, cascades, set-null, and clean down/up", async () => {
    expect(await tableExists("trip_ai_runs")).toBe(true);

    const t1 = await createTrip(testDb(), owner, tripInput, NOW);
    const t2 = await createTrip(testDb(), owner, { ...tripInput, title: "Osaka" }, NOW);

    const msg = await testDb()
      .insertInto("trip_chat_messages")
      .values({ trip_id: t1.id, user_id: editor.userId, role: "user", content: "Plan day 1" })
      .returning(["id"])
      .executeTakeFirstOrThrow();

    await expect(
      sql`insert into trip_ai_runs (trip_id, status) values (${t1.id}, 'bogus')`.execute(testDb()),
    ).rejects.toMatchObject({ code: "23514" });

    // Historical completed runs + 1 running row on t1 allowed; concurrent running on t2 allowed.
    await testDb().insertInto("trip_ai_runs").values({ trip_id: t1.id, status: "completed" }).execute();
    await testDb().insertInto("trip_ai_runs").values({ trip_id: t1.id, status: "cancelled" }).execute();
    const running1 = await testDb()
      .insertInto("trip_ai_runs")
      .values({ trip_id: t1.id, user_id: editor.userId, user_message_id: msg.id, status: "running" })
      .returning(["id"])
      .executeTakeFirstOrThrow();
    await testDb().insertInto("trip_ai_runs").values({ trip_id: t2.id, status: "running" }).execute();

    // Second running row on same trip violates partial unique index trip_ai_runs_one_running_per_trip.
    await expect(
      testDb().insertInto("trip_ai_runs").values({ trip_id: t1.id, status: "running" }).execute(),
    ).rejects.toMatchObject({ code: "23505" });

    // Deleting user & message sets FKs to null without deleting the run row.
    await testDb().deleteFrom("User").where("id", "=", editor.userId).execute();
    await testDb().deleteFrom("trip_chat_messages").where("id", "=", msg.id).execute();
    const afterSetNull = await testDb()
      .selectFrom("trip_ai_runs")
      .select(["user_id", "user_message_id"])
      .where("id", "=", running1.id)
      .executeTakeFirstOrThrow();
    expect(afterSetNull).toEqual({ user_id: null, user_message_id: null });

    // Deleting trip cascades to trip_ai_runs.
    await testDb().deleteFrom("trips").where("id", "=", t1.id).execute();
    const remainingT1 = await testDb().selectFrom("trip_ai_runs").select("id").where("trip_id", "=", t1.id).execute();
    expect(remainingT1).toEqual([]);

    // down() and up() reverse and reapply cleanly.
    const rawDb = testDb() as unknown as Kysely<unknown>;
    await m0020.down(rawDb);
    try {
      expect(await tableExists("trip_ai_runs")).toBe(false);
    } finally {
      await m0020.up(rawDb);
    }
    expect(await tableExists("trip_ai_runs")).toBe(true);
  });
});

describe("Background AI planner runs (CHAT-9)", () => {
  it("survives foreground client disconnect, completes in background, persists proposal, and bumps trips.version", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    const initialDetail = await getTripDetail(testDb(), owner, trip.id, NOW);
    const initialVersion = initialDetail.trip.version;

    let releaseSecondStep!: () => void;
    const secondStepGate = new Promise<void>((resolve) => {
      releaseSecondStep = resolve;
    });
    let secondReqArrived!: () => void;
    const secondReqSeen = new Promise<void>((resolve) => {
      secondReqArrived = resolve;
    });

    queue = [
      responsesToolCall("call_prop", "propose_changes", {
        summary: "Add dinner in Gion",
        ops: [
          {
            kind: "add_item",
            item: {
              type: "meal",
              title: "Dinner in Gion",
              localDate: "2026-10-02",
              localTime: "19:00",
            },
          },
        ],
      }),
      (_req, res) => {
        secondReqArrived();
        void secondStepGate.then(() => {
          writeResponsesEvents(res, [
            {
              event: "response.output_text.delta",
              data: { type: "response.output_text.delta", delta: "Staged dinner for you." },
            },
            { event: "response.completed", data: { type: "response.completed", response: { output: [] } } },
          ]);
        });
      },
    ];

    session.actor = owner;
    const abortCtrl = new AbortController();
    const postRes = await chatRoute.POST(
      req("POST", `/api/trips/${trip.id}/chat`, { message: "Add a dinner in Gion" }, ORIGIN, abortCtrl.signal),
      ctx({ tripId: trip.id }),
    );
    expect(postRes.status).toBe(200);

    // Read run_started and tool_status, then abort client 1 mid-turn!
    const earlyEvents = await readSseUntil(postRes, (evs) => evs.some((e) => e.type === "proposal"));
    const started = earlyEvents.find((e) => e.type === "run_started");
    expect(started?.type).toBe("run_started");
    const runId = started && started.type === "run_started" ? started.runId : "";

    await secondReqSeen;
    abortCtrl.abort();

    // Release the mock provider after client disconnect.
    releaseSecondStep();

    await waitFor(async () => {
      const row = await testDb().selectFrom("trip_ai_runs").select("status").where("id", "=", runId).executeTakeFirst();
      return row?.status === "completed";
    });

    const runRow = await testDb()
      .selectFrom("trip_ai_runs")
      .selectAll()
      .where("id", "=", runId)
      .executeTakeFirstOrThrow();
    expect(runRow.status).toBe("completed");
    expect(runRow.assistant_message_id).toBeTruthy();
    expect(runRow.finished_at).toBeTruthy();

    const chatState = (await (await chatRoute.GET(req("GET"), ctx({ tripId: trip.id }))).json()) as TripChatStateDTO;
    expect(chatState.activeRun).toBeNull();
    expect(chatState.messages.map((m) => [m.role, m.content])).toEqual([
      ["user", "Add a dinner in Gion"],
      ["assistant", "Staged dinner for you."],
    ]);
    expect(chatState.pendingProposals).toHaveLength(1);
    expect(chatState.pendingProposals[0]!.summary).toBe("Add dinner in Gion");

    const afterDetail = await getTripDetail(testDb(), owner, trip.id, NOW);
    expect(afterDetail.trip.version).toBeGreaterThan(initialVersion);
    expect(afterDetail.activeAiRun).toBeNull();
  });

  it("replays buffered progress/text and streams live completion on GET /chat/stream reconnect", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    await grant(trip.id, editor, "accepted", "editor");

    let releaseTail!: () => void;
    const tailGate = new Promise<void>((resolve) => {
      releaseTail = resolve;
    });
    let firstDeltaFlushed!: () => void;
    const firstDeltaSeen = new Promise<void>((resolve) => {
      firstDeltaFlushed = resolve;
    });

    queue = [
      responsesToolCall("call_prop_2", "propose_changes", {
        summary: "Add shrine visit",
        ops: [{ kind: "add_item", item: { type: "activity", title: "Fushimi Inari", localDate: "2026-10-02" } }],
      }),
      (_req, res) => {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(
          `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: "First half " })}\n\n`,
        );
        firstDeltaFlushed();
        void tailGate.then(() => {
          res.write(
            `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: "second half!" })}\n\n`,
          );
          res.write(
            `event: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response: { output: [] } })}\n\n`,
          );
          res.end();
        });
      },
    ];

    session.actor = owner;
    const client1Abort = new AbortController();
    const postRes = await chatRoute.POST(
      req("POST", `/api/trips/${trip.id}/chat`, { message: "Add a shrine visit" }, ORIGIN, client1Abort.signal),
      ctx({ tripId: trip.id }),
    );
    await firstDeltaSeen;
    const client1Events = await readSseUntil(postRes, (evs) =>
      evs.some((e) => e.type === "token" && e.text.includes("First half")),
    );
    const runId = (
      client1Events.find((e) => e.type === "run_started") as Extract<AiStreamEvent, { type: "run_started" }>
    ).runId;
    client1Abort.abort();

    // Editor inspects GET /chat, getTripDetail, and getDashboard while run is active.
    session.actor = editor;
    const chatState = (await (await chatRoute.GET(req("GET"), ctx({ tripId: trip.id }))).json()) as TripChatStateDTO;
    expect(chatState.activeRun).toMatchObject({
      id: runId,
      status: "running",
      currentStep: "staging_proposal",
      canStream: true,
      canCancel: true,
    });
    const detail = await getTripDetail(testDb(), editor, trip.id, NOW);
    expect(detail.activeAiRun?.id).toBe(runId);
    const dash = await getDashboard(testDb(), editor, NOW);
    expect(dash.trips.find((t) => t.id === trip.id)?.aiRunning).toBe(true);

    // Client 2 (owner) reconnects via GET /chat/stream mid-run.
    session.actor = owner;
    const streamRes = await streamRoute.GET(req("GET", `/api/trips/${trip.id}/chat/stream`), ctx({ tripId: trip.id }));
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get("cache-control")).toContain("no-store");

    // Release the rest of the response after Client 2 attached.
    releaseTail();
    const replayedAndLive = await readSseEvents(streamRes);
    expect(replayedAndLive.map((e) => e.type)).toEqual([
      "run_started",
      "tool_status",
      "token",
      "proposal",
      "token",
      "done",
    ]);
    expect(
      replayedAndLive
        .filter((e) => e.type === "token")
        .map((e) => (e.type === "token" ? e.text : ""))
        .join(""),
    ).toBe("First half second half!");

    // Reconnecting with ?runId= within the 15s post-finish window replays terminal state cleanly.
    const postFinishRes = await streamRoute.GET(
      req("GET", `/api/trips/${trip.id}/chat/stream?runId=${runId}`),
      ctx({ tripId: trip.id }),
    );
    expect(postFinishRes.status).toBe(200);
    const postFinishEvents = await readSseEvents(postFinishRes);
    expect(postFinishEvents[0]).toEqual({ type: "run_started", runId });
    expect(postFinishEvents[postFinishEvents.length - 1]?.type).toBe("done");

    // Without ?runId= when nothing is running, returns 204 No Content with no-store.
    const idleStreamRes = await streamRoute.GET(
      req("GET", `/api/trips/${trip.id}/chat/stream`),
      ctx({ tripId: trip.id }),
    );
    expect(idleStreamRes.status).toBe(204);
    expect(idleStreamRes.headers.get("cache-control")).toContain("no-store");
  });

  it("cancels explicitly via POST .../cancel and DELETE /chat, and unlocks the trip for subsequent runs", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    const beforeVersion = (await getTripDetail(testDb(), owner, trip.id, NOW)).trip.version;

    let providerReqArrived!: () => void;
    const providerSeen = new Promise<void>((resolve) => {
      providerReqArrived = resolve;
    });

    queue = [
      (_req, res) => {
        providerReqArrived();
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(
          `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: "Working..." })}\n\n`,
        );
        // Keep open until cancelled.
      },
      responsesText("Fresh reply after cancel"),
    ];

    session.actor = owner;
    const postRes = await chatRoute.POST(
      req("POST", `/api/trips/${trip.id}/chat`, { message: "Slow prompt" }),
      ctx({ tripId: trip.id }),
    );
    await providerSeen;
    const initialEvents = await readSseUntil(postRes, (evs) => evs.some((e) => e.type === "token"));
    const runId = (
      initialEvents.find((e) => e.type === "run_started") as Extract<AiStreamEvent, { type: "run_started" }>
    ).runId;

    // Attach a listener on /chat/stream to confirm { type: "cancelled" } is emitted.
    const subRes = await streamRoute.GET(req("GET", `/api/trips/${trip.id}/chat/stream`), ctx({ tripId: trip.id }));
    const subEventsPromise = readSseEvents(subRes);

    const cancelRes = await cancelRoute.POST(
      req("POST", `/api/trips/${trip.id}/chat/runs/${runId}/cancel`),
      ctx({ tripId: trip.id, runId }),
    );
    expect(cancelRes.status).toBe(200);
    expect(await cancelRes.json()).toEqual({ cancelled: true, runId });

    const subEvents = await subEventsPromise;
    expect(subEvents[subEvents.length - 1]).toEqual({ type: "cancelled", runId });

    const cancelledRow = await testDb()
      .selectFrom("trip_ai_runs")
      .select(["status", "finished_at", "assistant_message_id"])
      .where("id", "=", runId)
      .executeTakeFirstOrThrow();
    expect(cancelledRow.status).toBe("cancelled");
    expect(cancelledRow.finished_at).toBeTruthy();
    expect(cancelledRow.assistant_message_id).toBeNull();

    const afterCancelDetail = await getTripDetail(testDb(), owner, trip.id, NOW);
    expect(afterCancelDetail.trip.version).toBeGreaterThan(beforeVersion);
    expect(afterCancelDetail.activeAiRun).toBeNull();

    // No broken assistant half-message persisted.
    const state = (await (await chatRoute.GET(req("GET"), ctx({ tripId: trip.id }))).json()) as TripChatStateDTO;
    expect(state.messages.map((m) => m.role)).toEqual(["user"]);

    // New run starts immediately afterwards.
    const nextRes = await chatRoute.POST(
      req("POST", `/api/trips/${trip.id}/chat`, { message: "Try again" }),
      ctx({ tripId: trip.id }),
    );
    expect(nextRes.status).toBe(200);
    const nextEvents = await readSseEvents(nextRes);
    expect(nextEvents.find((e) => e.type === "done")).toBeTruthy();

    // Also test DELETE /chat cancels an active run and clears messages cleanly.
    let slow2Arrived!: () => void;
    const slow2Seen = new Promise<void>((resolve) => {
      slow2Arrived = resolve;
    });
    queue = [
      (_req, res) => {
        slow2Arrived();
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(
          `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: "In progress" })}\n\n`,
        );
      },
    ];
    const slow2Res = await chatRoute.POST(
      req("POST", `/api/trips/${trip.id}/chat`, { message: "Before clear" }),
      ctx({ tripId: trip.id }),
    );
    await slow2Seen;
    const slow2Events = await readSseUntil(slow2Res, (evs) => evs.some((e) => e.type === "token"));
    const slow2RunId = (
      slow2Events.find((e) => e.type === "run_started") as Extract<AiStreamEvent, { type: "run_started" }>
    ).runId;
    const beforeDeleteVersion = (await getTripDetail(testDb(), owner, trip.id, NOW)).trip.version;

    const delRes = await chatRoute.DELETE(req("DELETE", `/api/trips/${trip.id}/chat`), ctx({ tripId: trip.id }));
    expect(delRes.status).toBe(204);

    const afterDeleteDetail = await getTripDetail(testDb(), owner, trip.id, NOW);
    expect(afterDeleteDetail.trip.version).toBeGreaterThan(beforeDeleteVersion);
    expect(afterDeleteDetail.activeAiRun).toBeNull();

    const slow2Row = await testDb()
      .selectFrom("trip_ai_runs")
      .select("status")
      .where("id", "=", slow2RunId)
      .executeTakeFirstOrThrow();
    expect(slow2Row.status).toBe("cancelled");
    const clearedState = (await (await chatRoute.GET(req("GET"), ctx({ tripId: trip.id }))).json()) as TripChatStateDTO;
    expect(clearedState.messages).toEqual([]);
    expect(clearedState.activeRun).toBeNull();
  });

  it("enforces single-run 409 lock without leaving an orphan duplicate user message", async () => {
    const trip1 = await createTrip(testDb(), owner, tripInput, NOW);
    const trip2 = await createTrip(testDb(), owner, { ...tripInput, title: "Tokyo" }, NOW);

    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let firstArrived!: () => void;
    const firstSeen = new Promise<void>((resolve) => {
      firstArrived = resolve;
    });

    queue = [
      (_req, res) => {
        firstArrived();
        void firstGate.then(() => {
          writeResponsesEvents(res, [
            { event: "response.output_text.delta", data: { type: "response.output_text.delta", delta: "Done 1" } },
            { event: "response.completed", data: { type: "response.completed", response: { output: [] } } },
          ]);
        });
      },
      responsesText("Done 2"),
    ];

    session.actor = owner;
    const res1 = await chatRoute.POST(
      req("POST", `/api/trips/${trip1.id}/chat`, { message: "First message" }),
      ctx({ tripId: trip1.id }),
    );
    await firstSeen;

    // Concurrent POST on same trip returns 409 ai_run_in_progress and rolls back duplicate user message.
    const resDup = await chatRoute.POST(
      req("POST", `/api/trips/${trip1.id}/chat`, { message: "Duplicate while running" }),
      ctx({ tripId: trip1.id }),
    );
    expect(resDup.status).toBe(409);
    expect((await resDup.json()).error.code).toBe("ai_run_in_progress");

    const userMsgs = await testDb()
      .selectFrom("trip_chat_messages")
      .select("content")
      .where("trip_id", "=", trip1.id)
      .where("role", "=", "user")
      .execute();
    expect(userMsgs).toEqual([{ content: "First message" }]);

    // Another trip can run concurrently.
    const resOtherTrip = await chatRoute.POST(
      req("POST", `/api/trips/${trip2.id}/chat`, { message: "Plan Tokyo" }),
      ctx({ tripId: trip2.id }),
    );
    expect(resOtherTrip.status).toBe(200);
    expect((await readSseEvents(resOtherTrip)).some((e) => e.type === "done")).toBe(true);

    releaseFirst();
    expect((await readSseEvents(res1)).some((e) => e.type === "done")).toBe(true);
  });

  it("reconciles orphaned and stale (>5m) running DB rows to failed and unlocks the trip", async () => {
    const trip1 = await createTrip(testDb(), owner, tripInput, NOW);
    const trip2 = await createTrip(testDb(), owner, { ...tripInput, title: "Sapporo" }, NOW);
    const v1Before = (await getTripDetail(testDb(), owner, trip1.id, NOW)).trip.version;
    const v2Before = (await getTripDetail(testDb(), owner, trip2.id, NOW)).trip.version;

    // Orphaned running row (not in globalThis.__fnAiRuns).
    const orphan = await testDb()
      .insertInto("trip_ai_runs")
      .values({ trip_id: trip1.id, user_id: owner.userId, status: "running", current_step: "staging_proposal" })
      .returning(["id"])
      .executeTakeFirstOrThrow();

    // Stale running row (>5 min old updated_at).
    const sixMinAgo = new Date(Date.now() - 6 * 60_000);
    const stale = await testDb()
      .insertInto("trip_ai_runs")
      .values({
        trip_id: trip2.id,
        user_id: owner.userId,
        status: "running",
        started_at: sixMinAgo,
        updated_at: sixMinAgo,
      })
      .returning(["id"])
      .executeTakeFirstOrThrow();

    session.actor = owner;
    const chatState = (await (await chatRoute.GET(req("GET"), ctx({ tripId: trip1.id }))).json()) as TripChatStateDTO;
    expect(chatState.activeRun).toBeNull();

    const orphanAfter = await testDb()
      .selectFrom("trip_ai_runs")
      .select(["status", "error_message", "finished_at"])
      .where("id", "=", orphan.id)
      .executeTakeFirstOrThrow();
    expect(orphanAfter.status).toBe("failed");
    expect(orphanAfter.error_message).toBeTruthy();
    expect(orphanAfter.finished_at).toBeTruthy();

    // getTripDetail also reconciles trip2 and bumps its version.
    const detail2 = await getTripDetail(testDb(), owner, trip2.id, NOW);
    expect(detail2.activeAiRun).toBeNull();
    expect(detail2.trip.version).toBeGreaterThan(v2Before);
    const staleAfter = await testDb()
      .selectFrom("trip_ai_runs")
      .select("status")
      .where("id", "=", stale.id)
      .executeTakeFirstOrThrow();
    expect(staleAfter.status).toBe("failed");

    const detail1 = await getTripDetail(testDb(), owner, trip1.id, NOW);
    expect(detail1.trip.version).toBeGreaterThan(v1Before);

    // Trip 1 is unlocked and accepts a new run.
    queue = [responsesText("Recovered cleanly")];
    const newRunRes = await chatRoute.POST(
      req("POST", `/api/trips/${trip1.id}/chat`, { message: "Hello again" }),
      ctx({ tripId: trip1.id }),
    );
    expect(newRunRes.status).toBe(200);
    expect((await readSseEvents(newRunRes)).some((e) => e.type === "done")).toBe(true);
  });

  it("enforces viewer 403, stranger 404, Origin checks, and Gmail creator isolation", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    await grant(trip.id, coOwner, "accepted", "owner");
    await grant(trip.id, editor, "accepted", "editor");
    await grant(trip.id, viewer, "accepted", "viewer");

    // Give owner an encrypted Gmail connection so Gmail tools are active.
    await testDb()
      .insertInto("user_gmail_connections")
      .values({
        user_id: owner.userId,
        gmail_email: "owner@gmail.com",
        access_token_enc: encryptToken("access-tok"),
        refresh_token_enc: encryptToken("refresh-tok"),
        access_expires_at: new Date(Date.now() + 3600_000),
        status: "active",
      })
      .execute();

    let releaseAfterSearch!: () => void;
    const afterSearchGate = new Promise<void>((resolve) => {
      releaseAfterSearch = resolve;
    });
    let secondCallArrived!: () => void;
    const secondCallSeen = new Promise<void>((resolve) => {
      secondCallArrived = resolve;
    });

    queue = [
      responsesToolCall("call_gmail", "search_gmail_bookings", { query: "Kyoto hotel" }),
      (_req, res) => {
        secondCallArrived();
        void afterSearchGate.then(() => {
          writeResponsesEvents(res, [
            {
              event: "response.output_text.delta",
              data: { type: "response.output_text.delta", delta: "Found 1 email." },
            },
            { event: "response.completed", data: { type: "response.completed", response: { output: [] } } },
          ]);
        });
      },
    ];

    session.actor = owner;
    const ownerAbort = new AbortController();
    const postRes = await chatRoute.POST(
      req("POST", `/api/trips/${trip.id}/chat`, { message: "Check my Gmail bookings" }, ORIGIN, ownerAbort.signal),
      ctx({ tripId: trip.id }),
    );
    const earlyEvents = await readSseUntil(postRes, (evs) =>
      evs.some((e) => e.type === "tool_status" && e.step === "searching_gmail"),
    );
    const runId = (earlyEvents.find((e) => e.type === "run_started") as Extract<AiStreamEvent, { type: "run_started" }>)
      .runId;
    await secondCallSeen;
    ownerAbort.abort();

    // Viewer: 403 on stream/cancel/chat, activeAiRun is null, aiRunning is absent.
    session.actor = viewer;
    expect(
      (await streamRoute.GET(req("GET", `/api/trips/${trip.id}/chat/stream`), ctx({ tripId: trip.id }))).status,
    ).toBe(403);
    expect(
      (
        await cancelRoute.POST(
          req("POST", `/api/trips/${trip.id}/chat/runs/${runId}/cancel`),
          ctx({ tripId: trip.id, runId }),
        )
      ).status,
    ).toBe(403);
    const viewerDetail = await getTripDetail(testDb(), viewer, trip.id, NOW);
    expect(viewerDetail.activeAiRun).toBeNull();
    const viewerDash = await getDashboard(testDb(), viewer, NOW);
    expect("aiRunning" in viewerDash.trips.find((t) => t.id === trip.id)!).toBe(false);

    // Stranger: 404 on stream and cancel.
    session.actor = stranger;
    expect(
      (await streamRoute.GET(req("GET", `/api/trips/${trip.id}/chat/stream`), ctx({ tripId: trip.id }))).status,
    ).toBe(404);
    expect(
      (
        await cancelRoute.POST(
          req("POST", `/api/trips/${trip.id}/chat/runs/${runId}/cancel`),
          ctx({ tripId: trip.id, runId }),
        )
      ).status,
    ).toBe(404);

    // Bad Origin on cancel -> 403.
    session.actor = owner;
    expect(
      (
        await cancelRoute.POST(
          req("POST", `/api/trips/${trip.id}/chat/runs/${runId}/cancel`, undefined, "https://evil.example"),
          ctx({ tripId: trip.id, runId }),
        )
      ).status,
    ).toBe(403);

    // Editor B: sees canStream: false and canCancel: false, gets 403 on /chat/stream and .../cancel.
    session.actor = editor;
    const editorChat = (await (await chatRoute.GET(req("GET"), ctx({ tripId: trip.id }))).json()) as TripChatStateDTO;
    expect(editorChat.activeRun).toMatchObject({ id: runId, canStream: false, canCancel: false });
    expect(
      (await streamRoute.GET(req("GET", `/api/trips/${trip.id}/chat/stream`), ctx({ tripId: trip.id }))).status,
    ).toBe(403);
    expect(
      (
        await cancelRoute.POST(
          req("POST", `/api/trips/${trip.id}/chat/runs/${runId}/cancel`),
          ctx({ tripId: trip.id, runId }),
        )
      ).status,
    ).toBe(403);

    // Co-owner C: sees canStream: false and canCancel: true, gets 403 on /chat/stream, but CAN cancel.
    session.actor = coOwner;
    const coOwnerChat = (await (await chatRoute.GET(req("GET"), ctx({ tripId: trip.id }))).json()) as TripChatStateDTO;
    expect(coOwnerChat.activeRun).toMatchObject({ id: runId, canStream: false, canCancel: true });
    expect(
      (await streamRoute.GET(req("GET", `/api/trips/${trip.id}/chat/stream`), ctx({ tripId: trip.id }))).status,
    ).toBe(403);
    const coOwnerCancel = await cancelRoute.POST(
      req("POST", `/api/trips/${trip.id}/chat/runs/${runId}/cancel`),
      ctx({ tripId: trip.id, runId }),
    );
    expect(coOwnerCancel.status).toBe(200);
    expect(await coOwnerCancel.json()).toEqual({ cancelled: true, runId });

    releaseAfterSearch();
  });

  it("bumps trips.version and dashboard revision on run start, and refuses cancel after completion", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    await grant(trip.id, editor, "accepted", "editor");

    const beforeTripDetail = await getTripDetail(testDb(), editor, trip.id, NOW);
    const beforeDashboard = await getDashboard(testDb(), editor, NOW);

    let releaseRun!: () => void;
    const runGate = new Promise<void>((resolve) => {
      releaseRun = resolve;
    });
    let runArrived!: () => void;
    const runSeen = new Promise<void>((resolve) => {
      runArrived = resolve;
    });

    queue = [
      (_req, res) => {
        runArrived();
        void runGate.then(() => {
          writeResponsesEvents(res, [
            { event: "response.output_text.delta", data: { type: "response.output_text.delta", delta: "Finished!" } },
            { event: "response.completed", data: { type: "response.completed", response: { output: [] } } },
          ]);
        });
      },
    ];

    session.actor = owner;
    const postRes = await chatRoute.POST(
      req("POST", `/api/trips/${trip.id}/chat`, { message: "Check start version bump" }),
      ctx({ tripId: trip.id }),
    );
    await runSeen;
    const earlyEvents = await readSseUntil(postRes, (evs) => evs.some((e) => e.type === "run_started"));
    const runId = (earlyEvents.find((e) => e.type === "run_started") as Extract<AiStreamEvent, { type: "run_started" }>)
      .runId;

    // Immediately while still running, trips.version and dashboard revision have moved for co-editors.
    const duringTripDetail = await getTripDetail(testDb(), editor, trip.id, NOW);
    const duringDashboard = await getDashboard(testDb(), editor, NOW);
    expect(duringTripDetail.trip.version).toBeGreaterThan(beforeTripDetail.trip.version);
    expect(duringTripDetail.activeAiRun?.id).toBe(runId);
    expect(duringDashboard.revision).not.toBe(beforeDashboard.revision);
    expect(duringDashboard.trips.find((t) => t.id === trip.id)?.aiRunning).toBe(true);

    // Let the run finish cleanly.
    releaseRun();
    await waitFor(async () => {
      const row = await testDb().selectFrom("trip_ai_runs").select("status").where("id", "=", runId).executeTakeFirst();
      return row?.status === "completed";
    });

    // Cancel arriving after completion never overwrites completed status or assistant_message_id.
    const lateCancelRes = await cancelRoute.POST(
      req("POST", `/api/trips/${trip.id}/chat/runs/${runId}/cancel`),
      ctx({ tripId: trip.id, runId }),
    );
    expect(lateCancelRes.status).toBe(200);
    expect(await lateCancelRes.json()).toEqual({ cancelled: false, runId });

    const finalRunRow = await testDb()
      .selectFrom("trip_ai_runs")
      .select(["status", "assistant_message_id"])
      .where("id", "=", runId)
      .executeTakeFirstOrThrow();
    expect(finalRunRow.status).toBe("completed");
    expect(finalRunRow.assistant_message_id).toBeTruthy();
  });
});
