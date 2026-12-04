"use client";

import { useLinkStatus } from "next/link";
import styles from "./LinkPending.module.css";

/** Subtle immediate pending feedback rendered inside a Next.js `<Link>` during navigation. */
export function LinkPending({ children, showDot = false }: { children: React.ReactNode; showDot?: boolean }) {
  const { pending } = useLinkStatus();
  return (
    <span className={styles.wrap} data-link-pending={pending ? "true" : undefined}>
      {children}
      {showDot && pending ? <span className={styles.dot} aria-hidden="true" /> : null}
    </span>
  );
}
