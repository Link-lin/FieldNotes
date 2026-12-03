import "server-only";
import { errorTag } from "@/server/core/http/respond";
import type { AiStreamEvent } from "@/shared/ai-chat";

const encoder = new TextEncoder();

export function encodeSseEvent(event: AiStreamEvent): Uint8Array {
  return encoder.encode(`data: ${JSON.stringify(event)}\n\n`);
}

/**
 * Wraps an async stream of `AiStreamEvent`s into a same-origin, non-cached Server-Sent Events
 * Response (`Cache-Control: private, no-store`, `X-Accel-Buffering: no`).
 */
export function sseResponse(
  stream: AsyncIterable<AiStreamEvent> | ((streamSignal: AbortSignal) => AsyncIterable<AiStreamEvent>),
  signal?: AbortSignal,
): Response {
  const cancelController = new AbortController();
  const forwardAbort = () => cancelController.abort();
  if (signal) {
    if (signal.aborted) {
      cancelController.abort();
    } else {
      signal.addEventListener("abort", forwardAbort, { once: true });
    }
  }
  const iterable = typeof stream === "function" ? stream(cancelController.signal) : stream;
  const iterator = iterable[Symbol.asyncIterator]();

  const readable = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (cancelController.signal.aborted) {
        signal?.removeEventListener("abort", forwardAbort);
        controller.close();
        await iterator.return?.();
        return;
      }
      try {
        const next = await iterator.next();
        if (next.done) {
          signal?.removeEventListener("abort", forwardAbort);
          controller.close();
          return;
        }
        controller.enqueue(encodeSseEvent(next.value));
      } catch (err) {
        signal?.removeEventListener("abort", forwardAbort);
        if (!cancelController.signal.aborted) {
          console.error(`[ai-sse] ${errorTag(err)}`);
          controller.enqueue(
            encodeSseEvent({
              type: "error",
              code: "stream_error",
              message: "The AI stream ended unexpectedly. Try again.",
            }),
          );
        }
        controller.close();
      }
    },
    async cancel() {
      cancelController.abort();
      signal?.removeEventListener("abort", forwardAbort);
      await iterator.return?.();
    },
  });

  return new Response(readable, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "private, no-store",
      "X-Accel-Buffering": "no",
    },
  });
}
