import "server-only";
import type { AiConfig } from "@/server/core/env";

/*
 * In-app AI provider adapter (CHAT-7). Speaks directly to a server-configured OpenAI-compatible
 * endpoint via native Node fetch + typed SSE streaming with zero third-party AI SDK dependencies:
 * - mode === "responses" (default): POST ${baseUrl}/responses (CLIProxyAPI + ChatGPT)
 * - mode === "chat": POST ${baseUrl}/chat/completions
 *
 * Never logs prompts, tool arguments, API keys, or upstream response payloads.
 */

export const PROVIDER_TIMEOUT_MS = 60_000;

export type ProviderToolDefinition = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
};

export type ProviderToolCall = {
  id: string;
  name: string;
  argumentsJson: string;
};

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

export type SseFrame = {
  event: string | null;
  data: string;
};

/** Parses an SSE byte stream into framed `{ event, data }` records across arbitrary chunk boundaries. */
export async function* parseSseStream(stream: ReadableStream<Uint8Array>): AsyncGenerator<SseFrame> {
  const reader = stream.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let eventName: string | null = null;
  let dataLines: string[] = [];

  const flushFrame = (): SseFrame | null => {
    if (dataLines.length === 0) {
      eventName = null;
      return null;
    }
    const frame: SseFrame = { event: eventName, data: dataLines.join("\n") };
    eventName = null;
    dataLines = [];
    return frame;
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newlineIdx: number;
      while ((newlineIdx = buffer.indexOf("\n")) !== -1) {
        let line = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        if (line === "") {
          const frame = flushFrame();
          if (frame) yield frame;
          continue;
        }
        if (line.startsWith(":")) continue;
        const colon = line.indexOf(":");
        const field = colon === -1 ? line : line.slice(0, colon);
        let fieldValue = colon === -1 ? "" : line.slice(colon + 1);
        if (fieldValue.startsWith(" ")) fieldValue = fieldValue.slice(1);
        if (field === "event") eventName = fieldValue;
        else if (field === "data") dataLines.push(fieldValue);
      }
    }
    buffer += decoder.decode();
    if (buffer.length > 0) {
      const line = buffer.endsWith("\r") ? buffer.slice(0, -1) : buffer;
      if (line.startsWith("data:")) {
        const val = line.slice(5);
        dataLines.push(val.startsWith(" ") ? val.slice(1) : val);
      }
    }
    const finalFrame = flushFrame();
    if (finalFrame) yield finalFrame;
  } finally {
    reader.releaseLock();
  }
}

/** Builds the request URL and JSON body for the configured provider mode (exported for unit tests). */
export function buildProviderRequest(options: ProviderStreamOptions): { url: string; body: Record<string, unknown> } {
  const { config, instructions, messages, tools } = options;
  if (config.mode === "responses") {
    const input: Array<Record<string, unknown>> = [];
    for (const msg of messages) {
      if (msg.role === "user") {
        input.push({ type: "message", role: "user", content: msg.content });
      } else if (msg.role === "assistant") {
        if (msg.content) {
          input.push({ type: "message", role: "assistant", content: msg.content });
        }
        for (const tc of msg.toolCalls ?? []) {
          input.push({
            type: "function_call",
            call_id: tc.id,
            name: tc.name,
            arguments: tc.argumentsJson,
          });
        }
      } else {
        input.push({
          type: "function_call_output",
          call_id: msg.callId,
          output: msg.output,
        });
      }
    }
    const body: Record<string, unknown> = {
      model: config.model,
      instructions,
      input,
      stream: true,
      store: false,
    };
    if (tools.length > 0) {
      body.tools = tools.map((t) => ({
        type: "function",
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      }));
    }
    return { url: `${config.baseUrl}/responses`, body };
  }

  // mode === "chat"
  const chatMessages: Array<Record<string, unknown>> = [{ role: "system", content: instructions }];
  for (const msg of messages) {
    if (msg.role === "user") {
      chatMessages.push({ role: "user", content: msg.content });
    } else if (msg.role === "assistant") {
      const entry: Record<string, unknown> = {
        role: "assistant",
        content: msg.content || null,
      };
      if (msg.toolCalls?.length) {
        entry.tool_calls = msg.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: { name: tc.name, arguments: tc.argumentsJson },
        }));
      }
      chatMessages.push(entry);
    } else {
      chatMessages.push({
        role: "tool",
        tool_call_id: msg.callId,
        name: msg.name,
        content: msg.output,
      });
    }
  }
  const body: Record<string, unknown> = {
    model: config.model,
    messages: chatMessages,
    stream: true,
  };
  if (tools.length > 0) {
    body.tools = tools.map((t) => ({
      type: "function",
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));
  }
  return { url: `${config.baseUrl}/chat/completions`, body };
}

