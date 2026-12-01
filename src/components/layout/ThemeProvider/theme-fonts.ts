import type { Theme } from "@/shared/theme";

export type FontFaceSetLike = {
  load: (font: string, text?: string) => Promise<unknown>;
  check?: (font: string, text?: string) => boolean;
};

/**
 * Exact @fontsource family names and weights from `src/styles/tokens.css` and `src/app/layout.tsx`
 * needed so switching themes never paints a fallback face before the theme's own fonts arrive.
 */
export const THEME_FONT_SPECS: Record<Theme, readonly string[]> = {
  paper: [
    '700 1em "Source Serif 4"',
    '500 1em "Source Serif 4"',
    '400 1em "IBM Plex Mono"',
    '500 1em "IBM Plex Mono"',
  ],
  instrument: ['800 1em "Archivo Variable"', '400 1em "Inter Variable"', '600 1em "Inter Variable"'],
  archipelago: [
    '800 1em "Bricolage Grotesque Variable"',
    '400 1em "Bricolage Grotesque Variable"',
    '700 1em "Bricolage Grotesque Variable"',
  ],
};

export const FONT_LOAD_TIMEOUT_MS = 400;

/** True when every required face for `theme` is already loaded in the browser's FontFaceSet. */
export function areThemeFontsLoaded(
  theme: Theme,
  fonts: FontFaceSetLike | undefined = typeof document !== "undefined" ? document.fonts : undefined,
): boolean {
  if (!fonts?.check) return false;
  try {
    return THEME_FONT_SPECS[theme].every((spec) => fonts.check!(spec));
  } catch {
    return false;
  }
}

/** Kick off loading a theme's faces without waiting (used on pointerenter / focus). */
export function preloadThemeFonts(
  theme: Theme,
  fonts: FontFaceSetLike | undefined = typeof document !== "undefined" ? document.fonts : undefined,
): void {
  if (!fonts?.load) return;
  for (const spec of THEME_FONT_SPECS[theme]) {
    try {
      void fonts.load(spec).catch(() => {});
    } catch {
      // Ignore malformed or unsupported FontFaceSet errors.
    }
  }
}

/**
 * Wait for a theme's display and body faces to load, raced against `timeoutMs` (default 400 ms).
 * Always resolves (never rejects) so a broken or slow font never blocks or throws on theme switch.
 */
export async function loadThemeFonts(
  theme: Theme,
  options: { fonts?: FontFaceSetLike; timeoutMs?: number } = {},
): Promise<"loaded" | "timeout" | "unavailable"> {
  const fonts = options.fonts ?? (typeof document !== "undefined" ? document.fonts : undefined);
  if (!fonts?.load) return "unavailable";
  const timeoutMs = options.timeoutMs ?? FONT_LOAD_TIMEOUT_MS;
  const loads = Promise.allSettled(
    THEME_FONT_SPECS[theme].map((spec) => {
      try {
        return fonts.load(spec);
      } catch {
        return Promise.resolve();
      }
    }),
  ).then(() => "loaded" as const);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  try {
    return await Promise.race([loads, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
