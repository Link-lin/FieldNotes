export const MAX_EMAIL_BODY_CHARS = 8_000;
export const MAX_PDF_ATTACHMENTS = 10;
export const MAX_PDF_FILENAME_CHARS = 120;
export const MAX_EXTRACTED_PDFS_PER_MESSAGE = 3;
export const ATTACHMENT_ID_RE = /^[A-Za-z0-9_-]{1,512}$/;

export type GmailHeader = { name?: string; value?: string };

export type GmailPdfAttachment = {
  filename: string;
  size?: number;
  extractedText?: string;
};

export type GmailPdfAttachmentTarget = {
  index: number;
  filename: string;
  size?: number;
  inlineData?: string;
  attachmentId?: string;
};

export type GmailMessagePart = {
  mimeType?: string;
  filename?: string;
  headers?: GmailHeader[];
  body?: { data?: string; size?: number; attachmentId?: string };
  parts?: GmailMessagePart[];
};

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: " ",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  bull: "•",
  copy: "©",
  reg: "®",
  trade: "™",
  euro: "€",
  pound: "£",
  yen: "¥",
  cent: "¢",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
};

/** Decodes common HTML entities (including decimal and hex character references). */
export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#(\d+);/g, (raw, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return raw;
      return String.fromCodePoint(cp);
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (raw, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return raw;
      return String.fromCodePoint(cp);
    })
    .replace(/&([a-zA-Z]+);/g, (raw, name: string) => {
      const lower = name.toLowerCase();
      if (lower === "amp") return "&";
      return NAMED_ENTITIES[lower] ?? raw;
    });
}

function headerValue(headers: GmailHeader[] | undefined, name: string): string {
  if (!headers) return "";
  const target = name.toLowerCase();
  for (const h of headers) {
    if (h.name?.toLowerCase() === target && typeof h.value === "string") return h.value;
  }
  return "";
}

function isAttachment(part: GmailMessagePart): boolean {
  if (part.filename && part.filename.trim().length > 0) return true;
  if (part.body?.attachmentId) return true;
  const disposition = headerValue(part.headers, "Content-Disposition").trim().toLowerCase();
  if (disposition.startsWith("attachment")) return true;
  return false;
}

function decodeBase64Url(data: string): string {
  return Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
}

function normalizeText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/\u00a0/g, " ")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Strips HTML markup cleanly into readable plain text, dropping scripts, styles, and head blocks. */
export function stripHtml(html: string): string {
  const withoutHidden = html
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, " ")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<script\b[\s\S]*$/gi, " ")
    .replace(/<style\b[\s\S]*$/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");

  const withBreaks = withoutHidden
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:td|th)\s*>/gi, " ")
    .replace(
      /<\/?(?:p|div|tr|li|ul|ol|table|thead|tbody|tfoot|h[1-6]|blockquote|section|article|header|footer|aside|main|nav|pre|hr|dt|dd|dl)\b[^>]*>/gi,
      "\n",
    )
    .replace(/<[^>]+>/g, "");

  return normalizeText(decodeHtmlEntities(withBreaks));
}

/**
 * Walks a Gmail API v1 MIME message payload and extracts readable plain text.
 * Prefers `text/plain` parts; falls back to stripped `text/html`; ignores attachments.
 */
export function extractPlainText(payload: GmailMessagePart | null | undefined): string {
  if (!payload) return "";
  const plainParts: string[] = [];
  const htmlParts: string[] = [];

  const visit = (part: GmailMessagePart) => {
    if (isAttachment(part)) return;
    const mime = (part.mimeType ?? "").toLowerCase().split(";")[0]?.trim() ?? "";
    if (mime === "text/plain" && part.body?.data) {
      const decoded = decodeBase64Url(part.body.data);
      if (decoded.trim()) plainParts.push(decoded);
    } else if (mime === "text/html" && part.body?.data) {
      const decoded = decodeBase64Url(part.body.data);
      if (decoded.trim()) htmlParts.push(decoded);
    }
    if (Array.isArray(part.parts)) {
      for (const child of part.parts) visit(child);
    }
  };

  visit(payload);

  if (plainParts.length > 0) return normalizeText(plainParts.join("\n\n"));
  if (htmlParts.length > 0) return stripHtml(htmlParts.join("\n\n"));
  return "";
}

function dispositionFilename(headers: GmailHeader[] | undefined): string {
  const disp = headerValue(headers, "Content-Disposition");
  if (!disp) return "";
  const quoted = disp.match(/filename\s*=\s*"([^"]+)"/i);
  if (quoted?.[1]) return quoted[1];
  const bare = disp.match(/filename\s*=\s*([^;\s]+)/i);
  return bare?.[1] ?? "";
}