function mapHttpFailure(status: number): AiProviderError {
  if (status === 401 || status === 403) {
    return new AiProviderError("provider_auth", "The AI planner credentials were rejected by the provider.", status);
  }
  if (status === 429) {
    return new AiProviderError("provider_rate_limit", "The AI provider is busy right now. Try again in a moment.", 429);
  }
  if (status >= 500) {
    return new AiProviderError(
      "provider_unavailable",
      "The AI provider is temporarily unavailable. Try again.",
      status,
    );
  }
  return new AiProviderError("provider_error", "The AI provider rejected this request. Try again.", status);
}

/** Streams a single model turn (text deltas + tool calls) from the configured provider. */
export async function* streamProviderTurn(options: ProviderStreamOptions): AsyncGenerator<ProviderStreamChunk> {
  const timeoutMs = options.timeoutMs ?? PROVIDER_TIMEOUT_MS;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combinedSignal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
  const { url, body } = buildProviderRequest(options);

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
  };
  if (options.config.apiKey) {
    headers.Authorization = `Bearer ${options.config.apiKey}`;
  }

  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: combinedSignal,
    });
  } catch (err) {
    if (options.signal?.aborted) {
      throw new AiProviderError("aborted", "Generation stopped.");
    }
    if (timeoutSignal.aborted || (err instanceof Error && err.name === "TimeoutError")) {
      throw new AiProviderError("provider_timeout", "The AI planner timed out. Try again.");
    }
    throw new AiProviderError("provider_unreachable", "Couldn't reach the AI provider. Try again.");
  }

  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw mapHttpFailure(res.status);
  }
  if (!res.body) {
    throw new AiProviderError("provider_error", "The AI provider returned an empty response.");
  }

  try {
    if (options.config.mode === "responses") {
      yield* readResponsesStream(res.body);
    } else {
      yield* readChatCompletionsStream(res.body);
    }
  } catch (err) {
    if (err instanceof AiProviderError) throw err;
    if (options.signal?.aborted) {
      throw new AiProviderError("aborted", "Generation stopped.");
    }
    if (timeoutSignal.aborted || (err instanceof Error && err.name === "TimeoutError")) {
      throw new AiProviderError("provider_timeout", "The AI planner timed out. Try again.");
    }
    throw new AiProviderError("provider_stream_error", "The AI stream ended unexpectedly. Try again.");
  }
}

type PendingResponseCall = {
  key: string;
  itemId: string | null;
  outputIndex: number | null;
  callId: string;
  name: string;
  argumentsJson: string;
  started: boolean;
  done: boolean;
  emitted: boolean;
};

