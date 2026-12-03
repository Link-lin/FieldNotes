import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/server/auth/actor";
import { resetRateLimits } from "@/server/core/rate-limit";
import { encryptToken } from "@/server/modules/gmail/crypto";
import { createItem } from "@/server/modules/items/items.service";
import { createTrip, getTripDetail } from "@/server/modules/trips/trips.service";
import { aiStreamEventSchema, type AiStreamEvent, type ApplyProposalResponse } from "@/shared/ai-chat";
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

const chatRoute = await import("@/app/api/trips/[tripId]/chat/route");
const applyRoute = await import("@/app/api/trips/[tripId]/proposals/[proposalId]/apply/route");

const ORIGIN = "http://localhost:3000";
const jsonReq = (method: string, path: string, body?: unknown) =>
  new Request(`${ORIGIN}${path}`, {
    method,
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const ctx = <T extends object>(p: T) => ({ params: Promise.resolve(p) });

function makePdf(lines: string[]): Buffer {
  const ops = lines.map((l, i) => `${i === 0 ? "72 720 Td" : "0 -16 Td"} (${l}) Tj`).join("\n");
  const content = Buffer.from(`BT /F1 12 Tf ${ops} ET`, "latin1");
  return Buffer.from(
    [
      "%PDF-1.4",
      "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
      "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
      "3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj",
      `4 0 obj << /Length ${content.length} >>\nstream\n${content.toString("latin1")}\nendstream\nendobj`,
      "trailer << /Root 1 0 R >>",
      "%%EOF",
    ].join("\n"),
    "latin1",
  );
}

const pdfSentinel = "PDF_EXTRACT_SENTINEL_NEVER_PERSIST_44910";
const flightPdf = makePdf([
  "ANA Flight NH7 SFO -> HND 2026-11-15",
  "Confirmation: H8K2QP",
  "Total: USD 1240.00",
  pdfSentinel,
]);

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

    if (url.pathname.startsWith("/gmail/v1/")) {
      if (url.pathname === "/gmail/v1/users/me/messages") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ messages: [{ id: "msg_pdf_quote" }] }));
        return;
      }
      if (url.pathname === "/gmail/v1/users/me/messages/msg_pdf_quote") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            id: "msg_pdf_quote",
            snippet: "Your e-ticket PDF is attached.",
            payload: {
              mimeType: "multipart/mixed",
              headers: [
                { name: "Subject", value: "ANA Flight NH7 E-Ticket" },
                { name: "From", value: "ANA <confirm@ana.co.jp>" },
                { name: "Date", value: "Tue, 10 Nov 2026 09:15:00 -0800" },
              ],
              parts: [
                {
                  mimeType: "text/plain",
                  body: { data: Buffer.from("See attached PDF.", "utf8").toString("base64url") },
                },
                {
                  mimeType: "application/pdf",
                  filename: "ANA_NH7_Ticket.pdf",
                  body: { attachmentId: "att_nh7", size: flightPdf.byteLength },
                },
              ],
            },
          }),
        );
        return;
      }
      if (url.pathname === "/gmail/v1/users/me/messages/msg_pdf_quote/attachments/att_nh7") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: flightPdf.toString("base64url") }));
        return;
      }
      res.writeHead(404).end();
      return;
    }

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
let coOwner: Actor;

