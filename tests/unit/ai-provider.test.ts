import { dayStartMs } from "@/shared/weather";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PlanItemRow, TripRow } from "@/server/core/db/schema";
import { buildDraftContext, buildTripContext } from "@/server/modules/ai/context";
import type { PlanItemDTO } from "@/shared/dto";
import {
  AiProviderError,
  buildProviderRequest,
  parseSseStream,
  streamProviderTurn,
  type ProviderStreamChunk,
} from "@/server/modules/ai/provider";
import {
  buildProposalFieldChanges,
  buildUndoBeforeFields,
  draftChatTools,
  tripChatTools,
  validateDraftProposalArgs,
  validateSmallChangeArgs,
  validateTripProposalArgs,
} from "@/server/modules/ai/tools";
import { itemDto } from "@/server/modules/items/items.mapper";
import { itemInputOf } from "@/server/modules/items/items.ai";

type RecordedRequest = {
  path: string;
  auth: string | undefined;
  body: Record<string, unknown>;
};

let server: Server;
let baseUrl = "";
let nextHandler: (req: RecordedRequest, res: ServerResponse) => void = (_req, res) => {
  res.writeHead(404).end();
};
const recorded: RecordedRequest[] = [];

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const raw = await readBody(req);
    const entry: RecordedRequest = {
      path: req.url ?? "",
      auth: req.headers.authorization,
      body: raw ? (JSON.parse(raw) as Record<string, unknown>) : {},
    };
    recorded.push(entry);
    nextHandler(entry, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind mock AI server");
  baseUrl = `http://127.0.0.1:${addr.port}/v1`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
});

async function collect(gen: AsyncIterable<ProviderStreamChunk>): Promise<ProviderStreamChunk[]> {
  const out: ProviderStreamChunk[] = [];
  for await (const chunk of gen) out.push(chunk);
  return out;
}

describe("parseSseStream", () => {
  it("parses frames split across arbitrary byte chunks with CRLF and comments", async () => {
    const encoder = new TextEncoder();
    const parts = [
      ": keepalive\r\n",
      "event: response.output_text.delta\r\nda",
      'ta: {"delta":"Hel',
      'lo"}\r\n\r\n',
      'data: {"delta":" world"}\n',
      "\n",
    ];
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const p of parts) controller.enqueue(encoder.encode(p));
        controller.close();
      },
    });
    const frames = [];
    for await (const f of parseSseStream(stream)) frames.push(f);
    expect(frames).toEqual([
      { event: "response.output_text.delta", data: '{"delta":"Hello"}' },
      { event: null, data: '{"delta":" world"}' },
    ]);
  });
});

