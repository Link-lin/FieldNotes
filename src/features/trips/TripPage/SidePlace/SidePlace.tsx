"use client";

import { useLayoutEffect, useRef } from "react";
import styles from "./SidePlace.module.css";

/** Clear space under the side place. */
const FOOT = 12;

/**
 * The right column, which holds one thing at a time: the map, an open event or the AI Planner. It sticks while the plan
 * scrolls and reaches the foot of the window from wherever it is, so all of it is on screen before and after it sticks.
 */
export function SidePlace({ children }: { children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const fill = () => {
      const stuckAt = parseFloat(getComputedStyle(el).top) || 0;
      const top = Math.max(el.getBoundingClientRect().top, stuckAt);
      el.style.height = `${window.innerHeight - top - FOOT}px`;
    };
    fill();
    // What is above may change height without a scroll: a banner, a longer title.
    const observer = new ResizeObserver(fill);
    observer.observe(document.body);
    window.addEventListener("scroll", fill, { passive: true });
    window.addEventListener("resize", fill);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", fill);
      window.removeEventListener("resize", fill);
    };
  }, []);

  return (
    <div className={styles.side} ref={box} data-side-place data-print-hide>
      {children}
    </div>
  );
}
