export const MAX_EMAIL_BODY_CHARS = 8_000;
export const MAX_PDF_ATTACHMENTS = 10;
export const MAX_PDF_FILENAME_CHARS = 120;
export const MAX_EXTRACTED_PDFS_PER_MESSAGE = 3;
export const ATTACHMENT_ID_RE = /^[A-Za-z0-9_-]{1,512}$/;

export type GmailHeader = { name?: string; value?: string };
export type GmailPdfAttachment = { filename: string; size?: number; extractedText?: string };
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

const NAMED_ENTITIES: Record<string, string> = Object.fromEntries(
  "nbsp: |lt:<|gt:>|quot:\"|apos:'|mdash:—|ndash:–|hellip:…|bull:•|copy:©|reg:®|trade:™|euro:€|pound:£|yen:¥|cent:¢|lsquo:‘|rsquo:’|ldquo:“|rdquo:”|amp:&"
    .split("|")
    .map((p) => [p.slice(0, p.indexOf(":")), p.slice(p.indexOf(":") + 1)]),
);

const fromCodePoint = (raw: string, num: string, radix: number) => {
  const cp = Number.parseInt(num, radix);
  return !Number.isFinite(cp) || cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)
    ? raw
    : String.fromCodePoint(cp);
};

/** Decodes common HTML entities (including decimal and hex character references). */
export const decodeHtmlEntities = (input: string): string =>
  input
    .replace(/&#(\d+);/g, (raw, dec: string) => fromCodePoint(raw, dec, 10))
    .replace(/&#x([0-9a-fA-F]+);/g, (raw, hex: string) => fromCodePoint(raw, hex, 16))
    .replace(/&([a-zA-Z]+);/g, (raw, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? raw);

const headerValue = (headers: GmailHeader[] | undefined, name: string) =>
  headers?.find((h) => h.name?.toLowerCase() === name.toLowerCase() && typeof h.value === "string")?.value ?? "";

const isAttachment = (part: GmailMessagePart) =>
  Boolean(
    part.filename?.trim() ||
    part.body?.attachmentId ||
    headerValue(part.headers, "Content-Disposition").trim().toLowerCase().startsWith("attachment"),
  );

const normalizeText = (text: string) =>
  text
    .replace(/\r\n?/g, "\n")
    .replace(/\u00a0/g, " ")
    .split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

/** Strips HTML markup cleanly into readable plain text, dropping scripts, styles, and head blocks. */
export function stripHtml(html: string): string {
  const clean = html
    .replace(/<(head|script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(script|style)\b[\s\S]*$/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:td|th)\s*>/gi, " ")
    .replace(
      /<\/?(?:p|div|tr|li|ul|ol|table|thead|tbody|tfoot|h[1-6]|blockquote|section|article|header|footer|aside|main|nav|pre|hr|dt|dd|dl)\b[^>]*>/gi,
      "\n",
    )
    .replace(/<[^>]+>/g, "");
  return normalizeText(decodeHtmlEntities(clean));
}

/** Walks a Gmail API v1 MIME message payload and extracts readable plain text. */
export function extractPlainText(payload: GmailMessagePart | null | undefined): string {
  if (!payload) return "";
  const [plain, html]: [string[], string[]] = [[], []];
  const visit = (part: GmailMessagePart) => {
    if (isAttachment(part)) return;
    const mime = (part.mimeType ?? "").toLowerCase().split(";")[0]?.trim() ?? "";
    if ((mime === "text/plain" || mime === "text/html") && part.body?.data) {
      const decoded = Buffer.from(part.body.data.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
      if (decoded.trim()) (mime === "text/plain" ? plain : html).push(decoded);
    }
    part.parts?.forEach(visit);
  };
  visit(payload);
  return plain.length ? normalizeText(plain.join("\n\n")) : html.length ? stripHtml(html.join("\n\n")) : "";
}

function dispositionFilename(headers: GmailHeader[] | undefined): string {
  const disp = headerValue(headers, "Content-Disposition");
  return disp.match(/filename\s*=\s*"([^"]+)"/i)?.[1] ?? disp.match(/filename\s*=\s*([^;\s]+)/i)?.[1] ?? "";
}

const FILENAME_PASSPORT_RE =
  /(?<![A-Za-z0-9])passport(?:[\s_]*(?:no\.?|number|#))?[\s_]*[:#_ -]?\s*(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{6,12}(?![A-Za-z0-9])/gi;

export function scrubPdfFilename(raw: string): string {
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  return scrubSensitiveText(cleaned)
    .replace(FILENAME_PASSPORT_RE, "passport: [redacted]")
    .slice(0, MAX_PDF_FILENAME_CHARS)
    .trim();
}

/** GMAIL-6, GMAIL-7: collects up to 10 scrubbed PDF attachment metadata entries and 3 extract targets. */
export function extractPdfAttachmentTargets(
  payload: GmailMessagePart | null | undefined,
  maxExtractBytes = 2 * 1024 * 1024,
): { attachments: GmailPdfAttachment[]; targets: GmailPdfAttachmentTarget[] } {
  if (!payload) return { attachments: [], targets: [] };
  const [attachments, targets, seen] = [
    [] as GmailPdfAttachment[],
    [] as GmailPdfAttachmentTarget[],
    new Set<string>(),
  ];
  const visit = (part: GmailMessagePart) => {
    if (attachments.length >= MAX_PDF_ATTACHMENTS) return;
    const mime = (part.mimeType ?? "").toLowerCase().split(";")[0]?.trim() ?? "";
    const rawName = (part.filename ?? "").trim() || dispositionFilename(part.headers).trim();
    if (mime === "application/pdf" || /\.pdf$/i.test(rawName)) {
      const filename = scrubPdfFilename(rawName) || "attachment.pdf";
      const key = filename.toLowerCase();
      if (!seen.has(key) && seen.add(key)) {
        const rawSize = part.body?.size;
        const size = typeof rawSize === "number" && Number.isFinite(rawSize) && rawSize >= 0 ? rawSize : undefined;
        const index = attachments.length;
        attachments.push(size !== undefined ? { filename, size } : { filename });
        if (targets.length < MAX_EXTRACTED_PDFS_PER_MESSAGE && (size === undefined || size <= maxExtractBytes)) {
          const inlineData = typeof part.body?.data === "string" && part.body.data.length ? part.body.data : undefined;
          const rawId = typeof part.body?.attachmentId === "string" ? part.body.attachmentId.trim() : "";
          const attachmentId = !inlineData && rawId && ATTACHMENT_ID_RE.test(rawId) ? rawId : undefined;
          if (inlineData || attachmentId)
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
    part.parts?.forEach(visit);
  };
  visit(payload);
  return { attachments, targets };
}

export const extractPdfAttachments = (payload: GmailMessagePart | null | undefined) =>
  extractPdfAttachmentTargets(payload).attachments;

/** Returns true when a digit-only string satisfies the Luhn checksum. */
export function passesLuhn(digits: string): boolean {
  if (!/^\d+$/.test(digits)) return false;
  let [sum, dbl] = [0, false];
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let d = digits.charCodeAt(i) - 48;
    if (dbl && (d *= 2) > 9) d -= 9;
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

const CARD_SEP = String.raw`(?:[ ._-]|[ ._-]?(?:\r?\n)[ \t]*)`;
const CARD_CANDIDATE_RE = new RegExp(
  `(?<!\\d)(?:\\d{13,19}|\\d{4}(?:${CARD_SEP}\\d{4}){2,3}(?:${CARD_SEP}\\d{1,3})?|\\d{4}${CARD_SEP}\\d{6}${CARD_SEP}\\d{4,5})(?!\\d)`,
  "g",
);
const SSN_RE = /(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)/g;
const PASSPORT_RE = /\bpassport(?:\s*(?:no\.?|number|#))?\s*[:#]?\s*(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{6,12}\b/gi;
const TRUNCATION_SUFFIX = "\n…[truncated]";

/** GMAIL-5: redacts payment card numbers (Luhn), US SSNs, and passport numbers while capping at 8,000 chars. */
export function scrubSensitiveText(text: string): string {
  const redacted = text
    .replace(CARD_CANDIDATE_RE, (m) => {
      const digits = m.replace(/\D/g, "");
      return digits.length >= 13 && digits.length <= 19 && passesLuhn(digits) ? "[redacted card]" : m;
    })
    .replace(SSN_RE, "[redacted id]")
    .replace(PASSPORT_RE, "passport: [redacted]");
  return redacted.length <= MAX_EMAIL_BODY_CHARS
    ? redacted
    : redacted.slice(0, MAX_EMAIL_BODY_CHARS - TRUNCATION_SUFFIX.length).trimEnd() + TRUNCATION_SUFFIX;
}
