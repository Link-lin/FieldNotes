export type MessageBlock =
  | { kind: "paragraph"; lines: string[] }
  | { kind: "heading"; text: string }
  | { kind: "quote"; lines: string[] }
  | { kind: "ul" | "ol"; items: string[] };

export type InlineToken = {
  kind: "text" | "strong" | "em" | "code";
  text: string;
};

const [BULLET_RE, ORDERED_RE, HEADING_RE, QUOTE_RE] = [
  /^\s*(?:[-*•])\s+(.+)$/,
  /^\s*\d+\.\s+(.+)$/,
  /^#{1,3}\s+(.+)$/,
  /^\s*>\s?(.*)$/,
];

/** Parses lightweight plain-text paragraphs, headings, blockquotes, and lists without any HTML injection. */
export function parseMessageBlocks(text: string): MessageBlock[] {
  const blocks: MessageBlock[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let i = 0;

  const readList = (kind: "ul" | "ol", re: RegExp) => {
    const items: string[] = [];
    while (i < lines.length) {
      const m = lines[i]!.match(re);
      if (!m) break;
      items.push(m[1]!);
      i++;
    }
    blocks.push({ kind, items });
  };

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (!trimmed) {
      i++;
      continue;
    }
    const heading = trimmed.match(HEADING_RE);
    if (heading) {
      blocks.push({ kind: "heading", text: heading[1]! });
      i++;
    } else if (QUOTE_RE.test(line)) {
      const qLines: string[] = [];
      while (i < lines.length) {
        const m = lines[i]!.match(QUOTE_RE);
        if (!m) break;
        qLines.push(m[1]!);
        i++;
      }
      if (qLines.length > 0) blocks.push({ kind: "quote", lines: qLines });
    } else if (BULLET_RE.test(line)) readList("ul", BULLET_RE);
    else if (ORDERED_RE.test(line)) readList("ol", ORDERED_RE);
    else {
      const pLines: string[] = [];
      while (i < lines.length) {
        const cur = lines[i]!;
        if (
          !cur.trim() ||
          BULLET_RE.test(cur) ||
          ORDERED_RE.test(cur) ||
          HEADING_RE.test(cur.trim()) ||
          QUOTE_RE.test(cur)
        ) {
          break;
        }
        pLines.push(cur);
        i++;
      }
      if (pLines.length > 0) blocks.push({ kind: "paragraph", lines: pLines });
    }
  }
  return blocks;
}

/** Splits inline `**bold**`, `*italic*`, and `` `code` `` spans cleanly without raw HTML. */
export function tokenizeMessageInline(text: string, allowUnclosedBold = false): InlineToken[] {
  const tokens: InlineToken[] = [];
  const tokenRe = /(\*\*[^*\n]+\*\*|\*[^\s*\n](?:[^*\n]*[^\s*\n])?\*|`[^`\n]+`)/g;
  let lastIndex = 0;
  for (let match: RegExpExecArray | null; (match = tokenRe.exec(text)) !== null;) {
    if (match.index > lastIndex) tokens.push({ kind: "text", text: text.slice(lastIndex, match.index) });
    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**") && token.length > 4)
      tokens.push({ kind: "strong", text: token.slice(2, -2) });
    else if (token.startsWith("*") && token.endsWith("*") && token.length > 2)
      tokens.push({ kind: "em", text: token.slice(1, -1) });
    else if (token.startsWith("`") && token.endsWith("`") && token.length > 2)
      tokens.push({ kind: "code", text: token.slice(1, -1) });
    else tokens.push({ kind: "text", text: token });
    lastIndex = match.index + token.length;
  }
  if (lastIndex < text.length) {
    const tail = text.slice(lastIndex);
    const unclosed = allowUnclosedBold ? tail.indexOf("**") : -1;
    if (unclosed >= 0) {
      if (unclosed > 0) tokens.push({ kind: "text", text: tail.slice(0, unclosed) });
      const boldTail = tail.slice(unclosed + 2);
      if (boldTail) tokens.push({ kind: "strong", text: boldTail });
    } else {
      tokens.push({ kind: "text", text: tail });
    }
  }
  return tokens;
}
