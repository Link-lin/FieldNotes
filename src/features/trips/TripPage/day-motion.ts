import { prefersReducedMotion } from "@/lib/dom";

/**
 * Day-tab switch motion (TRIP-2). The new day's timeline slides in from the side the tab lies on
 * (later days from the right, earlier ones from the left) and its events settle in one after
 * another. Phones only fade, so the slide cannot widen the page. Web Animations leave nothing
 * behind in the DOM; skipped for reduced motion.
 */
const DEFAULT_EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
const SHIFT_PX = 24;
const MAX_STAGGERED = 8;

function parseDurationMs(raw: string, fallback: number): number {
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  if (trimmed.endsWith("ms")) {
    const n = Number.parseFloat(trimmed.slice(0, -2));
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  }
  if (trimmed.endsWith("s")) {
    const n = Number.parseFloat(trimmed.slice(0, -1));
    return Number.isFinite(n) && n >= 0 ? n * 1000 : fallback;
  }
  return fallback;
}

function readMotionTokens(): { ease: string; durBase: number; durFast: number } {
  const cs = getComputedStyle(document.documentElement);
  return {
    ease: cs.getPropertyValue("--ease-out").trim() || DEFAULT_EASE,
    durBase: parseDurationMs(cs.getPropertyValue("--dur-base"), 220),
    durFast: parseDurationMs(cs.getPropertyValue("--dur-fast"), 100),
  };
}

/** `direction` is +1 for a later tab, -1 for an earlier one, 0 when unknown. */
export function animateDayEnter(main: HTMLElement, direction: number): void {
  if (prefersReducedMotion() || typeof main.animate !== "function") return;
  main.getAnimations().forEach((a) => a.cancel());
  const allRows = Array.from(main.querySelectorAll<HTMLElement>("[data-hl]"));
  allRows.forEach((row) => row.getAnimations().forEach((a) => a.cancel()));

  const { ease, durBase, durFast } = readMotionTokens();
  const shift = window.matchMedia("(max-width: 600px)").matches ? 0 : direction * SHIFT_PX;
  main.animate(
    [
      { opacity: 0, transform: `translateX(${shift}px)` },
      { opacity: 1, transform: "none" },
    ],
    { duration: durBase, easing: ease },
  );
  allRows.slice(0, MAX_STAGGERED).forEach((row, i) => {
    row.animate(
      [
        { opacity: 0, transform: "translateY(8px)" },
        { opacity: 1, transform: "none" },
      ],
      {
        duration: durBase,
        delay: Math.round(durFast * 0.4) + i * 28,
        easing: ease,
        fill: "backwards",
      },
    );
  });
}
