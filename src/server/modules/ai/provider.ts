import "server-only";
import type { AiConfig } from "@/server/core/env";

export const PROVIDER_TIMEOUT_MS = 60_000;
export type ProviderToolDefinition = { name: string; description: string; parameters: Record<string, unknown> };
export type ProviderToolCall = { id: string; name: string; argumentsJson: string };
export type ProviderTurnMessage =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: ProviderToolCall[] }
  | { role: "tool"; callId: string; name: string; output: string };

export type ProviderStreamChunk =
  | { type: "text_delta"; text: string }
  | { type: "tool_call_start"; callId: string; name: string }
  | { type: "tool_call"; call: ProviderToolCall }
  | { type: "completed" };

export type ProviderStreamOptions = {
  config: AiConfig;
  instructions: string;
  messages: ProviderTurnMessage[];
  tools: ProviderToolDefinition[];
  signal?: AbortSignal;
  timeoutMs?: number;
};

export class AiProviderError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "AiProviderError";
  }
}

export type SseFrame = { event: string | null; data: string };

/** Parses an SSE byte stream into framed `{ event, data }` records across arbitrary chunk boundaries. */
export async function* parseSseStream(stream: ReadableStream<Uint8Array>): AsyncGenerator<SseFrame> {
  const reader = stream.getReader();
  const decoder = new TextDecoder("utf-8");
  let [buffer, eventName, dataLines] = ["", null as string | null, [] as string[]];
  const flush = (): SseFrame | null => {
    if (!dataLines.length) return ((eventName = null), null);
    const frame = { event: eventName, data: dataLines.join("\n") };
    [eventName, dataLines] = [null, []];
    return frame;
  };
  const consumeLine = (raw: string): SseFrame | null => {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (!line) return flush();
    if (line.startsWith(":")) return null;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let val = colon === -1 ? "" : line.slice(colon + 1);
    if (val.startsWith(" ")) val = val.slice(1);
    if (field === "event") eventName = val;
    else if (field === "data") dataLines.push(val);
    return null;
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      for (let nl: number; (nl = buffer.indexOf("\n")) !== -1;) {
        const frame = consumeLine(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
        if (frame) yield frame;
      }
    }
    buffer += decoder.decode();
    if (buffer) consumeLine(buffer);
    const finalFrame = flush();
    if (finalFrame) yield finalFrame;
  } finally {
    reader.releaseLock();
  }
}

/** Builds the request URL and JSON body for the configured provider mode (exported for unit tests). */
export function buildProviderRequest({ config, instructions, messages, tools }: ProviderStreamOptions) {
  if (config.mode === "responses") {
    const input = messages.flatMap((m): Array<Record<string, unknown>> =>
      m.role === "user"
        ? [{ type: "message", role: "user", content: m.content }]
        : m.role === "tool"
          ? [{ type: "function_call_output", call_id: m.callId, output: m.output }]
          : [
              ...(m.content ? [{ type: "message", role: "assistant", content: m.content }] : []),
              ...(m.toolCalls ?? []).map((tc) => ({
                type: "function_call",
                call_id: tc.id,
                name: tc.name,
                arguments: tc.argumentsJson,
              })),
            ],
    );
    return {
      url: `${config.baseUrl}/responses`,
      body: {
        model: config.model,
        instructions,
        input,
        stream: true,
        store: false,
        ...(tools.length ? { tools: tools.map((t) => ({ type: "function", ...t })) } : {}),
      },
    };
  }
  const chatMessages = [
    { role: "system", content: instructions },
    ...messages.map((m): Record<string, unknown> =>
      m.role === "user"
        ? { role: "user", content: m.content }
        : m.role === "tool"
          ? { role: "tool", tool_call_id: m.callId, name: m.name, content: m.output }
          : {
              role: "assistant",
              content: m.content || null,
              ...(m.toolCalls?.length
                ? {
                    tool_calls: m.toolCalls.map((tc) => ({
                      id: tc.id,
                      type: "function",
                      function: { name: tc.name, arguments: tc.argumentsJson },
                    })),
                  }
                : {}),
            },
    ),
  ];
  return {
    url: `${config.baseUrl}/chat/completions`,
    body: {
      model: config.model,
      messages: chatMessages,
      stream: true,
      ...(tools.length ? { tools: tools.map((t) => ({ type: "function", function: t })) } : {}),
    },
  };
}

function mapHttpFailure(status: number) {
  if (status === 401 || status === 403)
    return new AiProviderError("provider_auth", "The AI planner credentials were rejected by the provider.", status);
  if (status === 429)
    return new AiProviderError("provider_rate_limit", "The AI provider is busy right now. Try again in a moment.", 429);
  return status >= 500
    ? new AiProviderError("provider_unavailable", "The AI provider is temporarily unavailable. Try again.", status)
    : new AiProviderError("provider_error", "The AI provider rejected this request. Try again.", status);
}

