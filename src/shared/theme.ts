/** THEME-1: the three appearance themes. New and unset accounts use Instrument. */
export const THEMES = ["paper", "instrument", "archipelago"] as const;
export type Theme = (typeof THEMES)[number];
export const DEFAULT_THEME: Theme = "instrument";

export function isTheme(value: unknown): value is Theme {
  return typeof value === "string" && (THEMES as readonly string[]).includes(value);
}

/** Resolves any stored or untrusted value to a supported theme, falling back to Instrument. */
export function parseTheme(value: unknown): Theme {
  return isTheme(value) ? value : DEFAULT_THEME;
}