describe("provider adapter (/v1/responses and /v1/chat/completions)", () => {
  it("streams text deltas and incremental tool calls in responses mode with multi-turn continuation", async () => {
    recorded.length = 0;
    nextHandler = (_req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Sure, "}\n\n');
      res.write(
        'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"adding it."}\n\n',
      );
      res.write(
        'event: response.output_item.added\ndata: {"type":"response.output_item.added","output_index":1,"item":{"id":"fc_1","type":"function_call","call_id":"call_abc","name":"apply_small_change","arguments":""}}\n\n',
      );
      res.write(
        'event: response.function_call_arguments.delta\ndata: {"type":"response.function_call_arguments.delta","item_id":"fc_1","output_index":1,"delta":"{\\"action\\":\\"add_item\\","}\n\n',
      );
      res.write(
        'event: response.function_call_arguments.delta\ndata: {"type":"response.function_call_arguments.delta","item_id":"fc_1","output_index":1,"delta":"\\"summary\\":\\"Add ramen\\"}"}\n\n',
      );
      res.write(
        'event: response.function_call_arguments.done\ndata: {"type":"response.function_call_arguments.done","item_id":"fc_1","output_index":1,"arguments":"{\\"action\\":\\"add_item\\",\\"summary\\":\\"Add ramen\\"}"}\n\n',
      );
      res.write(
        'event: response.output_item.done\ndata: {"type":"response.output_item.done","output_index":1,"item":{"id":"fc_1","type":"function_call","call_id":"call_abc","name":"apply_small_change","arguments":"{\\"action\\":\\"add_item\\",\\"summary\\":\\"Add ramen\\"}"}}\n\n',
      );
      res.write('event: response.completed\ndata: {"type":"response.completed","response":{"output":[]}}\n\n');
      res.end();
    };

    const chunks = await collect(
      streamProviderTurn({
        config: { baseUrl, apiKey: "test-secret-key", model: "gpt-5.4", mode: "responses" },
        instructions: "System prompt",
        messages: [
          { role: "user", content: "Add ramen" },
          {
            role: "assistant",
            content: "",
            toolCalls: [{ id: "call_prev", name: "apply_small_change", argumentsJson: "{}" }],
          },
          { role: "tool", callId: "call_prev", name: "apply_small_change", output: '{"ok":false}' },
        ],
        tools: tripChatTools("owner"),
      }),
    );

    expect(chunks).toEqual([
      { type: "text_delta", text: "Sure, " },
      { type: "text_delta", text: "adding it." },
      { type: "tool_call_start", callId: "call_abc", name: "apply_small_change" },
      {
        type: "tool_call",
        call: {
          id: "call_abc",
          name: "apply_small_change",
          argumentsJson: '{"action":"add_item","summary":"Add ramen"}',
        },
      },
      { type: "completed" },
    ]);

    expect(recorded).toHaveLength(1);
    expect(recorded[0]!.path).toBe("/v1/responses");
    expect(recorded[0]!.auth).toBe("Bearer test-secret-key");
    expect(recorded[0]!.body.store).toBe(false);
    expect(recorded[0]!.body.stream).toBe(true);
    expect(recorded[0]!.body.instructions).toBe("System prompt");
    expect(recorded[0]!.body.input).toEqual([
      { type: "message", role: "user", content: "Add ramen" },
      { type: "function_call", call_id: "call_prev", name: "apply_small_change", arguments: "{}" },
      { type: "function_call_output", call_id: "call_prev", output: '{"ok":false}' },
    ]);
  });

  it("streams text deltas and tool calls in chat completions mode with tool continuation", async () => {
    recorded.length = 0;
    nextHandler = (_req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write('data: {"choices":[{"delta":{"content":"Working on it."},"finish_reason":null}]}\n\n');
      res.write(
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_chat_1","type":"function","function":{"name":"propose_changes","arguments":"{\\"summary\\":"}}]},"finish_reason":null}]}\n\n',
      );
      res.write(
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"Kyoto\\",\\"ops\\":[]}"}}]},"finish_reason":"tool_calls"}]}\n\n',
      );
      res.write("data: [DONE]\n\n");
      res.end();
    };

    const chunks = await collect(
      streamProviderTurn({
        config: { baseUrl, apiKey: null, model: "gpt-5.4-mini", mode: "chat" },
        instructions: "Draft prompt",
        messages: [
          { role: "user", content: "Plan Kyoto" },
          {
            role: "assistant",
            content: "",
            toolCalls: [{ id: "call_0", name: "propose_changes", argumentsJson: "{}" }],
          },
          { role: "tool", callId: "call_0", name: "propose_changes", output: '{"ok":false}' },
        ],
        tools: draftChatTools(),
      }),
    );

    expect(chunks).toEqual([
      { type: "text_delta", text: "Working on it." },
      { type: "tool_call_start", callId: "call_chat_1", name: "propose_changes" },
      {
        type: "tool_call",
        call: { id: "call_chat_1", name: "propose_changes", argumentsJson: '{"summary":"Kyoto","ops":[]}' },
      },
      { type: "completed" },
    ]);

    expect(recorded[0]!.path).toBe("/v1/chat/completions");
    expect(recorded[0]!.auth).toBeUndefined();
    const sentMessages = recorded[0]!.body.messages as Array<Record<string, unknown>>;
    expect(sentMessages[0]).toEqual({ role: "system", content: "Draft prompt" });
    expect(sentMessages[2]).toMatchObject({
      role: "assistant",
      tool_calls: [{ id: "call_0", type: "function", function: { name: "propose_changes", arguments: "{}" } }],
    });
    expect(sentMessages[3]).toEqual({
      role: "tool",
      tool_call_id: "call_0",
      name: "propose_changes",
      content: '{"ok":false}',
    });
  });

  it("maps upstream HTTP failures, SSE error events, timeouts, and aborts to safe AiProviderErrors", async () => {
    nextHandler = (_req, res) => {
      res.writeHead(429, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "secret internal prompt echo" } }));
    };
    await expect(
      collect(
        streamProviderTurn({
          config: { baseUrl, apiKey: "k", model: "gpt-5.4", mode: "responses" },
          instructions: "sys",
          messages: [{ role: "user", content: "hi" }],
          tools: [],
        }),
      ),
    ).rejects.toMatchObject({ name: "AiProviderError", code: "provider_rate_limit", status: 429 });

    nextHandler = (_req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write('event: response.failed\ndata: {"type":"response.failed","error":{"message":"upstream fail"}}\n\n');
      res.end();
    };
    await expect(
      collect(
        streamProviderTurn({
          config: { baseUrl, apiKey: null, model: "gpt-5.4", mode: "responses" },
          instructions: "sys",
          messages: [{ role: "user", content: "hi" }],
          tools: [],
        }),
      ),
    ).rejects.toMatchObject({ name: "AiProviderError", code: "provider_error" });

    // Timeout
    nextHandler = (_req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      // Never end — trigger timeout
      const timer = setTimeout(() => res.end(), 500);
      res.on("close", () => clearTimeout(timer));
    };
    await expect(
      collect(
        streamProviderTurn({
          config: { baseUrl, apiKey: null, model: "gpt-5.4", mode: "responses" },
          instructions: "sys",
          messages: [{ role: "user", content: "hi" }],
          tools: [],
          timeoutMs: 60,
        }),
      ),
    ).rejects.toSatisfy((err: unknown) => err instanceof AiProviderError && err.code === "provider_timeout");

    // Caller abort
    const ac = new AbortController();
    ac.abort();
    await expect(
      collect(
        streamProviderTurn({
          config: { baseUrl, apiKey: null, model: "gpt-5.4", mode: "responses" },
          instructions: "sys",
          messages: [{ role: "user", content: "hi" }],
          tools: [],
          signal: ac.signal,
        }),
      ),
    ).rejects.toSatisfy((err: unknown) => err instanceof AiProviderError && err.code === "aborted");
  });

  it("throws upstream_truncated when an SSE stream closes without completion", async () => {
    nextHandler = (_req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Halfway"}\n\n');
      res.end();
    };
    await expect(
      collect(
        streamProviderTurn({
          config: { baseUrl, apiKey: null, model: "gpt-5.4", mode: "responses" },
          instructions: "sys",
          messages: [{ role: "user", content: "hi" }],
          tools: [],
        }),
      ),
    ).rejects.toMatchObject({ name: "AiProviderError", code: "upstream_truncated" });

    nextHandler = (_req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write('data: {"choices":[{"delta":{"content":"Halfway"},"finish_reason":null}]}\n\n');
      res.end();
    };
    await expect(
      collect(
        streamProviderTurn({
          config: { baseUrl, apiKey: null, model: "gpt-5.4", mode: "chat" },
          instructions: "sys",
          messages: [{ role: "user", content: "hi" }],
          tools: [],
        }),
      ),
    ).rejects.toMatchObject({ name: "AiProviderError", code: "upstream_truncated" });
  });

  it("omits empty tools array when building requests", () => {
    const req = buildProviderRequest({
      config: { baseUrl: "http://127.0.0.1:8317/v1", apiKey: null, model: "gpt-5.4", mode: "responses" },
      instructions: "sys",
      messages: [{ role: "user", content: "hello" }],
      tools: [],
    });
    expect(req.body.tools).toBeUndefined();
  });
});