async function* readResponsesStream(body: ReadableStream<Uint8Array>): AsyncGenerator<ProviderStreamChunk> {
  const pending: PendingResponseCall[] = [];
  const findCall = (itemId?: unknown, outputIndex?: unknown, callId?: unknown): PendingResponseCall | undefined => {
    if (typeof callId === "string" && callId) {
      const byCallId = pending.find((p) => p.callId === callId);
      if (byCallId) return byCallId;
    }
    if (typeof itemId === "string" && itemId) {
      const byItem = pending.find((p) => p.itemId === itemId);
      if (byItem) return byItem;
    }
    if (typeof outputIndex === "number") {
      const byIndex = pending.find((p) => p.outputIndex === outputIndex);
      if (byIndex) return byIndex;
    }
    return undefined;
  };

  let completed = false;

  for await (const frame of parseSseStream(body)) {
    const trimmed = frame.data.trim();
    if (!trimmed) continue;
    if (trimmed === "[DONE]") {
      completed = true;
      break;
    }
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }
    const eventType = typeof payload.type === "string" ? payload.type : (frame.event ?? "");

    if (eventType === "error" || eventType === "response.failed") {
      throw new AiProviderError("provider_error", "The AI provider reported an error. Try again.");
    }

    if (eventType === "response.output_text.delta") {
      const delta = payload.delta;
      if (typeof delta === "string" && delta.length > 0) {
        yield { type: "text_delta", text: delta };
      }
      continue;
    }

    if (eventType === "response.output_item.added") {
      const item = payload.item as Record<string, unknown> | undefined;
      if (item && item.type === "function_call") {
        const outputIndex = typeof payload.output_index === "number" ? payload.output_index : null;
        const itemId = typeof item.id === "string" ? item.id : null;
        const callId =
          typeof item.call_id === "string" && item.call_id ? item.call_id : (itemId ?? `call_${pending.length}`);
        const name = typeof item.name === "string" ? item.name : "";
        const initialArgs = typeof item.arguments === "string" ? item.arguments : "";
        let entry = findCall(itemId, outputIndex, callId);
        if (!entry) {
          entry = {
            key: `${outputIndex ?? pending.length}`,
            itemId,
            outputIndex,
            callId,
            name,
            argumentsJson: initialArgs,
            started: false,
            done: false,
            emitted: false,
          };
          pending.push(entry);
        } else {
          if (name) entry.name = name;
          if (callId) entry.callId = callId;
          if (initialArgs && !entry.argumentsJson) entry.argumentsJson = initialArgs;
        }
        if (!entry.started && entry.name) {
          entry.started = true;
          yield { type: "tool_call_start", callId: entry.callId, name: entry.name };
        }
      }
      continue;
    }

    if (eventType === "response.function_call_arguments.delta") {
      const entry = findCall(payload.item_id, payload.output_index, payload.call_id);
      if (entry && typeof payload.delta === "string") {
        entry.argumentsJson += payload.delta;
      }
      continue;
    }

    if (eventType === "response.function_call_arguments.done") {
      let entry = findCall(payload.item_id, payload.output_index, payload.call_id);
      const outputIndex = typeof payload.output_index === "number" ? payload.output_index : null;
      const itemId = typeof payload.item_id === "string" ? payload.item_id : null;
      const callId =
        typeof payload.call_id === "string" && payload.call_id ? payload.call_id : (itemId ?? `call_${pending.length}`);
      const name = typeof payload.name === "string" ? payload.name : "";
      if (!entry) {
        entry = {
          key: `${outputIndex ?? pending.length}`,
          itemId,
          outputIndex,
          callId,
          name,
          argumentsJson: "",
          started: false,
          done: false,
          emitted: false,
        };
        pending.push(entry);
      }
      if (name && !entry.name) entry.name = name;
      if (typeof payload.arguments === "string") entry.argumentsJson = payload.arguments;
      if (!entry.started && entry.name) {
        entry.started = true;
        yield { type: "tool_call_start", callId: entry.callId, name: entry.name };
      }
      entry.done = true;
      continue;
    }

    if (eventType === "response.output_item.done") {
      const item = payload.item as Record<string, unknown> | undefined;
      if (item && item.type === "function_call") {
        const outputIndex = typeof payload.output_index === "number" ? payload.output_index : null;
        const itemId = typeof item.id === "string" ? item.id : null;
        const callId =
          typeof item.call_id === "string" && item.call_id ? item.call_id : (itemId ?? `call_${pending.length}`);
        const name = typeof item.name === "string" ? item.name : "";
        let entry = findCall(itemId, outputIndex, callId);
        if (!entry) {
          entry = {
            key: `${outputIndex ?? pending.length}`,
            itemId,
            outputIndex,
            callId,
            name,
            argumentsJson: typeof item.arguments === "string" ? item.arguments : "",
            started: false,
            done: true,
            emitted: false,
          };
          pending.push(entry);
        } else {
          if (name) entry.name = name;
          if (callId) entry.callId = callId;
          if (typeof item.arguments === "string") entry.argumentsJson = item.arguments;
          entry.done = true;
        }
        if (!entry.started && entry.name) {
          entry.started = true;
          yield { type: "tool_call_start", callId: entry.callId, name: entry.name };
        }
        if (!entry.emitted && entry.name) {
          entry.emitted = true;
          yield {
            type: "tool_call",
            call: { id: entry.callId, name: entry.name, argumentsJson: entry.argumentsJson || "{}" },
          };
        }
      }
      continue;
    }

    if (eventType === "response.completed") {
      // Handle providers that include function_call items only in response.completed.response.output
      const responseObj = payload.response as { output?: Array<Record<string, unknown>> } | undefined;
      if (Array.isArray(responseObj?.output)) {
        for (let i = 0; i < responseObj.output.length; i++) {
          const item = responseObj.output[i];
          if (!item || item.type !== "function_call") continue;
          const itemId = typeof item.id === "string" ? item.id : null;
          const callId = typeof item.call_id === "string" && item.call_id ? item.call_id : (itemId ?? `call_${i}`);
          const name = typeof item.name === "string" ? item.name : "";
          const args = typeof item.arguments === "string" ? item.arguments : "{}";
          const existing = findCall(itemId, i, callId);
          if (existing) {
            if (name && !existing.name) existing.name = name;
            if (!existing.argumentsJson && args) existing.argumentsJson = args;
            existing.done = true;
          } else if (name) {
            pending.push({
              key: `completed_${i}`,
              itemId,
              outputIndex: i,
              callId,
              name,
              argumentsJson: args,
              started: true,
              done: true,
              emitted: false,
            });
          }
        }
      }
      for (const entry of pending) {
        if (!entry.emitted && entry.name) {
          entry.emitted = true;
          yield {
            type: "tool_call",
            call: { id: entry.callId, name: entry.name, argumentsJson: entry.argumentsJson || "{}" },
          };
        }
      }
      completed = true;
      yield { type: "completed" };
      return;
    }
  }

  let emittedToolCall = false;
  for (const entry of pending) {
    if (entry.emitted) emittedToolCall = true;
    if (!entry.emitted && entry.done && entry.name) {
      entry.emitted = true;
      emittedToolCall = true;
      yield {
        type: "tool_call",
        call: { id: entry.callId, name: entry.name, argumentsJson: entry.argumentsJson || "{}" },
      };
    }
  }
  if (!completed) {
    if (!emittedToolCall) {
      throw new AiProviderError(
        "upstream_truncated",
        "The AI provider disconnected before finishing its reply. Try again.",
      );
    }
    yield { type: "completed" };
  }
}

