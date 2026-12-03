import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { sql, type Kysely } from "kysely";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as m0021 from "../../db/migrations/0021_draft_ai_runs";
import type { Actor } from "@/server/auth/actor";
import { resetRateLimits } from "@/server/core/rate-limit";
import { getDashboard, getDashboardRevision } from "@/server/modules/dashboard/dashboard.service";
import { getTripDetail } from "@/server/modules/trips/trips.service";
import {
  aiStreamEventSchema,
  type AiStreamEvent,
  type NewTripDraftStateDTO,
  type PersistedNewTripDraft,
} from "@/shared/ai-chat";
import { makeActor, NOW, reset, testDb, tripInput } from "./helpers";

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

const draftStateRoute = await import("@/app/api/ai/draft/route");
const draftChatRoute = await import("@/app/api/ai/chat/draft/route");
const draftStreamRoute = await import("@/app/api/ai/chat/draft/stream/route");
const draftCancelRoute = await import("@/app/api/ai/chat/draft/runs/[runId]/cancel/route");
const tripsRoute = await import("@/app/api/trips/route");

const ORIGIN = "http://localhost:3000";
const req = (method: string, path: string, body?: unknown, origin: string | null = ORIGIN, signal?: AbortSignal) =>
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
let queue: MockStep[] = [];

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
      // Ignore closed stream.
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