describe("context builder and tool validation", () => {
  const trip: TripRow = {
    id: "11111111-1111-4111-8111-111111111111",
    owner_user_id: "22222222-2222-4222-8222-222222222222",
    title: "Kyoto Autumn",
    destination: "Kyoto, Japan",
    atlas_latitude: "35.01160",
    atlas_longitude: "135.76810",
    atlas_source: "catalog",
    start_date: "2026-11-15",
    end_date: "2026-11-22",
    time_zone: "Asia/Tokyo",
    budget_amount: "3500.0000",
    budget_currency: "USD",
    cover_hash: null,
    cover_width: null,
    cover_height: null,
    version: 3,
    created_at: new Date("2026-09-01T00:00:00Z"),
    updated_at: new Date("2026-09-01T00:00:00Z"),
  };

  const itemRow: PlanItemRow = {
    id: "33333333-3333-4333-8333-333333333333",
    trip_id: trip.id,
    type: "meal",
    title: "Dinner in Gion",
    location: "Gion, Kyoto",
    notes: "x".repeat(450),
    links: [],
    map_url: null,
    latitude: null,
    longitude: null,
    pin_source: null,
    source: "manual",
    reviewed_at: null,
    outcome: null,
    person_edited_at: null,
    is_copy: false,
    local_date: "2026-11-16",
    local_time: "18:30:00",
    time_zone: null,
    time_disambiguation: null,
    duration_minutes: 90,
    planned_departure_date: null,
    airline: null,
    flight_number: null,
    departure_airport_code: null,
    departure_local_datetime: null,
    departure_time_zone: null,
    departure_disambiguation: null,
    arrival_airport_code: null,
    arrival_local_datetime: null,
    arrival_time_zone: null,
    arrival_disambiguation: null,
    booking_status: "needs_booking",
    booking_due_date: null,
    planned_amount: "80.0000",
    planned_currency: "USD",
    price_label: "estimate",
    price_source: "owner",
    paid_amount: null,
    paid_currency: null,
    paid_date: null,
    paid_by_user_id: null,
    confirmation_ref: null,
    deleted_at: null,
    version: 4,
    created_at: new Date("2026-09-02T00:00:00Z"),
    updated_at: new Date("2026-09-02T00:00:00Z"),
  };

  const itemDtoObj = itemDto(itemRow, trip.time_zone, "2026-09-26");
  const itemsById = new Map([[itemRow.id, { dto: itemDtoObj, row: itemRow }]]);

  it("truncates long item notes in the trip snapshot and adapts role/empty-trip guidance", () => {
    const emptyPrompt = buildTripContext({
      trip,
      role: "owner",
      items: [],
      pendingProposals: [],
      today: "2026-09-26",
      nowMs: 0,
    });
    expect(emptyPrompt).toContain("0 itinerary items");
    expect(emptyPrompt).toContain("trip `owner`");

    const populatedEditorPrompt = buildTripContext({
      trip,
      role: "editor",
      items: [itemDtoObj],
      pendingProposals: [],
      today: "2026-09-26",
      nowMs: Date.parse("2026-09-26T12:00:00Z"),
    });
    expect(populatedEditorPrompt).toContain("trip `editor`");
    expect(populatedEditorPrompt).toContain("Do NOT propose `set_trip_details`");
    expect(populatedEditorPrompt).not.toContain("x".repeat(350));
    expect(populatedEditorPrompt).toContain(`${"x".repeat(299)}…`);

    // TRIP-20: with no forecast it is told it has none; with one, when it was read.
    const onTrip = {
      trip,
      role: "editor" as const,
      items: [],
      pendingProposals: [],
      today: trip.start_date,
      nowMs: Date.parse(`${trip.start_date}T03:00:00Z`),
    };
    expect(buildTripContext(onTrip)).toContain("you don't know the weather");
    const from = dayStartMs(trip.start_date, trip.time_zone);
    const all = (v: number) => Array(48).fill(v);
    const withForecast = buildTripContext({
      ...onTrip,
      items: [{ ...itemDtoObj, type: "activity", coordinates: { latitude: 35, longitude: 135.77, source: "lookup" } }],
      forecast: {
        readAt: onTrip.nowMs,
        from,
        places: [{ latitude: 35, longitude: 135.77, temperature: all(18), code: all(63), chance: all(90), mm: all(2) }],
      },
    });
    expect(withForecast).toContain('"forecast":{"readAt":"');
    expect(withForecast).toContain('"highC":18,"lowC":18,"sky":"rain"');
    expect(withForecast).toContain("Call it a forecast");
    expect(withForecast).not.toContain("you don't know the weather");

    const draftPrompt = buildDraftContext({
      draftTrip: { destination: "Lisbon, Portugal" },
      draftItems: [],
    });
    expect(draftPrompt).toContain("/trips/new");
    expect(draftPrompt).toContain("Lisbon, Portugal");
  });

  it("enforces small-change boundaries, role rules, field diffs, and undo field extraction", () => {
    // Rejects delete in apply_small_change
    const delSmall = validateSmallChangeArgs(
      { action: "delete_item", summary: "Remove", itemId: itemRow.id },
      { trip, itemsById, liveItemCount: 1 },
    );
    expect(delSmall.ok).toBe(false);

    // Rejects Booked in apply_small_change
    const bookedSmall = validateSmallChangeArgs(
      {
        action: "add_item",
        summary: "Add hotel",
        item: { type: "lodging", title: "Ryokan", bookingStatus: "booked", localDate: "2026-11-16" },
      },
      { trip, itemsById, liveItemCount: 1 },
    );
    expect(bookedSmall.ok).toBe(false);

    // Rejects set_trip_details for editor
    const editorDetails = validateTripProposalArgs(
      { summary: "Rename trip", ops: [{ kind: "set_trip_details", title: "New Name" }] },
      { trip, role: "editor", itemsById, liveItemCount: 1 },
    );
    expect(editorDetails.ok).toBe(false);

    // Valid update_item captures live baseVersion and readable changes diff
    const validUpdate = validateTripProposalArgs(
      {
        summary: "Move dinner later",
        ops: [
          {
            kind: "update_item",
            itemId: itemRow.id,
            patch: { localTime: "19:30", plannedPrice: { amount: "95", currency: "USD" } },
          },
        ],
      },
      { trip, role: "editor", itemsById, liveItemCount: 1 },
    );
    expect(validUpdate.ok).toBe(true);
    if (validUpdate.ok) {
      const op = validUpdate.data.ops[0]!;
      expect(op.kind).toBe("update_item");
      if (op.kind === "update_item") {
        expect(op.baseVersion).toBe(4);
        expect(op.itemTitle).toBe("Dinner in Gion");
        expect(op.changes).toEqual([
          { field: "Price", before: "80 USD", after: "95 USD" },
          { field: "Time", before: "18:30", after: "19:30" },
        ]);
      }
    }

    // Rejects unknown itemId in draft update_item
    const missingDraftUpdate = validateDraftProposalArgs(
      { summary: "Edit", ops: [{ kind: "update_item", itemId: itemRow.id, patch: { title: "X" } }] },
      { draftTrip: {}, draftItemCount: 0, draftItems: [] },
    );
    expect(missingDraftUpdate.ok).toBe(false);

    // Accepts valid draft update_item and delete_item targeting draftItems while preserving Booked prohibition
    const existingDraftItems = [
      {
        opId: "draft-dinner",
        item: {
          type: "meal" as const,
          title: "Dinner in Gion",
          bookingStatus: "needs_booking" as const,
          localDate: "2026-11-16",
          localTime: "18:30",
          timeZone: null,
          durationMinutes: 90,
          location: "Gion",
          notes: null,
          links: [],
          plannedPrice: { amount: "80", currency: "USD" },
        },
      },
    ];
    const validDraftEdit = validateDraftProposalArgs(
      {
        summary: "Push dinner to 19:30",
        ops: [{ kind: "update_item", itemId: "draft-dinner", patch: { localTime: "19:30" } }],
      },
      { draftTrip: {}, draftItemCount: existingDraftItems.length, draftItems: existingDraftItems },
    );
    expect(validDraftEdit.ok).toBe(true);
    if (validDraftEdit.ok && validDraftEdit.data.ops[0]?.kind === "update_item") {
      expect(validDraftEdit.data.ops[0].itemId).toBe("draft-dinner");
      expect(validDraftEdit.data.ops[0].patch.localTime).toBe("19:30");
    }

    const validDraftDelete = validateDraftProposalArgs(
      {
        summary: "Drop dinner",
        ops: [{ kind: "delete_item", itemId: "draft-dinner" }],
      },
      { draftTrip: {}, draftItemCount: existingDraftItems.length, draftItems: existingDraftItems },
    );
    expect(validDraftDelete.ok).toBe(true);

    // Validates supersedeOpIds against pendingProposals & rejects unknown opId
    const pendingProposalsList = [
      {
        id: "33333333-3333-4333-8333-333333333331",
        tripId: trip.id,
        messageId: null,
        status: "pending" as const,
        summary: "Dinner tweak",
        ops: [
          {
            opId: "pending-op-1",
            kind: "update_item" as const,
            status: "pending" as const,
            itemId: itemRow.id,
            itemTitle: "Dinner in Gion",
            baseVersion: 4,
            patch: { localTime: "20:00" },
            changes: [{ field: "Time", before: "18:30", after: "20:00" }],
          },
        ],
        createdAt: "2026-10-01T00:00:00.000Z",
        resolvedAt: null,
      },
    ];
    const withSupersede = validateTripProposalArgs(
      {
        summary: "Earlier time",
        supersedeOpIds: ["pending-op-1"],
        ops: [
          {
            kind: "update_item",
            itemId: itemRow.id,
            patch: { localTime: "18:00" },
          },
        ],
      },
      { trip, role: "editor", itemsById, liveItemCount: 1, pendingProposals: pendingProposalsList },
    );
    expect(withSupersede.ok).toBe(true);
    if (withSupersede.ok) expect(withSupersede.data.supersedeOpIds).toEqual(["pending-op-1"]);

    const badSupersede = validateTripProposalArgs(
      {
        summary: "Earlier time",
        supersedeOpIds: ["not-pending"],
        ops: [{ kind: "update_item", itemId: itemRow.id, patch: { localTime: "18:00" } }],
      },
      { trip, role: "editor", itemsById, liveItemCount: 1, pendingProposals: pendingProposalsList },
    );
    expect(badSupersede.ok).toBe(false);

    // buildTripContext includes uiContext, paidPrice/bookingDueDate, expenses, FX rates, & full pending ops without confirmationRef
    const richCtx = buildTripContext({
      trip,
      role: "owner",
      items: [
        {
          ...itemDtoObj,
          confirmationRef: "SECRET-REF-1",
          paidPrice: { amount: "85", currency: "USD", paidDate: "2026-10-01" },
          bookingDueDate: "2026-10-15",
        },
      ],
      expenses: [
        {
          id: "exp-1",
          title: "Rail Pass",
          category: "transport",
          amount: "290",
          currency: "USD",
          expenseDate: "2026-10-01",
          notes: null,
          paidByUserId: trip.owner_user_id,
          createdAt: "2026-10-01T00:00:00.000Z",
          updatedAt: "2026-10-01T00:00:00.000Z",
        },
      ],
      plannedTotals: [
        { currency: "USD", total: "80", unverifiedCount: 1, priceCount: 1, byType: [{ type: "meal", amount: "80" }] },
      ],
      paidTotals: [{ currency: "USD", total: "375", paidCount: 2 }],
      exchangeRates: [
        {
          fromCurrency: "JPY",
          toCurrency: "USD",
          rate: "0.0067",
          source: "manual",
          fetchedAt: null,
          updatedAt: "2026-10-01T00:00:00.000Z",
        },
      ],
      pendingProposals: [
        {
          id: "33333333-3333-4333-8333-333333333331",
          tripId: trip.id,
          messageId: null,
          status: "pending",
          summary: "Dinner tweak",
          ops: [
            {
              opId: "pending-op-1",
              kind: "update_item",
              status: "pending",
              itemId: itemRow.id,
              itemTitle: "Dinner in Gion",
              baseVersion: 4,
              patch: { localTime: "20:00" },
              changes: [{ field: "Time", before: "18:30", after: "20:00" }],
            },
          ],
          createdAt: "2026-10-01T00:00:00.000Z",
          resolvedAt: null,
        },
      ],
      today: "2026-09-26",
      nowMs: Date.parse("2026-09-26T12:00:00Z"),
      uiContext: { activeView: "itinerary", activeDay: "2026-11-16" },
    });
    expect(richCtx).toContain("Day 2 (2026-11-16)");
    expect(richCtx).toContain("Rail Pass");
    expect(richCtx).toContain("2026-10-15");
    expect(richCtx).toContain('"localTime":"20:00"');
    expect(richCtx).not.toContain("SECRET-REF-1");

    // Undo before fields extracts only changed ITEM_FIELDS keys
    const beforeInput = itemInputOf(itemDtoObj);
    const afterInput = { ...beforeInput, localTime: "19:30", title: "Late Dinner in Gion" };
    expect(buildUndoBeforeFields(beforeInput, afterInput)).toEqual({
      title: "Dinner in Gion",
      localTime: "18:30",
    });
    expect(buildProposalFieldChanges(beforeInput, afterInput)).toEqual([
      { field: "Title", before: "Dinner in Gion", after: "Late Dinner in Gion" },
      { field: "Time", before: "18:30", after: "19:30" },
    ]);
  });
});

