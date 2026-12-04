import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { deflateSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/server/auth/actor";
import { resetRateLimits } from "@/server/core/rate-limit";
import { createItem } from "@/server/modules/items/items.service";
import { createTrip, getTripDetail } from "@/server/modules/trips/trips.service";
import {
  aiStreamEventSchema,
  draftChatRequestSchema,
  type AiStreamEvent,
  type ApplyProposalResponse,
  type ProposalOp,
} from "@/shared/ai-chat";
import type { PlanItemDTO } from "@/shared/dto";
import { dateInZone } from "@/shared/time";
import { event, flight, grant, makeActor, NOW, reset, testDb, tripInput } from "./helpers";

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

const parsePdfRoute = await import("@/app/api/ai/parse-booking-pdf/route");
const chatRoute = await import("@/app/api/trips/[tripId]/chat/route");
const chatStreamRoute = await import("@/app/api/trips/[tripId]/chat/stream/route");
const applyRoute = await import("@/app/api/trips/[tripId]/proposals/[proposalId]/apply/route");
const dismissRoute = await import("@/app/api/trips/[tripId]/proposals/[proposalId]/dismiss/route");
const draftChatRoute = await import("@/app/api/ai/chat/draft/route");
const bookingRoute = await import("@/app/api/trips/[tripId]/items/[itemId]/booking/route");
const clearOverdueRoute = await import("@/app/api/trips/[tripId]/bookings/clear-overdue/route");

const ORIGIN = "http://localhost:3000";
const jsonReq = (method: string, path: string, body?: unknown, origin: string | null = ORIGIN) =>
  new Request(`${ORIGIN}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(origin ? { origin } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const ctx = <T extends object>(p: T) => ({ params: Promise.resolve(p) });

function makeFlatePdf(lines: string[], extraTrailer = ""): Buffer {
  const ops = lines.map((l, i) => `${i === 0 ? "72 720 Td" : "0 -16 Td"} (${l}) Tj`).join("\n");
  const content = Buffer.from(`BT /F1 12 Tf ${ops} ET`, "latin1");
  const compressed = deflateSync(content);
  const head = Buffer.from(
    [
      "%PDF-1.4",
      "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
      "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
      "3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj",
      `4 0 obj << /Filter /FlateDecode /Length ${compressed.length} >>\nstream\n`,
    ].join("\n"),
    "latin1",
  );
  const tail = Buffer.from(`\nendstream\nendobj\ntrailer << /Root 1 0 R ${extraTrailer}>>\n%%EOF`, "latin1");
  return Buffer.concat([head, compressed, tail]);
}

function makePdfUploadReq(
  fileBytes: Buffer,
  filename: string,
  tripId?: string,
  origin: string | null = ORIGIN,
): Request {
  const fd = new FormData();
  fd.append("file", new File([new Uint8Array(fileBytes)], filename, { type: "application/pdf" }));
  if (tripId !== undefined) fd.append("tripId", tripId);
  return new Request(`${ORIGIN}/api/ai/parse-booking-pdf`, {
    method: "POST",
    headers: origin ? { origin } : {},
    body: fd,
  });
}

type MockAiReq = { path: string; body: Record<string, unknown> };
type MockAiStep = (req: MockAiReq, res: ServerResponse) => void;

let server: Server;
let mockOrigin = "";
let aiQueue: MockAiStep[] = [];
const aiRequests: MockAiReq[] = [];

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

function responsesText(text: string): MockAiStep {
  return (_req, res) =>
    writeResponsesEvents(res, [
      { event: "response.output_text.delta", data: { type: "response.output_text.delta", delta: text } },
      { event: "response.completed", data: { type: "response.completed", response: { output: [] } } },
    ]);
}

function responsesToolCall(callId: string, name: string, args: unknown): MockAiStep {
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
          output_index: 0,
          item_id: `item_${callId}`,
          call_id: callId,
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

async function readSse(res: Response): Promise<AiStreamEvent[]> {
  const raw = await res.text();
  const events: AiStreamEvent[] = [];
  for (const frame of raw.split("\n\n")) {
    const trimmed = frame.trim();
    if (!trimmed.startsWith("data:")) continue;
    events.push(aiStreamEventSchema.parse(JSON.parse(trimmed.slice(5).trim())));
  }
  return events;
}

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", mockOrigin || "http://127.0.0.1");
    const raw = await readBody(req);
    const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    const mockReq: MockAiReq = { path: url.pathname, body };
    aiRequests.push(mockReq);
    const step = aiQueue.shift();
    if (!step) {
      res.writeHead(500).end("No mock AI step queued");
      return;
    }
    step(mockReq, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  mockOrigin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
});

let owner: Actor;
let editor: Actor;
let viewer: Actor;
let stranger: Actor;

beforeEach(async () => {
  await reset();
  resetRateLimits();
  aiQueue = [];
  aiRequests.length = 0;

  owner = await makeActor("owner@example.com", "Link");
  editor = { ...(await makeActor("editor@example.com", "Alex")), isOwner: false };
  viewer = { ...(await makeActor("viewer@example.com", "Sam")), isOwner: false };
  stranger = { ...(await makeActor("stranger@example.com", "Eve")), isOwner: false };
  session.actor = null;

  vi.stubEnv("APP_ORIGIN", ORIGIN);
  vi.stubEnv("AUTH_SECRET", "m12-test-secret-32bytes-minimum-len");
  vi.stubEnv("AI_BASE_URL", `${mockOrigin}/v1`);
  vi.stubEnv("AI_API_KEY", "test-ai-key");
  vi.stubEnv("AI_MODEL", "gpt-5.4");
  vi.stubEnv("AI_API_MODE", "responses");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("POST /api/ai/parse-booking-pdf (BOOK-7, CHAT-12)", () => {
  it("extracts and scrubs FlateDecode PDF text in-memory, enforces auth/Origin/magic/size/encrypted/rate-limit", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    await grant(trip.id, editor, "accepted", "editor");
    await grant(trip.id, viewer, "accepted", "viewer");

    const pdf = makeFlatePdf([
      "Hotel Okura Tokyo Confirmation OKURA-991",
      "Card: 4111-1111-1111-1111",
      "SSN: 123-45-6789",
      "Passport: AB1234567",
      "Total: JPY 84000",
    ]);

    // Missing Origin -> 403
    session.actor = owner;
    const badOrigin = await parsePdfRoute.POST(makePdfUploadReq(pdf, "Okura.pdf", trip.id, null));
    expect(badOrigin.status).toBe(403);

    // Unauthenticated -> 401
    session.actor = null;
    const unauth = await parsePdfRoute.POST(makePdfUploadReq(pdf, "Okura.pdf", trip.id));
    expect(unauth.status).toBe(401);

    // Viewer -> 403
    session.actor = viewer;
    const viewerRes = await parsePdfRoute.POST(makePdfUploadReq(pdf, "Okura.pdf", trip.id));
    expect(viewerRes.status).toBe(403);

    // Stranger -> 404
    session.actor = stranger;
    const strangerRes = await parsePdfRoute.POST(makePdfUploadReq(pdf, "Okura.pdf", trip.id));
    expect(strangerRes.status).toBe(404);

    // Non-owner without tripId (draft mode) -> 403
    session.actor = editor;
    const nonOwnerDraft = await parsePdfRoute.POST(makePdfUploadReq(pdf, "Okura.pdf"));
    expect(nonOwnerDraft.status).toBe(403);

    // Non-PDF magic bytes -> 422
    session.actor = editor;
    const badMagic = await parsePdfRoute.POST(makePdfUploadReq(Buffer.from("NOT A PDF CONTENT"), "fake.pdf", trip.id));
    expect(badMagic.status).toBe(422);

    // > 2 MB PDF -> 422
    const hugePdf = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(2 * 1024 * 1024 + 64, 0x20)]);
    const tooLarge = await parsePdfRoute.POST(makePdfUploadReq(hugePdf, "huge.pdf", trip.id));
    expect(tooLarge.status).toBe(422);

    // Encrypted PDF (no readable text) -> 422
    const encryptedPdf = makeFlatePdf(["Secret confirmation"], "/Encrypt 5 0 R");
    const encRes = await parsePdfRoute.POST(makePdfUploadReq(encryptedPdf, "locked.pdf", trip.id));
    expect(encRes.status).toBe(422);

    // Valid FlateDecode PDF as trip editor -> 200, private no-store, scrubbed text & filename
    const okRes = await parsePdfRoute.POST(makePdfUploadReq(pdf, "Okura_passport_AB1234567.pdf", trip.id));
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("cache-control")).toBe("private, no-store");
    const data = (await okRes.json()) as { filename: string; text: string };
    expect(data.filename).not.toContain("AB1234567");
    expect(data.text).toContain("OKURA-991");
    expect(data.text).toContain("[redacted card]");
    expect(data.text).toContain("[redacted id]");
    expect(data.text).toContain("passport: [redacted]");
    expect(data.text).not.toContain("4111");
    expect(data.text).not.toContain("123-45-6789");
    expect(data.text).not.toContain("AB1234567");

    // Rate limit (15 / min) -> 429 with Retry-After
    session.actor = owner;
    for (let i = 0; i < 15; i += 1) {
      const r = await parsePdfRoute.POST(makePdfUploadReq(pdf, "Okura.pdf"));
      expect(r.status).toBe(200);
    }
    const limited = await parsePdfRoute.POST(makePdfUploadReq(pdf, "Okura.pdf"));
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
  });
});

describe("AI booking attachment turns & creator isolation (BOOK-7, CHAT-12)", () => {
  it("hard-locks apply_small_change, omits raw confirmation body from DB, attaches uploadEvidence without Gmail link, allows Booked/quote/recordPaid, and enforces creator-only 403", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    await grant(trip.id, editor, "accepted", "editor");
    const existingStay = await createItem(
      testDb(),
      owner,
      trip.id,
      event({ type: "lodging", title: "Tokyo Stay", localDate: "2026-11-16", bookingStatus: "needs_booking" }),
    );

    const rawSentinel = "BOOKING_RAW_SENTINEL_NEVER_STORE_88412";
    const confirmationText = [
      "Hotel Okura Tokyo Confirmed",
      "Check-in: 2026-11-16 15:00",
      "Confirmation: OKURA-881",
      "Card: 4111-1111-1111-1111",
      "Total: USD 420.00",
      rawSentinel,
    ].join("\n");

    // Model first tries apply_small_change (must be locked!), then stages via propose_changes
    aiQueue.push(
      responsesToolCall("call_small", "apply_small_change", {
        action: "update_item",
        summary: "Try direct update",
        itemId: existingStay.id,
        patch: { title: "Injected Direct Change" },
      }),
      responsesToolCall("call_prop", "propose_changes", {
        summary: "Add flight & confirm Okura stay from attached booking",
        ops: [
          {
            kind: "add_item",
            sourceMessageId: "uploaded-booking",
            verifiedBookingStatus: "booked",
            verifiedPriceLabel: "quote",
            confirmationRef: "NH7-992",
            item: {
              type: "flight",
              title: "ANA NH7 SFO -> HND",
              bookingStatus: "needs_booking",
              airline: "ANA",
              flightNumber: "NH7",
              departure: {
                airportCode: "SFO",
                localDateTime: "2026-11-15T11:00",
                timeZone: "America/Los_Angeles",
              },
              arrival: {
                airportCode: "HND",
                localDateTime: "2026-11-16T15:10",
                timeZone: "Asia/Tokyo",
              },
              plannedPrice: { amount: "1250.00", currency: "USD" },
              notes: "Nonstop economy",
            },
          },
          {
            kind: "update_item",
            itemId: existingStay.id,
            fromUploadedBooking: true,
            verifiedBookingStatus: "booked",
            verifiedPriceLabel: "quote",
            confirmationRef: "OKURA-881",
            patch: {
              title: "Hotel Okura Tokyo",
              plannedPrice: { amount: "420.00", currency: "USD" },
            },
          },
        ],
      }),
      responsesText("I staged the flight and hotel confirmation for your review."),
    );

    session.actor = owner;
    const chatRes = await chatRoute.POST(
      jsonReq("POST", `/api/trips/${trip.id}/chat`, {
        message: "",
        bookingAttachment: {
          kind: "pdf",
          label: "Okura_Confirmation.pdf",
          text: confirmationText,
        },
      }),
      ctx({ tripId: trip.id }),
    );
    expect(chatRes.status).toBe(200);
    const events = await readSse(chatRes);

    // Direct change was blocked; proposal was staged
    expect(events.some((e) => e.type === "direct_change")).toBe(false);
    const proposalEv = events.find((e): e is Extract<AiStreamEvent, { type: "proposal" }> => e.type === "proposal");
    expect(proposalEv).toBeDefined();

    // Upstream model received scrubbed document wrapped in <untrusted_booking_document>, and apply_small_change returned locked error
    const firstTurnInput = JSON.stringify(aiRequests[0]!.body);
    expect(firstTurnInput).toContain("<untrusted_booking_document");
    expect(firstTurnInput).toContain("[redacted card]");
    expect(firstTurnInput).not.toContain("4111-1111-1111-1111");
    const secondTurnInput = JSON.stringify(aiRequests[1]!.body);
    expect(secondTurnInput).toContain("email_read_direct_apply_locked");

    // DB trip_chat_messages NEVER stores raw confirmation text or sentinel
    const msgRows = await testDb()
      .selectFrom("trip_chat_messages")
      .selectAll()
      .where("trip_id", "=", trip.id)
      .execute();
    const serializedMsgs = JSON.stringify(msgRows);
    expect(serializedMsgs).not.toContain(rawSentinel);
    expect(serializedMsgs).not.toContain("4111-1111-1111-1111");
    expect(serializedMsgs).toContain("[Attached PDF: Okura_Confirmation.pdf]");

    // Proposal carries uploadEvidence (not emailEvidence), zero Gmail deep links, and verified booking flags
    const proposal = proposalEv!.proposal;
    const addOp = proposal.ops[0]!;
    const updOp = proposal.ops[1]!;
    expect(addOp.kind).toBe("add_item");
    expect(updOp.kind).toBe("update_item");
    if (addOp.kind === "add_item") {
      expect(addOp.uploadEvidence).toEqual({ kind: "pdf", label: "Okura_Confirmation.pdf" });
      expect(addOp.emailEvidence).toBeUndefined();
      expect(addOp.item.links).toEqual([]);
      expect(addOp.emailVerifiedBooking).toEqual({
        bookingStatus: "booked",
        priceLabel: "quote",
        confirmationRef: "NH7-992",
      });
    }
    if (updOp.kind === "update_item") {
      expect(updOp.uploadEvidence).toEqual({ kind: "pdf", label: "Okura_Confirmation.pdf" });
      expect(updOp.emailEvidence).toBeUndefined();
      expect(updOp.patch.links).toBeUndefined();
      expect(updOp.emailVerifiedBooking).toEqual({
        bookingStatus: "booked",
        priceLabel: "quote",
        confirmationRef: "OKURA-881",
      });
    }

    // Creator isolation while pending: co-editor gets 403 on apply/dismiss/stream and cannot see it in GET /chat
    session.actor = editor;
    const editorChatState = await chatRoute.GET(jsonReq("GET", `/api/trips/${trip.id}/chat`), ctx({ tripId: trip.id }));
    const editorStateJson = (await editorChatState.json()) as { pendingProposals: unknown[] };
    expect(editorStateJson.pendingProposals).toHaveLength(0);

    const editorApply = await applyRoute.POST(
      jsonReq("POST", `/api/trips/${trip.id}/proposals/${proposal.id}/apply`, {}),
      ctx({ tripId: trip.id, proposalId: proposal.id }),
    );
    expect(editorApply.status).toBe(403);

    const editorDismiss = await dismissRoute.POST(
      jsonReq("POST", `/api/trips/${trip.id}/proposals/${proposal.id}/dismiss`, {}),
      ctx({ tripId: trip.id, proposalId: proposal.id }),
    );
    expect(editorDismiss.status).toBe(403);

    const runRow = await testDb()
      .selectFrom("trip_ai_runs")
      .selectAll()
      .where("trip_id", "=", trip.id)
      .executeTakeFirstOrThrow();
    expect(runRow.gmail_used).toBe(true);
    const streamDenied = await chatStreamRoute.GET(
      new Request(`${ORIGIN}/api/trips/${trip.id}/chat/stream?runId=${runRow.id}`),
      ctx({ tripId: trip.id }),
    );
    expect(streamDenied.status).toBe(403);

    // Owner applies addOp with recordPaid: true -> Booked + quote + confirmationRef + paidPrice
    session.actor = owner;
    const applyAdd = await applyRoute.POST(
      jsonReq("POST", `/api/trips/${trip.id}/proposals/${proposal.id}/apply`, {
        opId: addOp.opId,
        override: { recordPaid: true },
      }),
      ctx({ tripId: trip.id, proposalId: proposal.id }),
    );
    expect(applyAdd.status).toBe(200);
    const addResult = (await applyAdd.json()) as ApplyProposalResponse;
    expect(addResult.appliedItemIds).toHaveLength(1);

    // Owner applies updOp without recordPaid -> Booked + quote + confirmationRef, paidPrice stays null
    const applyUpd = await applyRoute.POST(
      jsonReq("POST", `/api/trips/${trip.id}/proposals/${proposal.id}/apply`, {
        opId: updOp.opId,
      }),
      ctx({ tripId: trip.id, proposalId: proposal.id }),
    );
    expect(applyUpd.status).toBe(200);

    const detail = await getTripDetail(testDb(), owner, trip.id, NOW);
    const todayInTripZone = dateInZone(detail.trip.timeZone, Date.now());
    const addedFlight = detail.items.find((i) => i.id === addResult.appliedItemIds[0])!;
    expect(addedFlight).toMatchObject({
      bookingStatus: "booked",
      confirmationRef: "NH7-992",
      plannedPrice: { amount: "1250", currency: "USD", label: "quote", source: "owner" },
      paidPrice: { amount: "1250", currency: "USD", paidDate: todayInTripZone },
    });

    const updatedHotel = detail.items.find((i) => i.id === existingStay.id)!;
    expect(updatedHotel).toMatchObject({
      title: "Hotel Okura Tokyo",
      bookingStatus: "booked",
      confirmationRef: "OKURA-881",
      plannedPrice: { amount: "420", currency: "USD", label: "quote", source: "owner" },
      paidPrice: null,
    });
  });

  it("supports bookingAttachment in /trips/new draft mode without persisting raw confirmation text", async () => {
    const rawSentinel = "DRAFT_SENTINEL_NEVER_IN_DB_7721";
    aiQueue.push(
      responsesToolCall("call_draft", "propose_changes", {
        summary: "Add Okura stay from pasted confirmation",
        ops: [
          {
            kind: "add_item",
            fromUploadedBooking: true,
            item: {
              type: "lodging",
              title: "Hotel Okura Tokyo",
              bookingStatus: "needs_booking",
              localDate: "2026-11-16",
              plannedPrice: { amount: "400", currency: "USD" },
            },
          },
        ],
      }),
      responsesText("Added Hotel Okura Tokyo to your draft."),
    );

    session.actor = owner;
    const draftRes = await draftChatRoute.POST(
      jsonReq("POST", "/api/ai/chat/draft", {
        messages: [{ role: "user", content: "Import this hotel" }],
        draftTrip: { title: "Tokyo", destination: "Tokyo, Japan", timeZone: "Asia/Tokyo" },
        bookingAttachment: {
          kind: "text",
          label: "Pasted confirmation",
          text: `Hotel Okura Tokyo 2026-11-16 ${rawSentinel}`,
        },
      }),
    );
    expect(draftRes.status).toBe(200);
    const events = await readSse(draftRes);
    const dp = events.find((e): e is Extract<AiStreamEvent, { type: "draft_proposal" }> => e.type === "draft_proposal");
    expect(dp).toBeDefined();
    expect(dp!.ops[0]?.kind).toBe("add_item");
    if (dp!.ops[0]?.kind === "add_item") {
      expect(dp!.ops[0].uploadEvidence).toEqual({ kind: "text", label: "Pasted confirmation" });
    }

    const row = await testDb()
      .selectFrom("user_trip_drafts")
      .selectAll()
      .where("user_id", "=", owner.userId)
      .executeTakeFirstOrThrow();
    const persisted = JSON.stringify(row.state_json);
    expect(persisted).not.toContain(rawSentinel);
    expect(persisted).toContain("[Attached booking confirmation text]");
    expect(row.gmail_used).toBe(true);

    // Turn 2 follow-up on /trips/new must project { opId, item } cleanly without carrying uploadEvidence onto draftItems
    const stagedOp = dp!.ops[0] as Extract<ProposalOp, { kind: "add_item" }>;
    const unprojectedAttempt = draftChatRequestSchema.safeParse({
      messages: [
        { role: "user", content: "Import this hotel" },
        { role: "assistant", content: "Added Hotel Okura Tokyo to your draft." },
        { role: "user", content: "Suggest dinner nearby on the first night" },
      ],
      draftTrip: { title: "Tokyo", destination: "Tokyo, Japan", timeZone: "Asia/Tokyo" },
      draftItems: [{ opId: stagedOp.opId, item: stagedOp.item, uploadEvidence: stagedOp.uploadEvidence }],
    });
    expect(unprojectedAttempt.success).toBe(false);

    aiQueue.push(responsesText("Try Yakitori Ginza near Okura on 2026-11-16."));
    const followUpRes = await draftChatRoute.POST(
      jsonReq("POST", "/api/ai/chat/draft", {
        messages: [
          { role: "user", content: "Import this hotel" },
          { role: "assistant", content: "Added Hotel Okura Tokyo to your draft." },
          { role: "user", content: "Suggest dinner nearby on the first night" },
        ],
        draftTrip: { title: "Tokyo", destination: "Tokyo, Japan", timeZone: "Asia/Tokyo" },
        draftItems: [{ opId: stagedOp.opId, item: stagedOp.item }],
      }),
    );
    expect(followUpRes.status).toBe(200);
    const followEvents = await readSse(followUpRes);
    expect(followEvents.some((e) => e.type === "done")).toBe(true);
  });
});

describe("Fast Bookings triage: quick-confirm PATCH .../booking and POST .../bookings/clear-overdue (BOOK-8)", () => {
  it("quick-confirms Booked + confirmationRef + quote + paidPrice, enforces guards, and supports Undo restore", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    const stay = await createItem(
      testDb(),
      owner,
      trip.id,
      event({
        type: "lodging",
        title: "Kyoto Ryokan",
        bookingStatus: "needs_booking",
        bookingDueDate: "2026-10-01",
        plannedPrice: { amount: "300", currency: "USD", label: "estimate" },
      }),
    );

    session.actor = owner;

    // Cannot pass confirmationRef / plannedPrice / recordPaid when bookingStatus is needs_booking -> 422
    const invalidNeedsBooking = await bookingRoute.PATCH(
      jsonReq("PATCH", `/api/trips/${trip.id}/items/${stay.id}/booking`, {
        bookingStatus: "needs_booking",
        bookingDueDate: "2026-10-01",
        expectedVersion: stay.version,
        confirmationRef: "RYO-1",
      }),
      ctx({ tripId: trip.id, itemId: stay.id }),
    );
    expect(invalidNeedsBooking.status).toBe(422);

    // Quick-confirm Booked with ref, quote price, and recordPaid: true
    const confirmedRes = await bookingRoute.PATCH(
      jsonReq("PATCH", `/api/trips/${trip.id}/items/${stay.id}/booking`, {
        bookingStatus: "booked",
        bookingDueDate: null,
        expectedVersion: stay.version,
        confirmationRef: "RYO-5544",
        plannedPrice: { amount: "325.50", currency: "USD", label: "quote" },
        recordPaid: true,
      }),
      ctx({ tripId: trip.id, itemId: stay.id }),
    );
    expect(confirmedRes.status).toBe(200);
    const confirmed = (await confirmedRes.json()) as PlanItemDTO;
    const todayInTripZone = dateInZone(trip.timeZone, Date.now());
    expect(confirmed).toMatchObject({
      bookingStatus: "booked",
      bookingDueDate: null,
      confirmationRef: "RYO-5544",
      plannedPrice: { amount: "325.5", currency: "USD", label: "quote", source: "owner" },
      paidPrice: { amount: "325.5", currency: "USD", paidDate: todayInTripZone },
    });

    // Reject recordPaid: true if item already has a recorded payment -> 422
    const alreadyPaidRes = await bookingRoute.PATCH(
      jsonReq("PATCH", `/api/trips/${trip.id}/items/${stay.id}/booking`, {
        bookingStatus: "booked",
        bookingDueDate: null,
        expectedVersion: confirmed.version,
        recordPaid: true,
      }),
      ctx({ tripId: trip.id, itemId: stay.id }),
    );
    expect(alreadyPaidRes.status).toBe(422);

    // Undo restores needs_booking, previous due date, confirmationRef, plannedPrice, and paidPrice: null
    const undoRes = await bookingRoute.PATCH(
      jsonReq("PATCH", `/api/trips/${trip.id}/items/${stay.id}/booking`, {
        bookingStatus: "needs_booking",
        bookingDueDate: "2026-10-01",
        expectedVersion: confirmed.version,
        restoreSnapshot: {
          confirmationRef: null,
          plannedPrice: { amount: "300", currency: "USD", label: "estimate" },
          priceSource: "owner",
          paidPrice: null,
        },
      }),
      ctx({ tripId: trip.id, itemId: stay.id }),
    );
    expect(undoRes.status).toBe(200);
    const undone = (await undoRes.json()) as PlanItemDTO;
    expect(undone).toMatchObject({
      bookingStatus: "needs_booking",
      bookingDueDate: "2026-10-01",
      confirmationRef: null,
      plannedPrice: { amount: "300", currency: "USD", label: "estimate", source: "owner" },
      paidPrice: null,
    });

    // Reject recordPaid: true when no concrete price exists -> 422
    const noPriceItem = await createItem(
      testDb(),
      owner,
      trip.id,
      event({ title: "Museum Ticket", bookingStatus: "needs_booking", plannedPrice: null }),
    );
    const missingPriceRes = await bookingRoute.PATCH(
      jsonReq("PATCH", `/api/trips/${trip.id}/items/${noPriceItem.id}/booking`, {
        bookingStatus: "booked",
        bookingDueDate: null,
        expectedVersion: noPriceItem.version,
        recordPaid: true,
      }),
      ctx({ tripId: trip.id, itemId: noPriceItem.id }),
    );
    expect(missingPriceRes.status).toBe(422);

    // Incomplete flight still fails FLIGHT-2 even with quick-confirm fields
    const incompleteFlight = await createItem(
      testDb(),
      owner,
      trip.id,
      flight({ title: "Incomplete flight", plannedDepartureDate: "2026-11-15" }),
    );
    const flightFail = await bookingRoute.PATCH(
      jsonReq("PATCH", `/api/trips/${trip.id}/items/${incompleteFlight.id}/booking`, {
        bookingStatus: "booked",
        bookingDueDate: null,
        expectedVersion: incompleteFlight.version,
        confirmationRef: "FLT-1",
      }),
      ctx({ tripId: trip.id, itemId: incompleteFlight.id }),
    );
    expect(flightFail.status).toBe(422);
  });

  it("POST /api/trips/[tripId]/bookings/clear-overdue clears only overdue due dates and enforces roles and Origin", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    await grant(trip.id, editor, "accepted", "editor");
    await grant(trip.id, viewer, "accepted", "viewer");

    const overdueItem = await createItem(
      testDb(),
      owner,
      trip.id,
      event({ title: "Overdue hotel", bookingStatus: "needs_booking", bookingDueDate: "2020-01-01" }),
    );
    const futureItem = await createItem(
      testDb(),
      owner,
      trip.id,
      event({ title: "Future tour", bookingStatus: "needs_booking", bookingDueDate: "2099-12-31" }),
    );

    // Missing Origin -> 403
    session.actor = owner;
    const noOrigin = await clearOverdueRoute.POST(
      jsonReq("POST", `/api/trips/${trip.id}/bookings/clear-overdue`, undefined, null),
      ctx({ tripId: trip.id }),
    );
    expect(noOrigin.status).toBe(403);

    // Viewer -> 403
    session.actor = viewer;
    const viewerRes = await clearOverdueRoute.POST(
      jsonReq("POST", `/api/trips/${trip.id}/bookings/clear-overdue`),
      ctx({ tripId: trip.id }),
    );
    expect(viewerRes.status).toBe(403);

    // Stranger -> 404
    session.actor = stranger;
    const strangerRes = await clearOverdueRoute.POST(
      jsonReq("POST", `/api/trips/${trip.id}/bookings/clear-overdue`),
      ctx({ tripId: trip.id }),
    );
    expect(strangerRes.status).toBe(404);

    // Editor -> 200, clears only overdueItem and leaves futureItem intact
    session.actor = editor;
    const beforeTripVersion = (await getTripDetail(testDb(), editor, trip.id, NOW)).trip.version;
    const okRes = await clearOverdueRoute.POST(
      jsonReq("POST", `/api/trips/${trip.id}/bookings/clear-overdue`),
      ctx({ tripId: trip.id }),
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("cache-control")).toBe("private, no-store");
    const body = (await okRes.json()) as {
      cleared: Array<{ itemId: string; previousDueDate: string; version: number }>;
    };
    expect(body.cleared).toEqual([
      {
        itemId: overdueItem.id,
        previousDueDate: "2020-01-01",
        version: overdueItem.version + 1,
      },
    ]);

    const after = await getTripDetail(testDb(), editor, trip.id, NOW);
    expect(after.trip.version).toBe(beforeTripVersion + 1);
    expect(after.items.find((i) => i.id === overdueItem.id)?.bookingDueDate).toBeNull();
    expect(after.items.find((i) => i.id === futureItem.id)?.bookingDueDate).toBe("2099-12-31");

    // Second call is a clean no-op without bumping version
    const secondRes = await clearOverdueRoute.POST(
      jsonReq("POST", `/api/trips/${trip.id}/bookings/clear-overdue`),
      ctx({ tripId: trip.id }),
    );
    expect(secondRes.status).toBe(200);
    expect(await secondRes.json()).toEqual({ cleared: [] });
    expect((await getTripDetail(testDb(), editor, trip.id, NOW)).trip.version).toBe(beforeTripVersion + 1);
  });
});