beforeEach(async () => {
  await reset();
  resetRateLimits();
  aiQueue = [];
  aiRequests.length = 0;

  owner = await makeActor("owner@example.com", "Link");
  coOwner = await makeActor("coowner@example.com", "Maya");
  session.actor = null;

  vi.stubEnv("APP_ORIGIN", ORIGIN);
  vi.stubEnv("AUTH_SECRET", "record-paid-test-secret-32bytes-min");
  vi.stubEnv("TOKEN_ENCRYPTION_KEY", "");
  vi.stubEnv("GMAIL_API_BASE_URL", `${mockOrigin}/gmail/v1`);
  vi.stubEnv("AI_BASE_URL", `${mockOrigin}/v1`);
  vi.stubEnv("AI_API_KEY", "test-ai-key");
  vi.stubEnv("AI_MODEL", "gpt-5.4");
  vi.stubEnv("AI_API_MODE", "responses");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const evidence = {
  messageId: "msg_pdf_quote",
  subject: "ANA Flight NH7 E-Ticket",
  sender: "ANA <confirm@ana.co.jp>",
  date: "Tue, 10 Nov 2026 09:15:00 -0800",
  pdfFilenames: ["ANA_NH7_Ticket.pdf"],
};

async function insertProposal(tripId: string, creatorId: string, ops: unknown[]): Promise<string> {
  const row = await testDb()
    .insertInto("trip_proposals")
    .values({
      trip_id: tripId,
      created_by_user_id: creatorId,
      summary: "Test proposal",
      ops_json: JSON.stringify(ops),
    })
    .returning(["id"])
    .executeTakeFirstOrThrow();
  return row.id;
}

describe("1-click recordPaid rules on verified quote proposals & PDF tool output (GMAIL-7, GMAIL-8)", () => {
  it("passes extracted PDF text to AI tool output while storing only pdfFilenames in emailEvidence", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    await testDb()
      .insertInto("user_gmail_connections")
      .values({
        user_id: owner.userId,
        gmail_email: "owner@gmail.com",
        access_token_enc: encryptToken("ya29.valid-access"),
        refresh_token_enc: encryptToken("1//refresh"),
        access_expires_at: new Date(Date.now() + 3600_000),
        status: "active",
      })
      .execute();

    session.actor = owner;
    aiQueue = [
      responsesToolCall("call_read", "read_gmail_message", { messageId: "msg_pdf_quote" }),
      responsesToolCall("call_prop", "propose_changes", {
        summary: "Add flight from PDF ticket",
        ops: [
          {
            kind: "add_item",
            emailMessageId: "msg_pdf_quote",
            verifiedBookingStatus: "booked",
            verifiedPriceLabel: "quote",
            confirmationRef: "H8K2QP",
            item: {
              type: "flight",
              title: "ANA NH7 SFO to HND",
              airline: "ANA",
              flightNumber: "NH7",
              departure: { airportCode: "SFO", localDateTime: "2026-11-15T12:15", timeZone: "America/Los_Angeles" },
              arrival: { airportCode: "HND", localDateTime: "2026-11-16T16:35", timeZone: "Asia/Tokyo" },
              plannedPrice: { amount: "1240.00", currency: "USD" },
              notes: "PDF ticket attached (ANA_NH7_Ticket.pdf)",
            },
          },
        ],
      }),
      responsesText("Found your flight in ANA_NH7_Ticket.pdf and staged it for review."),
    ];

    const res = await chatRoute.POST(
      jsonReq("POST", `/api/trips/${trip.id}/chat`, { message: "Check my flight PDF" }),
      ctx({ tripId: trip.id }),
    );
    expect(res.status).toBe(200);
    const events = await readSse(res);
    const propEvt = events.find((e) => e.type === "proposal");
    expect(propEvt).toBeDefined();

    // Verify AI received extractedText in the tool response
    const serializedRequests = JSON.stringify(aiRequests[1]?.body ?? {});
    expect(serializedRequests).toContain("ANA_NH7_Ticket.pdf");
    expect(serializedRequests).toContain(pdfSentinel);

    // Verify PostgreSQL proposal emailEvidence stores only pdfFilenames (zero extractedText)
    const rows = await testDb().selectFrom("trip_proposals").selectAll().where("trip_id", "=", trip.id).execute();
    expect(rows).toHaveLength(1);
    const opsStr = JSON.stringify(rows[0]!.ops_json);
    expect(opsStr).toContain("ANA_NH7_Ticket.pdf");
    expect(opsStr).not.toContain(pdfSentinel);
    expect(opsStr).not.toContain("extractedText");
  });

  it("records paidPrice equal to plannedPrice when recordPaid=true on verified quote add_item and update_item", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    const existing = await createItem(
      testDb(),
      owner,
      trip.id,
      event({ type: "lodging", title: "Hotel Okura Kyoto", plannedPrice: null }),
      NOW,
    );

    const propId = await insertProposal(trip.id, owner.userId, [
      {
        opId: "op-add-quote",
        kind: "add_item",
        status: "pending",
        item: {
          type: "activity",
          title: "teamLab Planets",
          bookingStatus: "not_required",
          localDate: "2026-11-17",
          localTime: "10:00",
          plannedPrice: { amount: "45.50", currency: "USD" },
        },
        emailEvidence: evidence,
        emailVerifiedBooking: { bookingStatus: "booked", priceLabel: "quote", confirmationRef: "TL-991" },
      },
      {
        opId: "op-upd-quote",
        kind: "update_item",
        status: "pending",
        itemId: existing.id,
        itemTitle: existing.title,
        baseVersion: existing.version,
        patch: { plannedPrice: { amount: "68000", currency: "JPY" } },
        changes: [{ field: "Price", before: null, after: "68000 JPY" }],
        emailEvidence: evidence,
        emailVerifiedBooking: { bookingStatus: "booked", priceLabel: "quote", confirmationRef: "OKURA-1" },
      },
      {
        opId: "op-add-unpaid",
        kind: "add_item",
        status: "pending",
        item: {
          type: "meal",
          title: "Kikunoi Dinner",
          bookingStatus: "not_required",
          localDate: "2026-11-18",
          localTime: "19:00",
          plannedPrice: { amount: "220", currency: "USD" },
        },
        emailEvidence: evidence,
        emailVerifiedBooking: { bookingStatus: "booked", priceLabel: "quote" },
      },
    ]);

    session.actor = owner;

    // 1) add_item with override: { recordPaid: true } (no override.item required)
    const r1 = await applyRoute.POST(
      jsonReq("POST", `/api/trips/${trip.id}/proposals/${propId}/apply`, {
        opId: "op-add-quote",
        override: { recordPaid: true },
      }),
      ctx({ tripId: trip.id, proposalId: propId }),
    );
    expect(r1.status).toBe(200);
    const body1 = (await r1.json()) as ApplyProposalResponse;
    expect(body1.appliedItemIds).toHaveLength(1);

    // 2) update_item with override: { recordPaid: true } (no override.patch required)
    const r2 = await applyRoute.POST(
      jsonReq("POST", `/api/trips/${trip.id}/proposals/${propId}/apply`, {
        opId: "op-upd-quote",
        override: { recordPaid: true },
      }),
      ctx({ tripId: trip.id, proposalId: propId }),
    );
    expect(r2.status).toBe(200);

    // 3) add_item with recordPaid omitted leaves paidPrice null
    const r3 = await applyRoute.POST(
      jsonReq("POST", `/api/trips/${trip.id}/proposals/${propId}/apply`, {
        opId: "op-add-unpaid",
      }),
      ctx({ tripId: trip.id, proposalId: propId }),
    );
    expect(r3.status).toBe(200);
    const body3 = (await r3.json()) as ApplyProposalResponse;

    const detail = await getTripDetail(testDb(), owner, trip.id, NOW);
    const addedPaid = detail.items.find((i) => i.id === body1.appliedItemIds[0])!;
    expect(addedPaid.plannedPrice).toEqual({ amount: "45.5", currency: "USD", label: "quote", source: "owner" });
    expect(addedPaid.paidPrice).toEqual({
      amount: "45.5",
      currency: "USD",
      paidDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    });

    const updatedPaid = detail.items.find((i) => i.id === existing.id)!;
    expect(updatedPaid.plannedPrice).toEqual({ amount: "68000", currency: "JPY", label: "quote", source: "owner" });
    expect(updatedPaid.paidPrice).toEqual({
      amount: "68000",
      currency: "JPY",
      paidDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    });

    const addedUnpaid = detail.items.find((i) => i.id === body3.appliedItemIds[0])!;
    expect(addedUnpaid.plannedPrice).toEqual({ amount: "220", currency: "USD", label: "quote", source: "owner" });
    expect(addedUnpaid.paidPrice).toBeNull();
  });

  it("rejects recordPaid=true on non-email, estimate, unpriced, non-item ops (422) and non-creator collaborators (403)", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    await grant(trip.id, coOwner, "accepted", "owner");

    const propId = await insertProposal(trip.id, owner.userId, [
      {
        opId: "op-no-email",
        kind: "add_item",
        status: "pending",
        item: {
          type: "activity",
          title: "AI Suggestion",
          bookingStatus: "not_required",
          plannedPrice: { amount: "30", currency: "USD" },
        },
      },
      {
        opId: "op-estimate",
        kind: "add_item",
        status: "pending",
        item: {
          type: "activity",
          title: "Email Estimate Only",
          bookingStatus: "not_required",
          plannedPrice: { amount: "50", currency: "USD" },
        },
        emailEvidence: evidence,
        emailVerifiedBooking: { bookingStatus: "booked", priceLabel: "estimate" },
      },
      {
        opId: "op-no-price",
        kind: "add_item",
        status: "pending",
        item: {
          type: "activity",
          title: "Email No Price",
          bookingStatus: "not_required",
        },
        emailEvidence: evidence,
        emailVerifiedBooking: { bookingStatus: "booked" },
      },
      {
        opId: "op-details",
        kind: "set_trip_details",
        status: "pending",
        title: "Renamed Trip",
      },
    ]);

    // Collaborator who didn't scan Gmail -> 403 (GMAIL-5)
    session.actor = coOwner;
    const collabRes = await applyRoute.POST(
      jsonReq("POST", `/api/trips/${trip.id}/proposals/${propId}/apply`, {
        opId: "op-estimate",
        override: { recordPaid: true },
      }),
      ctx({ tripId: trip.id, proposalId: propId }),
    );
    expect(collabRes.status).toBe(403);

    session.actor = owner;

    // Non-email proposal -> 422
    const rNoEmail = await applyRoute.POST(
      jsonReq("POST", `/api/trips/${trip.id}/proposals/${propId}/apply`, {
        opId: "op-no-email",
        override: { recordPaid: true },
      }),
      ctx({ tripId: trip.id, proposalId: propId }),
    );
    expect(rNoEmail.status).toBe(422);

    // Estimate priceLabel -> 422
    const rEst = await applyRoute.POST(
      jsonReq("POST", `/api/trips/${trip.id}/proposals/${propId}/apply`, {
        opId: "op-estimate",
        override: { recordPaid: true },
      }),
      ctx({ tripId: trip.id, proposalId: propId }),
    );
    expect(rEst.status).toBe(422);

    // Missing plannedPrice -> 422
    const rNoPrice = await applyRoute.POST(
      jsonReq("POST", `/api/trips/${trip.id}/proposals/${propId}/apply`, {
        opId: "op-no-price",
        override: { recordPaid: true },
      }),
      ctx({ tripId: trip.id, proposalId: propId }),
    );
    expect(rNoPrice.status).toBe(422);

    // set_trip_details with recordPaid -> 422
    const rDetails = await applyRoute.POST(
      jsonReq("POST", `/api/trips/${trip.id}/proposals/${propId}/apply`, {
        opId: "op-details",
        override: { tripDetails: { title: "Renamed" }, recordPaid: true },
      }),
      ctx({ tripId: trip.id, proposalId: propId }),
    );
    expect(rDetails.status).toBe(422);
  });

  it("rejects recordPaid on update_item when already paid or when patch omits plannedPrice (GMAIL-8)", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    const alreadyPaid = await createItem(
      testDb(),
      owner,
      trip.id,
      event({
        type: "lodging",
        title: "Prepaid Boutique Stay",
        localDate: "2026-11-16",
        plannedPrice: { amount: "80", currency: "EUR", label: "quote" },
        paidPrice: { amount: "80", currency: "EUR", paidDate: "2026-11-01" },
      }),
      NOW,
    );
    const unpaidItem = await createItem(
      testDb(),
      owner,
      trip.id,
      event({
        title: "Museum Entry",
        localDate: "2026-11-17",
        plannedPrice: { amount: "45", currency: "EUR", label: "estimate" },
      }),
      NOW,
    );

    const propId = await insertProposal(trip.id, owner.userId, [
      {
        opId: "op-upd-paid",
        kind: "update_item",
        status: "pending",
        itemId: alreadyPaid.id,
        itemTitle: alreadyPaid.title,
        baseVersion: alreadyPaid.version,
        changes: [],
        patch: {
          plannedPrice: { amount: "120", currency: "EUR" },
        },
        emailEvidence: evidence,
        emailVerifiedBooking: { priceLabel: "quote", confirmationRef: "PAID-OVR" },
      },
      {
        opId: "op-upd-noprice",
        kind: "update_item",
        status: "pending",
        itemId: unpaidItem.id,
        itemTitle: unpaidItem.title,
        baseVersion: unpaidItem.version,
        changes: [],
        patch: {
          notes: "Confirmation code updated",
        },
        emailEvidence: evidence,
        emailVerifiedBooking: { priceLabel: "quote", confirmationRef: "MUS-441" },
      },
    ]);

    session.actor = owner;

    // 1. Existing paidPrice (80 EUR) cannot be overwritten on apply -> 422 and stays 80 EUR
    const resPaidConflict = await applyRoute.POST(
      jsonReq("POST", `/api/trips/${trip.id}/proposals/${propId}/apply`, {
        opId: "op-upd-paid",
        override: { recordPaid: true },
      }),
      ctx({ tripId: trip.id, proposalId: propId }),
    );
    expect(resPaidConflict.status).toBe(422);

    // 2. Patch without plannedPrice cannot record a pre-existing item price as paid -> 422
    const resMissingPrice = await applyRoute.POST(
      jsonReq("POST", `/api/trips/${trip.id}/proposals/${propId}/apply`, {
        opId: "op-upd-noprice",
        override: { recordPaid: true },
      }),
      ctx({ tripId: trip.id, proposalId: propId }),
    );
    expect(resMissingPrice.status).toBe(422);

    const detail = await getTripDetail(testDb(), owner, trip.id, NOW);
    const savedPaid = detail.items.find((i) => i.id === alreadyPaid.id);
    expect(savedPaid?.paidPrice).toEqual({ amount: "80", currency: "EUR", paidDate: "2026-11-01" });
    const savedUnpaid = detail.items.find((i) => i.id === unpaidItem.id);
    expect(savedUnpaid?.paidPrice).toBeNull();
  });
});