const FILENAME_PASSPORT_RE =
  /(?<![A-Za-z0-9])passport(?:[\s_]*(?:no\.?|number|#))?[\s_]*[:#_ -]?\s*(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{6,12}(?![A-Za-z0-9])/gi;

export function scrubPdfFilename(raw: string): string {
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  const scrubbed = scrubSensitiveText(cleaned).replace(FILENAME_PASSPORT_RE, "passport: [redacted]");
  return scrubbed.slice(0, MAX_PDF_FILENAME_CHARS).trim();
}

/**
 * GMAIL-6, GMAIL-7: walks MIME parts to collect up to 10 scrubbed PDF attachment metadata entries
 * plus up to 3 eligible inline/attachmentId targets whose declared size is `<= maxExtractBytes`.
 */
export function extractPdfAttachmentTargets(
  payload: GmailMessagePart | null | undefined,
  maxExtractBytes = 2 * 1024 * 1024,
): { attachments: GmailPdfAttachment[]; targets: GmailPdfAttachmentTarget[] } {
  if (!payload) return { attachments: [], targets: [] };
  const attachments: GmailPdfAttachment[] = [];
  const targets: GmailPdfAttachmentTarget[] = [];
  const seen = new Set<string>();

  const visit = (part: GmailMessagePart) => {
    if (attachments.length >= MAX_PDF_ATTACHMENTS) return;
    const mime = (part.mimeType ?? "").toLowerCase().split(";")[0]?.trim() ?? "";
    const rawName = (part.filename ?? "").trim() || dispositionFilename(part.headers).trim();
    const isPdf = mime === "application/pdf" || /\.pdf$/i.test(rawName);
    if (isPdf) {
      const filename = scrubPdfFilename(rawName) || "attachment.pdf";
      const key = filename.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        const rawSize = part.body?.size;
        const size = typeof rawSize === "number" && Number.isFinite(rawSize) && rawSize >= 0 ? rawSize : undefined;
        const index = attachments.length;
        attachments.push(size !== undefined ? { filename, size } : { filename });

        if (targets.length < MAX_EXTRACTED_PDFS_PER_MESSAGE && (size === undefined || size <= maxExtractBytes)) {
          const inlineData =
            typeof part.body?.data === "string" && part.body.data.length > 0 ? part.body.data : undefined;
          const rawAttachmentId = typeof part.body?.attachmentId === "string" ? part.body.attachmentId.trim() : "";
          const attachmentId =
            !inlineData && rawAttachmentId && ATTACHMENT_ID_RE.test(rawAttachmentId) ? rawAttachmentId : undefined;
          if (inlineData || attachmentId) {
            targets.push({
              index,
              filename,
              ...(size !== undefined ? { size } : {}),
              ...(inlineData ? { inlineData } : {}),
              ...(attachmentId ? { attachmentId } : {}),
            });
          }
        }
      }
    }
    if (Array.isArray(part.parts)) {
      for (const child of part.parts) visit(child);
    }
  };

  visit(payload);
  return { attachments, targets };
}

/**
 * GMAIL-6: walks MIME part metadata ONLY (never reads or decodes attachment bytes) to extract
 * up to 10 scrubbed PDF attachment filenames and optional byte sizes.
 */
export function extractPdfAttachments(payload: GmailMessagePart | null | undefined): GmailPdfAttachment[] {
  return extractPdfAttachmentTargets(payload).attachments;
}

/** Returns true when a digit-only string satisfies the Luhn checksum. */
export function passesLuhn(digits: string): boolean {
  if (!/^\d+$/.test(digits)) return false;
  let sum = 0;
  let doubleNext = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let d = digits.charCodeAt(i) - 48;
    if (doubleNext) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    doubleNext = !doubleNext;
  }
  return sum % 10 === 0;
}

// Matches contiguous 13-19 digit card numbers or standard 4-4-4-4 / 4-6-5 / 4-6-4 groups
// separated by space, hyphen, dot, underscore, or a single line wrap (e.g. wrapped PDF text).
const CARD_SEP = String.raw`(?:[ ._-]|[ ._-]?(?:\r?\n)[ \t]*)`;
const CARD_CANDIDATE_RE = new RegExp(
  `(?<!\\d)(?:\\d{13,19}|\\d{4}(?:${CARD_SEP}\\d{4}){2,3}(?:${CARD_SEP}\\d{1,3})?|\\d{4}${CARD_SEP}\\d{6}${CARD_SEP}\\d{4,5})(?!\\d)`,
  "g",
);
const SSN_RE = /(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)/g;
// Requires at least one digit in the passport identifier so ordinary phrases like "Passport required" stay intact.
const PASSPORT_RE = /\bpassport(?:\s*(?:no\.?|number|#))?\s*[:#]?\s*(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{6,12}\b/gi;
const TRUNCATION_SUFFIX = "\n…[truncated]";

/**
 * GMAIL-5: redacts payment card numbers (13-19 digit Luhn matches), US SSNs, and explicit passport numbers
 * while preserving flight/hotel booking confirmation codes, and caps output at 8,000 characters.
 */
export function scrubSensitiveText(text: string): string {
  const redacted = text
    .replace(CARD_CANDIDATE_RE, (match) => {
      const digits = match.replace(/\D/g, "");
      return digits.length >= 13 && digits.length <= 19 && passesLuhn(digits) ? "[redacted card]" : match;
    })
    .replace(SSN_RE, "[redacted id]")
    .replace(PASSPORT_RE, "passport: [redacted]");

  if (redacted.length <= MAX_EMAIL_BODY_CHARS) return redacted;
  return redacted.slice(0, MAX_EMAIL_BODY_CHARS - TRUNCATION_SUFFIX.length).trimEnd() + TRUNCATION_SUFFIX;
}
