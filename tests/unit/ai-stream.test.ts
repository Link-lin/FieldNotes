import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiStreamEvent } from "@/shared/ai-chat";
import { lastWriteAt } from "@/lib/api";
import { streamAiChat, streamAiRun } from "@/lib/ai-stream";

function sseResponse(chunks: Array<string | Uint8Array>, init?: ResponseInit): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : chunk);
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
    ...init,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("streamAiChat", () => {
  it("parses SSE frames split across arbitrary chunk and UTF-8 byte boundaries", async () => {
    const encoder = new TextEncoder();
    const frame1 = `data: ${JSON.stringify({ type: "token", text: "Hello " })}\n\n`;
    const frame2 = `data: ${JSON.stringify({ type: "token", text: "京都 ⛩️" })}\r\n\r\n`;
    const frame3 = `data: ${JSON.stringify({ type: "done", message: { role: "assistant", content: "Hello 京都 ⛩️" } })}\n\n`;
    const allBytes = encoder.encode(frame1 + frame2 + frame3);

    // Slice into tiny 5-byte chunks so JSON, CRLF delimiters, and multi-byte UTF-8 sequences split mid-chunk.
    const chunks: Uint8Array[] = [];
    for (let i = 0; i < allBytes.length; i += 5) {
      chunks.push(allBytes.slice(i, i + 5));
    }

    const fetchMock = vi.fn().mockResolvedValue(sseResponse(chunks));
    vi.stubGlobal("fetch", fetchMock);

    const events: AiStreamEvent[] = [];
    const result = await streamAiChat("/api/ai/chat/draft", { messages: [] }, { onEvent: (e) => events.push(e) });

    expect(result).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/ai/chat/draft",
      expect.objectContaining({
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
      }),
    );
    expect(events).toEqual([
      { type: "token", text: "Hello " },
      { type: "token", text: "京都 ⛩️" },
      { type: "done", message: { role: "assistant", content: "Hello 京都 ⛩️" } },
    ]);
  });

  it("handles multiple events inside a single chunk, comments, and trailing unflushed frame", async () => {
    const chunk = [
      ": keep-alive",
      "",
      `event: message\ndata: ${JSON.stringify({ type: "tool_status", step: "staging_proposal", detail: "Staging proposed changes on itinerary…" })}`,
      "",
      `data: ${JSON.stringify({ type: "token", text: "Here is a plan." })}`,
      "",
      `data: ${JSON.stringify({ type: "done", message: { role: "assistant", content: "Here is a plan." } })}`,
    ].join("\n");

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse([chunk])));

    const events: AiStreamEvent[] = [];
    const result = await streamAiChat(
      "/api/trips/123/chat",
      { message: "Plan it" },
      { onEvent: (e) => events.push(e) },
    );

    expect(result).toEqual({ ok: true });
    expect(events).toEqual([
      { type: "tool_status", step: "staging_proposal", detail: "Staging proposed changes on itinerary…" },
      { type: "token", text: "Here is a plan." },
      { type: "done", message: { role: "assistant", content: "Here is a plan." } },
    ]);
  });

  it("parses Field Notes JSON errors on non-2xx HTTP responses", async () => {
    const errorRes = new Response(
      JSON.stringify({
        error: {
          code: "rate_limited",
          message: "Too many messages right now. Wait a moment and try again.",
          fields: [],
        },
      }),
      { status: 429, headers: { "Content-Type": "application/json" } },
    );
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(errorRes));

    const events: AiStreamEvent[] = [];
    const result = await streamAiChat("/api/trips/123/chat", { message: "Hi" }, { onEvent: (e) => events.push(e) });

    expect(events).toEqual([]);
    expect(result).toEqual({
      ok: false,
      aborted: false,
      status: 429,
      code: "rate_limited",
      message: "Too many messages right now. Wait a moment and try again.",
    });
  });

  it("falls back cleanly when a non-2xx HTTP error has a non-JSON body", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("Bad Gateway", { status: 502 })));

    const result = await streamAiChat("/api/ai/chat/draft", {}, { onEvent: () => {} });

    expect(result).toEqual({
      ok: false,
      aborted: false,
      status: 502,
      code: "error",
      message: "Something went wrong. Try again.",
    });
  });

  it("handles abort cleanly before fetch and mid-stream", async () => {
    const preAborted = new AbortController();
    preAborted.abort();
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const r1 = await streamAiChat("/api/ai/chat/draft", {}, { signal: preAborted.signal, onEvent: () => {} });
    expect(r1).toEqual({ ok: false, aborted: true });
    expect(fetchSpy).not.toHaveBeenCalled();

    const midController = new AbortController();
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "token", text: "Part 1" })}\n\n`));
      },
      pull() {
        return new Promise((_resolve, reject) => {
          midController.signal.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        });
      },
    });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } })),
    );

    const events: AiStreamEvent[] = [];
    const pending = streamAiChat(
      "/api/ai/chat/draft",
      {},
      {
        signal: midController.signal,
        onEvent: (e) => {
          events.push(e);
          midController.abort();
        },
      },
    );

    const r2 = await pending;
    expect(events).toEqual([{ type: "token", text: "Part 1" }]);
    expect(r2).toEqual({ ok: false, aborted: true });
  });

  it("ignores malformed JSON, unknown event schemas, and [DONE] sentinels without failing valid frames", async () => {
    const chunk = [
      "data: not-valid-json",
      "",
      `data: ${JSON.stringify({ type: "unknown_event", foo: "bar" })}`,
      "",
      `data: ${JSON.stringify({ type: "token", text: 12345 })}`,
      "",
      `data: ${JSON.stringify({ type: "token", text: "Valid text" })}`,
      "",
      "data: [DONE]",
      "",
      `data: ${JSON.stringify({ type: "error", code: "upstream", message: "Upstream timed out." })}`,
      "",
    ].join("\n");

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse([chunk])));

    const events: AiStreamEvent[] = [];
    const result = await streamAiChat("/api/ai/chat/draft", {}, { onEvent: (e) => events.push(e) });

    expect(result).toEqual({ ok: true });
    expect(events).toEqual([
      { type: "token", text: "Valid text" },
      { type: "error", code: "upstream", message: "Upstream timed out." },
    ]);
  });

  it("returns network error result when fetch rejects", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));

    const result = await streamAiChat("/api/ai/chat/draft", {}, { onEvent: () => {} });

    expect(result).toEqual({
      ok: false,
      aborted: false,
      status: 0,
      code: "network",
      message: "Couldn't reach the server. Check your connection and try again.",
    });
  });
});

describe("streamAiRun", () => {
  const RUN_ID = "11111111-1111-4111-8111-111111111111";

  it("streams GET SSE events including run_started and cancelled", async () => {
    const chunk = [
      `data: ${JSON.stringify({ type: "run_started", runId: RUN_ID })}`,
      "",
      `data: ${JSON.stringify({ type: "tool_status", step: "staging_proposal", detail: "Staging proposed changes on itinerary…" })}`,
      "",
      `data: ${JSON.stringify({ type: "token", text: "Replayed text" })}`,
      "",
      `data: ${JSON.stringify({ type: "cancelled", runId: RUN_ID })}`,
      "",
    ].join("\n");

    const fetchMock = vi.fn().mockResolvedValue(sseResponse([chunk]));
    vi.stubGlobal("fetch", fetchMock);

    const events: AiStreamEvent[] = [];
    const res = await streamAiRun("/api/trips/123/chat/stream", { onEvent: (e) => events.push(e) });

    expect(res).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/trips/123/chat/stream",
      expect.objectContaining({
        method: "GET",
        credentials: "same-origin",
        headers: { Accept: "text/event-stream" },
      }),
    );
    expect(events).toEqual([
      { type: "run_started", runId: RUN_ID },
      { type: "tool_status", step: "staging_proposal", detail: "Staging proposed changes on itinerary…" },
      { type: "token", text: "Replayed text" },
      { type: "cancelled", runId: RUN_ID },
    ]);
  });

  it("returns { ok: true, ended: true } cleanly on 204 No Content", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 204 })));

    const events: AiStreamEvent[] = [];
    const res = await streamAiRun("/api/trips/123/chat/stream", { onEvent: (e) => events.push(e) });

    expect(events).toEqual([]);
    expect(res).toEqual({ ok: true, ended: true });
  });

  it("detaches cleanly with aborted: true when signal aborts", async () => {
    const controller = new AbortController();
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "run_started", runId: RUN_ID })}\n\n`));
      },
      pull() {
        return new Promise((_resolve, reject) => {
          controller.signal.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        });
      },
    });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } })),
    );

    const events: AiStreamEvent[] = [];
    const res = await streamAiRun("/api/trips/123/chat/stream", {
      signal: controller.signal,
      onEvent: (e) => {
        events.push(e);
        controller.abort();
      },
    });

    expect(events).toEqual([{ type: "run_started", runId: RUN_ID }]);
    expect(res).toEqual({ ok: false, aborted: true });
  });

  it("records markOwnWrite on streamAiChat POST and run_started", async () => {
    const before = lastWriteAt();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          sseResponse([
            `data: ${JSON.stringify({ type: "run_started", runId: RUN_ID })}\n\n`,
            `data: ${JSON.stringify({ type: "done", message: { role: "assistant", content: "Done" } })}\n\n`,
          ]),
        ),
    );
    const events: AiStreamEvent[] = [];
    const res = await streamAiChat("/api/trips/123/chat", { message: "Hi" }, { onEvent: (e) => events.push(e) });
    expect(res).toEqual({ ok: true });
    expect(lastWriteAt()).toBeGreaterThanOrEqual(before);
    expect(lastWriteAt()).toBeGreaterThan(0);
  });
});
