import { markOwnWrite } from "@/lib/api";
import { aiStreamEventSchema, type AiStreamEvent } from "@/shared/ai-chat";
import type { ApiError } from "@/shared/dto";

export type StreamAiChatOptions = {
  signal?: AbortSignal;
  onEvent: (event: AiStreamEvent) => void;
};

export type AiStreamResult =
  | { ok: true; ended?: boolean }
  | { ok: false; aborted: true }
  | { ok: false; aborted: false; status: number; code: string; message: string };

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return err instanceof Error && err.name === "AbortError";
}

function dispatchFrame(rawFrame: string, onEvent: (event: AiStreamEvent) => void): void {
  const dataLines: string[] = [];
  for (const line of rawFrame.split("\n")) {
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("data:")) {
      const rest = line.slice(5);
      dataLines.push(rest.startsWith(" ") ? rest.slice(1) : rest);
    }
  }
  if (dataLines.length === 0) return;
  const data = dataLines.join("\n").trim();
  if (!data || data === "[DONE]") return;

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(data);
  } catch {
    return;
  }

  const validated = aiStreamEventSchema.safeParse(parsedJson, { jitless: true });
  if (!validated.success) return;
  onEvent(validated.data);
}

async function executeSseRequest(
  url: string,
  init: RequestInit,
  { signal, onEvent }: StreamAiChatOptions,
): Promise<AiStreamResult> {
  if (signal?.aborted) return { ok: false, aborted: true };

  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      credentials: "same-origin",
      headers: {
        ...init.headers,
        Accept: "text/event-stream",
      },
      signal,
    });
  } catch (err) {
    if (isAbortError(err, signal)) return { ok: false, aborted: true };
    return {
      ok: false,
      aborted: false,
      status: 0,
      code: "network",
      message: "Couldn't reach the server. Check your connection and try again.",
    };
  }

  if (res.status === 204) {
    return { ok: true, ended: true };
  }

  if (!res.ok) {
    let payload: unknown = null;
    try {
      payload = await res.json();
    } catch {
      payload = null;
    }
    const err = (payload as ApiError | null)?.error;
    return {
      ok: false,
      aborted: false,
      status: res.status,
      code: err?.code ?? "error",
      message: err?.message ?? "Something went wrong. Try again.",
    };
  }

  if (!res.body) {
    return {
      ok: false,
      aborted: false,
      status: res.status,
      code: "empty_stream",
      message: "The AI planner returned an empty response.",
    };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const drain = (flush: boolean) => {
    buffer = buffer.replace(/\r\n/g, "\n");
    if (flush) buffer = buffer.replace(/\r/g, "\n");
    let sep = buffer.indexOf("\n\n");
    while (sep !== -1) {
      const frame = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);
      dispatchFrame(frame, onEvent);
      sep = buffer.indexOf("\n\n");
    }
    if (flush && buffer.trim()) {
      dispatchFrame(buffer, onEvent);
      buffer = "";
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        buffer += decoder.decode(value, { stream: true });
        drain(false);
      }
    }
    if (signal?.aborted) return { ok: false, aborted: true };
    buffer += decoder.decode();
    drain(true);
    return { ok: true };
  } catch (err) {
    if (isAbortError(err, signal)) return { ok: false, aborted: true };
    return {
      ok: false,
      aborted: false,
      status: 0,
      code: "stream_error",
      message: "The connection to the AI planner was interrupted. Try again.",
    };
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore already-released lock.
    }
  }
}

/**
 * Same-origin POST client for AI Planner SSE streams (`/api/trips/[tripId]/chat` and `/api/ai/chat/draft`).
 * Parses SSE `data:` frames across arbitrary chunk boundaries, validates each frame against `aiStreamEventSchema`,
 * and returns a structured result without throwing on HTTP, network, or abort failures.
 */
export async function streamAiChat(url: string, body: unknown, options: StreamAiChatOptions): Promise<AiStreamResult> {
  markOwnWrite();
  return executeSseRequest(
    url,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    {
      ...options,
      onEvent: (event) => {
        if (event.type === "run_started") {
          markOwnWrite();
        }
        options.onEvent(event);
      },
    },
  );
}

/**
 * Same-origin GET client for reconnecting to an active background AI run (`/api/trips/[tripId]/chat/stream`).
 * Returns `{ ok: true, ended: true }` cleanly on `204 No Content`.
 */
export async function streamAiRun(url: string, options: StreamAiChatOptions): Promise<AiStreamResult> {
  return executeSseRequest(url, { method: "GET" }, options);
}
