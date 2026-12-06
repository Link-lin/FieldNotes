import { Fragment } from "react";
import { parseMessageBlocks, tokenizeMessageInline } from "./message-blocks";
import styles from "./MessageBody.module.css";

function renderInline(text: string, allowUnclosedBold = false): React.ReactNode[] {
  return tokenizeMessageInline(text, allowUnclosedBold).map((tok, i) => {
    if (tok.kind === "strong") return <strong key={i}>{tok.text}</strong>;
    if (tok.kind === "em") return <em key={i}>{tok.text}</em>;
    if (tok.kind === "code")
      return (
        <code key={i} className={styles.code}>
          {tok.text}
        </code>
      );
    return <Fragment key={i}>{tok.text}</Fragment>;
  });
}

export function MessageBody({ content, streaming = false }: { content: string; streaming?: boolean }) {
  const blocks = parseMessageBlocks(content);
  if (blocks.length === 0) return streaming ? <span className={styles.cursor} aria-hidden="true" /> : null;

  return (
    <div className={styles.body}>
      {blocks.map((block, idx) => {
        const isLastBlock = idx === blocks.length - 1;
        const cursor = streaming && isLastBlock ? <span className={styles.cursor} aria-hidden="true" /> : null;
        if (block.kind === "heading") {
          return (
            <p key={idx} className={styles.heading}>
              {renderInline(block.text, streaming && isLastBlock)}
              {cursor}
            </p>
          );
        }
        if (block.kind === "quote") {
          return (
            <blockquote key={idx} className={styles.quote}>
              {block.lines.map((line, j) => (
                <Fragment key={j}>
                  {j > 0 ? <br /> : null}
                  {renderInline(line, streaming && isLastBlock && j === block.lines.length - 1)}
                </Fragment>
              ))}
              {cursor}
            </blockquote>
          );
        }
        if (block.kind === "paragraph") {
          return (
            <p key={idx} className={styles.paragraph}>
              {block.lines.map((line, j) => (
                <Fragment key={j}>
                  {j > 0 ? <br /> : null}
                  {renderInline(line, streaming && isLastBlock && j === block.lines.length - 1)}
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
                {renderInline(item, streaming && isLastBlock && j === block.items.length - 1)}
                {j === block.items.length - 1 ? cursor : null}
              </li>
            ))}
          </ListTag>
        );
      })}
    </div>
  );
}
