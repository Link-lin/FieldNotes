import { Fragment } from "react";
import styles from "./MessageBody.module.css";

type Block =
  | { kind: "paragraph"; lines: string[] }
  | { kind: "heading"; text: string }
  | { kind: "ul"; items: string[] }
  | { kind: "ol"; items: string[] };

const BULLET_RE = /^\s*(?:[-*•])\s+(.+)$/;
const ORDERED_RE = /^\s*\d+\.\s+(.+)$/;
const HEADING_RE = /^#{1,3}\s+(.+)$/;

/** Parses lightweight plain-text paragraphs, headings, and lists without any HTML injection. */
function parseBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === "") {
      i++;
      continue;
    }

    const headingMatch = line.trim().match(HEADING_RE);
    if (headingMatch) {
      blocks.push({ kind: "heading", text: headingMatch[1]! });
      i++;
      continue;
    }

    if (BULLET_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = lines[i]!.match(BULLET_RE);
        if (!m) break;
        items.push(m[1]!);
        i++;
      }
      blocks.push({ kind: "ul", items });
      continue;
    }

    if (ORDERED_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = lines[i]!.match(ORDERED_RE);
        if (!m) break;
        items.push(m[1]!);
        i++;
      }
      blocks.push({ kind: "ol", items });
      continue;
    }

    const paragraphLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i]!;
      if (cur.trim() === "" || BULLET_RE.test(cur) || ORDERED_RE.test(cur) || HEADING_RE.test(cur.trim())) break;
      paragraphLines.push(cur);
      i++;
    }
    if (paragraphLines.length > 0) {
      blocks.push({ kind: "paragraph", lines: paragraphLines });
    }
  }

  return blocks;
}

/** Renders inline `**bold**` and `` `code` `` spans as pure React nodes. */
function renderInline(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const tokenRe = /(\*\*[^*\n]+\*\*|`[^`\n]+`)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**") && token.length > 4) {
      nodes.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("`") && token.endsWith("`") && token.length > 2) {
      nodes.push(
        <code key={key++} className={styles.code}>
          {token.slice(1, -1)}
        </code>,
      );
    } else {
      nodes.push(token);
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

export function MessageBody({ content, streaming = false }: { content: string; streaming?: boolean }) {
  const blocks = parseBlocks(content);
  if (blocks.length === 0) {
    return streaming ? <span className={styles.cursor} aria-hidden="true" /> : null;
  }

  return (
    <div className={styles.body}>
      {blocks.map((block, idx) => {
        const isLast = idx === blocks.length - 1;
        const cursor = streaming && isLast ? <span className={styles.cursor} aria-hidden="true" /> : null;

        if (block.kind === "heading") {
          return (
            <p key={idx} className={styles.heading}>
              {renderInline(block.text)}
              {cursor}
            </p>
          );
        }

        if (block.kind === "ul") {
          return (
            <ul key={idx} className={styles.list}>
              {block.items.map((item, j) => (
                <li key={j}>
                  {renderInline(item)}
                  {j === block.items.length - 1 ? cursor : null}
                </li>
              ))}
            </ul>
          );
        }

        if (block.kind === "ol") {
          return (
            <ol key={idx} className={styles.list}>
              {block.items.map((item, j) => (
                <li key={j}>
                  {renderInline(item)}
                  {j === block.items.length - 1 ? cursor : null}
                </li>
              ))}
            </ol>
          );
        }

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
      })}
    </div>
  );
}