function mapTurnError(
  err: unknown,
  signal: AbortSignal | undefined,
  timeoutSignal: AbortSignal,
  code: string,
  msg: string,
) {
  if (err instanceof AiProviderError) return err;
  if (signal?.aborted) return new AiProviderError("aborted", "Generation stopped.");
  if (timeoutSignal.aborted || (err instanceof Error && err.name === "TimeoutError"))
    return new AiProviderError("provider_timeout", "The AI planner timed out. Try again.");
  return new AiProviderError(code, msg);
}

/** Streams a single model turn (text deltas + tool calls) from the configured provider. */
export async function* streamProviderTurn(options: ProviderStreamOptions): AsyncGenerator<ProviderStreamChunk> {
  const timeoutSignal = AbortSignal.timeout(options.timeoutMs ?? PROVIDER_TIMEOUT_MS);
  const combinedSignal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
  const { url, body } = buildProviderRequest(options);
  const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "text/event-stream" };
  if (options.config.apiKey) headers.Authorization = `Bearer ${options.config.apiKey}`;

  let res: Response;
  try {
    res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: combinedSignal });
  } catch (err) {
    throw mapTurnError(
      err,
      options.signal,
      timeoutSignal,
      "provider_unreachable",
      "Couldn't reach the AI provider. Try again.",
    );
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw mapHttpFailure(res.status);
  }
  if (!res.body) throw new AiProviderError("provider_error", "The AI provider returned an empty response.");
  try {
    yield* options.config.mode === "responses" ? readResponsesStream(res.body) : readChatCompletionsStream(res.body);
  } catch (err) {
    throw mapTurnError(
      err,
      options.signal,
      timeoutSignal,
      "provider_stream_error",
      "The AI stream ended unexpectedly. Try again.",
    );
  }
}

