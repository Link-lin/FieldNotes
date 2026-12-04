import { Fragment } from "react";
import styles from "./MessageBody.module.css";

type Block =
  { kind: "paragraph"; lines: string[] } | { kind: "heading"; text: string } | { kind: "ul" | "ol"; items: string[] };

const [BULLET_RE, ORDERED_RE, HEADING_RE] = [/^\s*(?:[-*•])\s+(.+)$/, /^\s*\d+\.\s+(.+)$/, /^#{1,3}\s+(.+)$/];

/** Parses lightweight plain-text paragraphs, headings, and lists without any HTML injection. */
function parseBlocks(text: string): Block[] {
  const blocks: Block[] = [];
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
    } else if (BULLET_RE.test(line)) readList("ul", BULLET_RE);
    else if (ORDERED_RE.test(line)) readList("ol", ORDERED_RE);
    else {
      const pLines: string[] = [];
      while (i < lines.length) {
        const cur = lines[i]!;
        if (!cur.trim() || BULLET_RE.test(cur) || ORDERED_RE.test(cur) || HEADING_RE.test(cur.trim())) break;
        pLines.push(cur);
        i++;
      }
      if (pLines.length > 0) blocks.push({ kind: "paragraph", lines: pLines });
    }
  }
  return blocks;
}

/** Renders inline `**bold**` and `` `code` `` spans as pure React nodes. */
function renderInline(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const tokenRe = /(\*\*[^*\n]+\*\*|`[^`\n]+`)/g;
  let [lastIndex, key] = [0, 0];
  for (let match: RegExpExecArray | null; (match = tokenRe.exec(text)) !== null;) {
    if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index));
    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**") && token.length > 4)
      nodes.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    else if (token.startsWith("`") && token.endsWith("`") && token.length > 2)
      nodes.push(
        <code key={key++} className={styles.code}>
          {token.slice(1, -1)}
        </code>,
      );
    else nodes.push(token);
    lastIndex = match.index + token.length;
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return nodes;
}

export function MessageBody({ content, streaming = false }: { content: string; streaming?: boolean }) {
  const blocks = parseBlocks(content);
  if (blocks.length === 0) return streaming ? <span className={styles.cursor} aria-hidden="true" /> : null;

  return (
    <div className={styles.body}>
      {blocks.map((block, idx) => {
        const cursor =
          streaming && idx === blocks.length - 1 ? <span className={styles.cursor} aria-hidden="true" /> : null;
        if (block.kind === "heading") {
          return (
            <p key={idx} className={styles.heading}>
              {renderInline(block.text)}
              {cursor}
            </p>
          );
        }
        if (block.kind === "paragraph") {
          return (
            <p key={idx} className={styles.paragraph}>
              {block.lines.map((line, j) => (
                <Fragment key={j}>
                  {j > 0 ? <br /> : null}
                  {renderInline(line)}
                </Fragment>
              ))}
              {cursor}
            </p>
          );
        }
        const ListTag = block.kind;
        return (
          <ListTag key={idx} className={styles.list}>
            {block.items.map((item, j) => (
              <li key={j}>
                {renderInline(item)}
                {j === block.items.length - 1 ? cursor : null}
              </li>
            ))}
          </ListTag>
        );
      })}
    </div>
  );
}
