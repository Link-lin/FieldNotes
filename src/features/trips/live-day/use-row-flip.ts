import { useLayoutEffect, useRef } from "react";
import { prefersReducedMotion } from "@/lib/dom";

/** When events change, rows slide from where they were, so you see the day rearrange. */
export function useRowFlip(container: React.RefObject<HTMLElement | null>, items: unknown) {
  const before = useRef({ items, tops: new Map<string, number>() });
  useLayoutEffect(() => {
    const el = container.current;
    if (!el) return;
    const changed = before.current.items !== items;
    const tops = new Map<string, number>();
    const origin = el.getBoundingClientRect().top;
    for (const row of el.querySelectorAll<HTMLElement>("[data-timeline] li[data-hl]")) {
      const top = row.getBoundingClientRect().top - origin;
      tops.set(row.dataset.hl!, top);
      const was = before.current.tops.get(row.dataset.hl!);
      if (!changed || was === undefined || Math.abs(was - top) < 1 || prefersReducedMotion()) continue;
      row.animate?.([{ transform: `translateY(${was - top}px)` }, { transform: "none" }], {
        duration: 320,
        easing: "cubic-bezier(.32,.72,0,1)",
      });
    }
    before.current = { items, tops };
  });
}