async function* iterateJsonSse(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<{ done: true } | { done: false; event: string | null; payload: Record<string, unknown> }> {
  for await (const frame of parseSseStream(body)) {
    const trimmed = frame.data.trim();
    if (!trimmed) continue;
    if (trimmed === "[DONE]") return void (yield { done: true });
    try {
      yield { done: false, event: frame.event, payload: JSON.parse(trimmed) as Record<string, unknown> };
    } catch {
      continue;
    }
  }
}

type PendingCall = {
  itemId: string | null;
  index: number | null;
  callId: string;
  name: string;
  argumentsJson: string;
  started: boolean;
  done: boolean;
  emitted: boolean;
};
const newCall = (
  itemId: string | null,
  index: number | null,
  callId: string,
  name: string,
  argumentsJson = "",
  done = false,
): PendingCall => ({ itemId, index, callId, name, argumentsJson, started: false, done, emitted: false });
const emitStart = (e: PendingCall): ProviderStreamChunk | null =>
  !e.started && e.name ? ((e.started = true), { type: "tool_call_start", callId: e.callId, name: e.name }) : null;
const emitDone = (e: PendingCall): ProviderStreamChunk | null =>
  !e.emitted && e.name
    ? ((e.emitted = true),
      { type: "tool_call", call: { id: e.callId, name: e.name, argumentsJson: e.argumentsJson || "{}" } })
    : null;
const truncatedErr = () =>
  new AiProviderError("upstream_truncated", "The AI provider disconnected before finishing its reply. Try again.");
const strOr = (v: unknown, fallback = "") => (typeof v === "string" ? v : fallback);

async function* readResponsesStream(body: ReadableStream<Uint8Array>): AsyncGenerator<ProviderStreamChunk> {
  const pending: PendingCall[] = [];
  const findCall = (itemId?: unknown, index?: unknown, callId?: unknown) =>
    (typeof callId === "string" && callId ? pending.find((p) => p.callId === callId) : undefined) ??
    (typeof itemId === "string" && itemId ? pending.find((p) => p.itemId === itemId) : undefined) ??
    (typeof index === "number" ? pending.find((p) => p.index === index) : undefined);

  const upsertCall = (itemId: string | null, index: number | null, callId: string, name: string, args = "") => {
    let entry = findCall(itemId, index, callId);
    if (!entry) pending.push((entry = newCall(itemId, index, callId, name, args)));
    else {
      if (name) entry.name = name;
      if (callId) entry.callId = callId;
      if (args && !entry.argumentsJson) entry.argumentsJson = args;
    }
    return entry;
  };

  let completed = false;
  for await (const msg of iterateJsonSse(body)) {
    if (msg.done) {
      completed = true;
      break;
    }
    const { payload } = msg;
    const ev = strOr(payload.type, msg.event ?? "");
    if (ev === "error" || ev === "response.failed")
      throw new AiProviderError("provider_error", "The AI provider reported an error. Try again.");
    if (ev === "response.output_text.delta") {
      if (typeof payload.delta === "string" && payload.delta) yield { type: "text_delta", text: payload.delta };
    } else if (ev === "response.output_item.added" || ev === "response.output_item.done") {
      const item = payload.item as Record<string, unknown> | undefined;
      if (!item || item.type !== "function_call") continue;
      const itemId = typeof item.id === "string" ? item.id : null;
      const callId = (typeof item.call_id === "string" && item.call_id) || itemId || `call_${pending.length}`;
      const entry = upsertCall(
        itemId,
        typeof payload.output_index === "number" ? payload.output_index : null,
        callId,
        strOr(item.name),
        strOr(item.arguments),
      );
      const s = emitStart(entry);
      if (s) yield s;
      if (ev === "response.output_item.done") {
        if (typeof item.arguments === "string") entry.argumentsJson = item.arguments;
        entry.done = true;
        const d = emitDone(entry);
        if (d) yield d;
      }
    } else if (ev === "response.function_call_arguments.delta") {
      const entry = findCall(payload.item_id, payload.output_index, payload.call_id);
      if (entry && typeof payload.delta === "string") entry.argumentsJson += payload.delta;
    } else if (ev === "response.function_call_arguments.done") {
      const itemId = typeof payload.item_id === "string" ? payload.item_id : null;
      const callId = (typeof payload.call_id === "string" && payload.call_id) || itemId || `call_${pending.length}`;
      const entry = upsertCall(
        itemId,
        typeof payload.output_index === "number" ? payload.output_index : null,
        callId,
        strOr(payload.name),
      );
      if (typeof payload.arguments === "string") entry.argumentsJson = payload.arguments;
      const s = emitStart(entry);
      if (s) yield s;
      entry.done = true;
    } else if (ev === "response.completed") {
      const output = (payload.response as { output?: Array<Record<string, unknown>> } | undefined)?.output;
      if (Array.isArray(output)) {
        output.forEach((item, i) => {
          if (!item || item.type !== "function_call") return;
          const itemId = typeof item.id === "string" ? item.id : null;
          const entry = upsertCall(
            itemId,
            i,
            strOr(item.call_id) || itemId || `call_${i}`,
            strOr(item.name),
            strOr(item.arguments, "{}"),
          );
          [entry.started, entry.done] = [true, true];
        });
      }
      for (const e of pending) {
        const d = emitDone(e);
        if (d) yield d;
      }
      return void (yield { type: "completed" });
    }
  }

  let emitted = false;
  for (const e of pending) {
    if (e.emitted) emitted = true;
    else if (e.done) {
      const d = emitDone(e);
      if (d) {
        emitted = true;
        yield d;
      }
    }
  }
  if (!completed && !emitted) throw truncatedErr();
  yield { type: "completed" };
}

async function* readChatCompletionsStream(body: ReadableStream<Uint8Array>): AsyncGenerator<ProviderStreamChunk> {
  const byIndex = new Map<number, PendingCall>();
  const flushCalls = function* (): Generator<ProviderStreamChunk> {
    for (const e of [...byIndex.values()].sort((a, b) => (a.index ?? 0) - (b.index ?? 0))) {
      const d = emitDone(e);
      if (d) yield d;
    }
  };
  let sawFinish = false;
  for await (const msg of iterateJsonSse(body)) {
    if (msg.done) {
      yield* flushCalls();
      return void (yield { type: "completed" });
    }
    if (msg.payload.error) throw new AiProviderError("provider_error", "The AI provider reported an error. Try again.");
    const choice = (msg.payload.choices as Array<Record<string, unknown>> | undefined)?.[0];
    if (!choice) continue;
    const delta = choice.delta as Record<string, unknown> | undefined;
    if (typeof delta?.content === "string" && delta.content) yield { type: "text_delta", text: delta.content };
    if (Array.isArray(delta?.tool_calls)) {
      for (const tc of delta.tool_calls as Array<Record<string, unknown>>) {
        const idx = typeof tc.index === "number" ? tc.index : 0;
        let entry = byIndex.get(idx);
        if (!entry) byIndex.set(idx, (entry = newCall(null, idx, `call_${idx}`, "", "", true)));
        if (typeof tc.id === "string" && tc.id) entry.callId = tc.id;
        const fn = tc.function as Record<string, unknown> | undefined;
        if (typeof fn?.name === "string" && fn.name) entry.name += fn.name;
        if (typeof fn?.arguments === "string" && fn.arguments) entry.argumentsJson += fn.arguments;
        const s = emitStart(entry);
        if (s) yield s;
      }
    }
    if (typeof choice.finish_reason === "string" && choice.finish_reason) {
      sawFinish = true;
      yield* flushCalls();
    }
  }
  if (!sawFinish) throw truncatedErr();
  yield* flushCalls();
  yield { type: "completed" };
}
