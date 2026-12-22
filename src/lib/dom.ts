"use client";

export function prefersReducedMotion(): boolean {
  return typeof window === "undefined" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function scrollBehavior(): ScrollBehavior {
  return prefersReducedMotion() ? "auto" : "smooth";
}

/** Whether keys typed at this element are text, or choose a value. */
export function isEditable(el: Element | null): boolean {
  return Boolean(el?.matches("input, textarea, select") || el?.closest('[contenteditable="true"]'));
}

export function focusSoon(target: string | (() => HTMLElement | SVGElement | null | undefined)): void {
  requestAnimationFrame(() => {
    const el = typeof target === "string" ? document.querySelector<HTMLElement>(target) : target();
    el?.focus();
  });
}

export function focusById(id: string): void {
  requestAnimationFrame(() => document.getElementById(id)?.focus());
}

export function updateUrlParams(mutate: (params: URLSearchParams) => void): void {
  const url = new URL(window.location.href);
  mutate(url.searchParams);
  window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
}