function clearInMemoryDraftRuns() {
  const store = globalThis.__fnDraftAiRuns;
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

const sampleDraft: PersistedNewTripDraft = {
  title: "Manual Title",
  destination: "",
  startDate: "",
  endDate: "",
  chosenZone: null,
  zoneTouched: false,
  place: null,
  budgetAmount: "",
  budgetCurrency: "USD",
  touchedFields: ["title"],
  proposedDetails: null,
  draftItems: [],
  messages: [{ role: "user", content: "Plan 3 days in Kyoto" }],
};

let owner: Actor, otherOwner: Actor, viewer: Actor;

beforeAll(async () => {
  server = createServer(async (incoming, res) => {
    await readBody(incoming);
    const step = queue.shift();
    if (!step) {
      res.writeHead(500).end("Unexpected AI request");
      return;
    }
    step({ path: incoming.url ?? "", body: {} }, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind mock server");
  mockOrigin = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  clearInMemoryDraftRuns();
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
});

beforeEach(async () => {
  clearInMemoryDraftRuns();
  await reset();
  resetRateLimits();
  queue = [];
  vi.stubEnv("TRIP_OWNER_EMAILS", "owner@example.com,second-owner@example.com");
  vi.stubEnv("AI_BASE_URL", `${mockOrigin}/v1`);
  vi.stubEnv("AI_API_KEY", "test-key");
  vi.stubEnv("AI_MODEL", "gpt-5.4");
  vi.stubEnv("AI_API_MODE", "responses");
  owner = await makeActor("owner@example.com", "Link");
  otherOwner = await makeActor("second-owner@example.com", "Maya");
  viewer = await makeActor("viewer@example.com", "Sam");
  session.actor = null;
});

afterEach(() => {
  clearInMemoryDraftRuns();
  vi.unstubAllEnvs();
});

describe("0021_draft_ai_runs migration & constraints", () => {
  it("enforces partial unique index, status check, user cascade delete, and clean down/up", async () => {
    expect(await tableExists("user_trip_drafts")).toBe(true);
    expect(await tableExists("draft_ai_runs")).toBe(true);

    await testDb()
      .insertInto("user_trip_drafts")
      .values({ user_id: owner.userId, state_json: JSON.stringify(sampleDraft) })
      .execute();

    await expect(
      sql`insert into draft_ai_runs (user_id, status) values (${owner.userId}, 'bogus')`.execute(testDb()),
    ).rejects.toMatchObject({ code: "23514" });

    // Multiple completed/cancelled + 1 running per user allowed; 2nd running for same user rejected
    await testDb().insertInto("draft_ai_runs").values({ user_id: owner.userId, status: "completed" }).execute();
    await testDb().insertInto("draft_ai_runs").values({ user_id: owner.userId, status: "running" }).execute();
    await testDb().insertInto("draft_ai_runs").values({ user_id: otherOwner.userId, status: "running" }).execute();

    await expect(
      testDb().insertInto("draft_ai_runs").values({ user_id: owner.userId, status: "running" }).execute(),
    ).rejects.toMatchObject({ code: "23505" });

    // Deleting User cascades to both user_trip_drafts and draft_ai_runs
    await testDb().deleteFrom("User").where("id", "=", owner.userId).execute();
    expect(
      await testDb().selectFrom("user_trip_drafts").select("user_id").where("user_id", "=", owner.userId).execute(),
    ).toEqual([]);
    expect(
      await testDb().selectFrom("draft_ai_runs").select("id").where("user_id", "=", owner.userId).execute(),
    ).toEqual([]);
    expect(
      await testDb().selectFrom("draft_ai_runs").select("id").where("user_id", "=", otherOwner.userId).execute(),
    ).toHaveLength(1);

    // Clean down() and re-up()
    const rawDb = testDb() as unknown as Kysely<unknown>;
    await m0021.down(rawDb);
    try {
      expect(await tableExists("draft_ai_runs")).toBe(false);
      expect(await tableExists("user_trip_drafts")).toBe(false);
    } finally {
      await m0021.up(rawDb);
    }
    expect(await tableExists("draft_ai_runs")).toBe(true);
    expect(await tableExists("user_trip_drafts")).toBe(true);
  });
});

describe("detached /trips/new draft workspace & background runs (CHAT-10)", () => {
  it("persists PUT /api/ai/draft, continues detached AI run after client abort, reconnects via stream, and updates dashboard", async () => {
    session.actor = owner;

    // Initial GET is empty
    const initGet = await draftStateRoute.GET(req("GET", "/api/ai/draft"));
    expect(initGet.status).toBe(200);
    expect(await initGet.json()).toEqual({ draft: null, updatedAt: null, activeRun: null });

    // Non-owner rejected (403)
    session.actor = viewer;
    expect((await draftStateRoute.GET(req("GET", "/api/ai/draft"))).status).toBe(403);
    expect((await draftStateRoute.PUT(req("PUT", "/api/ai/draft", sampleDraft))).status).toBe(403);
    expect(
      (await draftChatRoute.POST(req("POST", "/api/ai/chat/draft", { messages: sampleDraft.messages }))).status,
    ).toBe(403);
    session.actor = owner;

    // PUT /api/ai/draft persists state and triggers dashboard continuity summary
    const putRes = await draftStateRoute.PUT(req("PUT", "/api/ai/draft", sampleDraft));
    expect(putRes.status).toBe(200);
    const putBody = (await putRes.json()) as NewTripDraftStateDTO;
    expect(putBody.draft?.title).toBe("Manual Title");

    const dashWithDraft = await getDashboard(testDb(), owner, NOW);
    expect(dashWithDraft.activeNewTripDraft).toMatchObject({
      title: "Manual Title",
      aiRunning: false,
      itemCount: 0,
      messageCount: 1,
    });
    const revBeforeRun = (await getDashboardRevision(testDb(), owner)).revision;
    expect(revBeforeRun).toBe(dashWithDraft.revision);

    // Gate AI step 2 so we can test disconnect, concurrent 409, cross-user 404, and reconnect
    let releaseStep2!: () => void;
    const step2Gate = new Promise<void>((resolve) => {
      releaseStep2 = resolve;
    });
    let step2Reached = false;

    queue.push(
      responsesToolCall("call_draft_1", "propose_changes", {
        summary: "Draft Kyoto",
        ops: [
          {
            kind: "set_trip_details",
            title: "AI Suggested Title",
            destination: "Kyoto, Japan",
            startDate: "2026-11-15",
            endDate: "2026-11-17",
            timeZone: "Asia/Tokyo",
          },
          {
            kind: "add_item",
            item: {
              type: "activity",
              title: "Arashiyama Bamboo Grove",
              localDate: "2026-11-16",
              localTime: "08:00",
            },
          },
        ],
      }),
      (_req, res) => {
        step2Reached = true;
        void step2Gate.then(() => responsesText("Drafted your Kyoto starter plan!")(_req, res));
      },
    );

    const abortController = new AbortController();
    const postRes = await draftChatRoute.POST(
      req(
        "POST",
        "/api/ai/chat/draft",
        {
          messages: sampleDraft.messages,
          draftTrip: { title: "Manual Title" },
          draftItems: [],
          draftSnapshot: sampleDraft,
        },
        ORIGIN,
        abortController.signal,
      ),
    );
    expect(postRes.status).toBe(200);

    const initialEvents = await readSseUntil(postRes, (evts) => evts.some((e) => e.type === "draft_proposal"));
    const startedEvt = initialEvents.find((e) => e.type === "run_started");
    expect(startedEvt?.type).toBe("run_started");
    const runId = startedEvt?.type === "run_started" ? startedEvt.runId : "";

    // Client disconnects immediately
    abortController.abort();
    await waitFor(async () => step2Reached);

    // Dashboard shows aiRunning=true and revision moved
    const dashDuring = await getDashboard(testDb(), owner, NOW);
    expect(dashDuring.activeNewTripDraft?.aiRunning).toBe(true);
    expect(dashDuring.revision).not.toBe(revBeforeRun);

    // Concurrent POST /api/ai/chat/draft returns 409 ai_run_in_progress
    const conflictRes = await draftChatRoute.POST(
      req("POST", "/api/ai/chat/draft", {
        messages: [{ role: "user", content: "Another prompt" }],
      }),
    );
    expect(conflictRes.status).toBe(409);
    expect((await conflictRes.json()).error.code).toBe("ai_run_in_progress");

    // Cross-user stream reconnect & cancel return 404; non-owner returns 403
    session.actor = otherOwner;
    expect((await draftStreamRoute.GET(req("GET", `/api/ai/chat/draft/stream?runId=${runId}`))).status).toBe(404);
    expect(
      (await draftCancelRoute.POST(req("POST", `/api/ai/chat/draft/runs/${runId}/cancel`), ctx({ runId }))).status,
    ).toBe(404);
    session.actor = viewer;
    expect((await draftStreamRoute.GET(req("GET", `/api/ai/chat/draft/stream?runId=${runId}`))).status).toBe(403);
    expect(
      (await draftCancelRoute.POST(req("POST", `/api/ai/chat/draft/runs/${runId}/cancel`), ctx({ runId }))).status,
    ).toBe(403);
    session.actor = owner;

    // Reconnect before releasing step 2 and read to completion
    const reconRes = await draftStreamRoute.GET(req("GET", `/api/ai/chat/draft/stream?runId=${runId}`));
    expect(reconRes.status).toBe(200);
    releaseStep2();
    const replayed = await readSseEvents(reconRes);
    expect(replayed.some((e) => e.type === "run_started" && e.runId === runId)).toBe(true);
    expect(replayed.some((e) => e.type === "draft_proposal")).toBe(true);
    expect(replayed.some((e) => e.type === "done")).toBe(true);

    // Reopening /api/ai/draft has complete persisted draft: touched title stayed "Manual Title" with AI conflict staged, destination auto-filled, item + assistant reply saved!
    const afterGet = await draftStateRoute.GET(req("GET", "/api/ai/draft"));
    const afterState = (await afterGet.json()) as NewTripDraftStateDTO;
    expect(afterState.activeRun).toBeNull();
    expect(afterState.draft?.title).toBe("Manual Title");
    expect(afterState.draft?.proposedDetails?.title).toBe("AI Suggested Title");
    expect(afterState.draft?.destination).toBe("Kyoto, Japan");
    expect(afterState.draft?.draftItems).toHaveLength(1);
    expect(afterState.draft?.draftItems[0]?.item.title).toBe("Arashiyama Bamboo Grove");
    expect(afterState.draft?.messages).toEqual([
      { role: "user", content: "Plan 3 days in Kyoto" },
      { role: "assistant", content: "Drafted your Kyoto starter plan!" },
    ]);

    // POST /api/trips with clearSavedDraft: true atomically clears user_trip_drafts
    const createRes = await tripsRoute.POST(
      req("POST", "/api/trips", {
        ...tripInput,
        initialItems: afterState.draft!.draftItems.map((d) => d.item),
        initialMessages: afterState.draft!.messages,
        clearSavedDraft: true,
      }),
    );
    expect(createRes.status).toBe(201);
    const createdTrip = await createRes.json();
    const detail = await getTripDetail(testDb(), owner, createdTrip.id, NOW);
    expect(detail.items).toHaveLength(1);

    const afterCreateDraft = (await (
      await draftStateRoute.GET(req("GET", "/api/ai/draft"))
    ).json()) as NewTripDraftStateDTO;
    expect(afterCreateDraft.draft).toBeNull();
  });

  it("cancels an active draft run cleanly without saving partial assistant text and clears on DELETE /api/ai/draft", async () => {
    session.actor = owner;

    let streamStarted!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      streamStarted = resolve;
    });
    let holdAi!: () => void;
    const holdPromise = new Promise<void>((resolve) => {
      holdAi = resolve;
    });

    queue.push((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(
        `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: "Partial unfinished text..." })}\n\n`,
      );
      streamStarted();
      void holdPromise.then(() => res.end());
    });

    const postRes = await draftChatRoute.POST(
      req("POST", "/api/ai/chat/draft", {
        messages: [{ role: "user", content: "Draft a trip" }],
        draftSnapshot: { ...sampleDraft, messages: [{ role: "user", content: "Draft a trip" }] },
      }),
    );
    const evts = await readSseUntil(postRes, (list) => list.some((e) => e.type === "token"));
    await startedPromise;
    const runId = (evts.find((e) => e.type === "run_started") as Extract<AiStreamEvent, { type: "run_started" }>).runId;

    const cancelRes = await draftCancelRoute.POST(
      req("POST", `/api/ai/chat/draft/runs/${runId}/cancel`),
      ctx({ runId }),
    );
    expect(cancelRes.status).toBe(204);
    // Idempotent second cancel
    expect(
      (await draftCancelRoute.POST(req("POST", `/api/ai/chat/draft/runs/${runId}/cancel`), ctx({ runId }))).status,
    ).toBe(204);
    holdAi();

    const row = await testDb()
      .selectFrom("draft_ai_runs")
      .select("status")
      .where("id", "=", runId)
      .executeTakeFirstOrThrow();
    expect(row.status).toBe("cancelled");

    const draftState = (await (await draftStateRoute.GET(req("GET", "/api/ai/draft"))).json()) as NewTripDraftStateDTO;
    expect(draftState.draft?.messages).toEqual([{ role: "user", content: "Draft a trip" }]);

    // DELETE /api/ai/draft clears user_trip_drafts
    const delRes = await draftStateRoute.DELETE(req("DELETE", "/api/ai/draft"));
    expect(delRes.status).toBe(204);
    const afterDel = (await (await draftStateRoute.GET(req("GET", "/api/ai/draft"))).json()) as NewTripDraftStateDTO;
    expect(afterDel.draft).toBeNull();
  });
});
