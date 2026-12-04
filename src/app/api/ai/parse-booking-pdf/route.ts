import { requireOwnerAccount, requireTripEditor } from "@/server/auth/access";
import { invalid } from "@/server/core/http/errors";
import { readForm } from "@/server/core/http/request";
import { route } from "@/server/core/http/route";
import { rateLimit } from "@/server/core/rate-limit";
import { extractPdfText, MAX_PDF_EXTRACT_BYTES, MAX_PDF_TEXT_CHARS } from "@/server/modules/gmail/pdf-text";
import { scrubPdfFilename, scrubSensitiveText } from "@/server/modules/gmail/scrub";

const PARSE_PDF_RATE_LIMIT = 15;
const PARSE_PDF_RATE_WINDOW_MS = 60_000;
const MAX_MULTIPART_BODY_BYTES = 5 * 1024 * 1024;

/**
 * BOOK-7, CHAT-12: strictly in-memory booking PDF text extractor for the AI Planner composer.
 * Enforces signed-in Origin-checked access, rate limiting, <= 2 MB PDF magic-header validation,
 * Luhn/SSN/passport scrubbing, and returns `{ filename, text }` without writing anything to disk or DB.
 */
export const POST = route({}, async ({ db, actor, req }) => {
  const rl = rateLimit(`ai-parse-pdf:${actor.userId}`, PARSE_PDF_RATE_LIMIT, PARSE_PDF_RATE_WINDOW_MS);
  if (!rl.ok) {
    return new Response(
      JSON.stringify({
        error: {
          code: "rate_limited",
          message: `Too many PDF uploads. Try again in ${rl.retryAfterSeconds} seconds.`,
        },
      }),
      {
        status: 429,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "private, no-store",
          "Retry-After": String(rl.retryAfterSeconds),
        },
      },
    );
  }

  const form = await readForm(req, { maxBytes: MAX_MULTIPART_BODY_BYTES });
  const rawTripId = form.get("tripId");
  const tripId = typeof rawTripId === "string" ? rawTripId.trim() : "";
  if (tripId) {
    await requireTripEditor(db, actor, tripId);
  } else {
    requireOwnerAccount(actor);
  }

  const file = form.get("file");
  if (!file || typeof file === "string" || typeof file.arrayBuffer !== "function") {
    throw invalid([{ path: "file", code: "invalid", message: "Choose a PDF file to attach." }]);
  }

  if (file.size <= 0) {
    throw invalid([{ path: "file", code: "invalid", message: "That PDF file is empty." }]);
  }
  if (file.size > MAX_PDF_EXTRACT_BYTES) {
    throw invalid([{ path: "file", code: "too_large", message: "PDF files must be 2 MB or smaller." }]);
  }

  const buf = Buffer.from(await file.arrayBuffer());
  if (buf.byteLength === 0) {
    throw invalid([{ path: "file", code: "invalid", message: "That PDF file is empty." }]);
  }
  if (buf.byteLength > MAX_PDF_EXTRACT_BYTES) {
    throw invalid([{ path: "file", code: "too_large", message: "PDF files must be 2 MB or smaller." }]);
  }
  if (buf.subarray(0, 1024).indexOf("%PDF-") === -1) {
    throw invalid([{ path: "file", code: "invalid_pdf", message: "Only PDF files are supported." }]);
  }

  const extracted = extractPdfText(buf, { maxChars: 4_500, deadlineMs: 500 });
  const scrubbed = scrubSensitiveText(extracted).slice(0, MAX_PDF_TEXT_CHARS).trim();
  if (!scrubbed) {
    throw invalid([
      {
        path: "file",
        code: "unreadable_pdf",
        message:
          "Couldn’t read text from this PDF (it may be scanned or password-protected). Paste the confirmation text instead.",
      },
    ]);
  }

  const filename = scrubPdfFilename(file.name || "booking.pdf") || "booking.pdf";
  return { filename, text: scrubbed };
});
