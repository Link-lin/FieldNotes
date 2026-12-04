"use client";

import { useEffect, useState } from "react";

/**
 * Safely copies plain text to the clipboard using the async Clipboard API when permitted,
 * falling back to a transient offscreen `<textarea>` + `document.execCommand("copy")`,
 * and returning `false` on permission/browser rejection rather than throwing.
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall back to execCommand when async clipboard permission is unavailable or denied.
    }
  }
  if (typeof document === "undefined" || !document.body) return false;
  let textarea: HTMLTextAreaElement | null = null;
  try {
    textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.top = "-9999px";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    return typeof document.execCommand === "function" ? Boolean(document.execCommand("copy")) : false;
  } catch {
    return false;
  } finally {
    if (textarea?.parentNode) textarea.parentNode.removeChild(textarea);
  }
}

export type CopyStatus = "idle" | "copied" | "error";

/** Transient clipboard copy state that auto-clears after `resetMs`. */
export function useCopyFeedback<K extends string = string>(resetMs = 2200) {
  const [state, setState] = useState<{ key: K | null; status: "copied" | "error" } | null>(null);

  useEffect(() => {
    if (!state) return;
    const t = setTimeout(() => setState(null), resetMs);
    return () => clearTimeout(t);
  }, [state, resetMs]);

  async function copy(text: string, key?: K): Promise<boolean> {
    const ok = await copyToClipboard(text);
    setState({ key: key ?? null, status: ok ? "copied" : "error" });
    return ok;
  }

  return {
    copyState: state,
    status: (state?.status ?? "idle") as CopyStatus,
    copy,
  };
}