describe("what the AI knows on the road (CHAT-13)", () => {
  const trip = {
    title: "Kauai",
    destination: "Kauai",
    start_date: "2026-12-21",
    end_date: "2026-12-23",
    time_zone: "Pacific/Honolulu",
    budget_amount: null,
    budget_currency: null,
  } as Parameters<typeof buildTripContext>[0]["trip"];
  /** 22 December on Hawaiʻi's clock. */
  const instant = (time: string) => new Date(`2026-12-22T${time}:00-10:00`).toISOString();
  const event = (title: string, time: string, over: object = {}) =>
    ({
      id: title,
      title,
      type: "activity",
      outcome: null,
      bookingStatus: "not_required",
      durationMinutes: 60,
      localTime: time,
      timelineDate: "2026-12-22",
      sortInstant: instant(time),
      flightDetails: null,
      ...over,
    }) as unknown as PlanItemDTO;

  const contextAt = (today: string, nowMs: number, items: PlanItemDTO[]) =>
    buildTripContext({ trip, role: "owner", items, pendingProposals: [], today, nowMs });
  const snapshot = (text: string) => JSON.parse(text.split("Current live trip snapshot (JSON):\n")[1]!);

  it("gives the local time, now and next, the open time, what stays put and what was done or skipped", () => {
    const flight = event("HA 294", "13:00", {
      type: "flight",
      localTime: null,
      flightDetails: {
        departure: { airportCode: "LIH", localDateTime: "2026-12-22T13:00", timeZone: "Pacific/Honolulu" },
        arrival: { airportCode: "HNL", localDateTime: "2026-12-22T13:40", timeZone: "Pacific/Honolulu" },
      },
    });
    const items = [
      event("Sunrise", "06:30", { outcome: "done" }),
      event("Museum", "08:00", { outcome: "skipped" }),
      event("Beach", "09:30", { durationMinutes: 90 }),
      flight,
      event("Dinner", "19:00", { bookingStatus: "booked" }),
    ];
    const text = contextAt("2026-12-22", Date.parse(instant("10:05")), items);
    expect(snapshot(text).rightNow).toEqual({
      localTime: "10:05",
      on: { itemId: "Beach", title: "Beach", until: "11:00" },
      next: { itemId: "HA 294", title: "HA 294", at: "13:00" },
      openMinutesBeforeNext: 120,
      staysPut: ["13:00 HA 294", "19:00 Dinner"],
      done: ["Sunrise"],
      skipped: ["Museum"],
    });
    expect(text).toContain("You don't know where the traveler is");
  });

  it("says nothing about now outside the trip", () => {
    const text = contextAt("2026-12-20", Date.parse("2026-12-20T20:00:00Z"), []);
    expect(snapshot(text).rightNow).toBeUndefined();
    expect(text).not.toContain("On the road");
  });
});
