export type AiChatContext =
  | { kind: "event"; itemId: string; title: string; date: string | null; dayLabel?: string | null }
  | { kind: "day"; date: string; label: string }
  | { kind: "proposal"; proposalId: string; opId: string; opKind?: string; label: string; date?: string | null };

export const ctxLabel = (c: AiChatContext) =>
  c.kind === "event" ? (c.dayLabel ? `${c.title} · ${c.dayLabel}` : c.title) : c.label;

export const ctxPrefix = (c: AiChatContext) =>
  c.kind === "event"
    ? `[About event "${c.title}" (id: ${c.itemId})${c.dayLabel ? ` on ${c.dayLabel}` : c.date ? ` on ${c.date}` : ""}]\n`
    : c.kind === "proposal"
      ? `[About staged proposal "${c.label}" (proposalId: ${c.proposalId}, opId: ${c.opId}${c.opKind ? `, kind: ${c.opKind}` : ""})${c.date ? ` on ${c.date}` : ""}]\n`
      : `[About ${c.label} (${c.date})]\n`;

/** Parses serialized `[About ...]` context headers and booking attachment tags out of stored user turns. */
export function parseUserContext(content: string): {
  contextLabel: string | null;
  attachmentLabel: string | null;
  body: string;
} {
  let remaining = content;
  let attachmentLabel: string | null = null;
  const pdfTail = remaining.match(/^([\s\S]*)\n\[Attached PDF: ([^\]\n]+)\]$/);
  if (pdfTail) {
    attachmentLabel = `PDF: ${pdfTail[2]!.trim()}`;
    remaining = pdfTail[1]!;
  } else if (remaining.endsWith("\n[Attached booking confirmation text]")) {
    attachmentLabel = "Booking text";
    remaining = remaining.slice(0, -"\n[Attached booking confirmation text]".length);
  }
  const prop = remaining.match(
    /^\[About staged proposal "(.+?)" \(proposalId: [^)]+, opId: [^)]+(?:, kind: [^)]+)?\)(?: on ([^\]]+))?\]\n([\s\S]*)$/,
  );
  if (prop) {
    return {
      contextLabel: prop[2]?.trim() ? `${prop[1]!.trim()} · ${prop[2].trim()}` : prop[1]!.trim(),
      attachmentLabel,
      body: prop[3]!,
    };
  }
  const ev = remaining.match(/^\[About event "(.+?)" \(id: [^)]+\)(?: on ([^\]]+))?\]\n([\s\S]*)$/);
  if (ev) {
    return {
      contextLabel: ev[2]?.trim() ? `${ev[1]!.trim()} · ${ev[2].trim()}` : ev[1]!.trim(),
      attachmentLabel,
      body: ev[3]!,
    };
  }
  const day = remaining.match(/^\[About ([^\]]+?)(?: \(\d{4}-\d{2}-\d{2}\))?\]\n([\s\S]*)$/);
  return day
    ? { contextLabel: day[1]!.trim(), attachmentLabel, body: day[2]! }
    : { contextLabel: null, attachmentLabel, body: remaining };
}