type PendingChatCall = {
  index: number;
  id: string;
  name: string;
  argumentsJson: string;
  started: boolean;
  emitted: boolean;
};

async function* readChatCompletionsStream(body: ReadableStream<Uint8Array>): AsyncGenerator<ProviderStreamChunk> {
  const byIndex = new Map<number, PendingChatCall>();

  const flushCalls = function* (): Generator<ProviderStreamChunk> {
    const ordered = [...byIndex.values()].sort((a, b) => a.index - b.index);
    for (const entry of ordered) {
      if (!entry.emitted && entry.name) {
        entry.emitted = true;
        yield {
          type: "tool_call",
          call: {
            id: entry.id || `call_${entry.index}`,
            name: entry.name,
            argumentsJson: entry.argumentsJson || "{}",
          },
        };
      }
    }
  };

  let sawFinish = false;

  for await (const frame of parseSseStream(body)) {
    const trimmed = frame.data.trim();
    if (!trimmed) continue;
    if (trimmed === "[DONE]") {
      yield* flushCalls();
      yield { type: "completed" };
      return;
    }
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (payload.error) {
      throw new AiProviderError("provider_error", "The AI provider reported an error. Try again.");
    }
    const choices = payload.choices as Array<Record<string, unknown>> | undefined;
    const choice = choices?.[0];
    if (!choice) continue;
    const delta = choice.delta as Record<string, unknown> | undefined;
    if (delta) {
      if (typeof delta.content === "string" && delta.content.length > 0) {
        yield { type: "text_delta", text: delta.content };
      }
      const toolCalls = delta.tool_calls as Array<Record<string, unknown>> | undefined;
      if (Array.isArray(toolCalls)) {
        for (const tc of toolCalls) {
          const idx = typeof tc.index === "number" ? tc.index : 0;
          let entry = byIndex.get(idx);
          if (!entry) {
            entry = { index: idx, id: "", name: "", argumentsJson: "", started: false, emitted: false };
            byIndex.set(idx, entry);
          }
          if (typeof tc.id === "string" && tc.id) entry.id = tc.id;
          const fn = tc.function as Record<string, unknown> | undefined;
          if (fn) {
            if (typeof fn.name === "string" && fn.name) entry.name += fn.name;
            if (typeof fn.arguments === "string" && fn.arguments) entry.argumentsJson += fn.arguments;
          }
          if (!entry.started && entry.name) {
            entry.started = true;
            yield { type: "tool_call_start", callId: entry.id || `call_${idx}`, name: entry.name };
          }
        }
      }
    }
    const finishReason = choice.finish_reason;
    if (typeof finishReason === "string" && finishReason.length > 0) {
      sawFinish = true;
      yield* flushCalls();
    }
  }

  if (!sawFinish) {
    throw new AiProviderError(
      "upstream_truncated",
      "The AI provider disconnected before finishing its reply. Try again.",
    );
  }
  yield* flushCalls();
  yield { type: "completed" };
}
