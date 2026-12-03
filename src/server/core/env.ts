import "server-only";
import { emailKey } from "@/shared/email";

/**
 * The owner allowlist (TRIP_OWNER_EMAILS) as address keys, so look an address up with `emailKey`:
 * a Gmail owner matches whatever the dots, "+tag" or googlemail.com spelling. Required in production.
 */
export function ownerEmails(): ReadonlySet<string> {
  const raw = process.env.TRIP_OWNER_EMAILS ?? "";
  const set = new Set(
    raw
      .split(",")
      .map((e) => (e.trim() ? emailKey(e) : ""))
      .filter(Boolean),
  );
  if (set.size === 0 && process.env.NODE_ENV === "production") {
    throw new Error("TRIP_OWNER_EMAILS must list at least one owner email in production.");
  }
  return set;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Canonical application origin used for the Origin check on every mutation. */
export function appOrigin(): string {
  const origin = process.env.APP_ORIGIN;
  if (origin) return new URL(origin).origin;
  if (process.env.NODE_ENV === "production") throw new Error("APP_ORIGIN must be set in production.");
  return "http://localhost:3000";
}

/**
 * Browser key for the Google Maps Embed API, shown in the event side panel (MAP-8). Optional:
 * without it the panel shows the event without a map. Restrict the key to the Maps Embed API and
 * to this site's address in Google Cloud; the page sends only its origin as the referrer.
 */
export function mapsEmbedKey(): string | null {
  const key = process.env.GOOGLE_MAPS_EMBED_API_KEY?.trim();
  return key ? key : null;
}

const DEFAULT_VECTOR_TILE_URL = "https://tiles.openfreemap.org/planet";
const DEFAULT_VECTOR_GLYPHS_URL = "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf";

function validHttpUrl(raw: string | undefined, fallback: string): string {
  const trimmed = raw?.trim();
  if (!trimmed) return fallback;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? trimmed : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Runtime-configurable vector tile & glyph endpoints (`VECTOR_TILE_URL` / `VECTOR_GLYPHS_URL`,
 * falling back to `NEXT_PUBLIC_*` then public OpenFreeMap). Passed from SSR so Docker overrides
 * work without rebuilding the client bundle.
 */
export function vectorMapConfig(): { tileUrl: string; glyphsUrl: string } {
  return {
    tileUrl: validHttpUrl(
      process.env.VECTOR_TILE_URL?.trim() || process.env.NEXT_PUBLIC_VECTOR_TILE_URL,
      DEFAULT_VECTOR_TILE_URL,
    ),
    glyphsUrl: validHttpUrl(
      process.env.VECTOR_GLYPHS_URL?.trim() || process.env.NEXT_PUBLIC_VECTOR_GLYPHS_URL,
      DEFAULT_VECTOR_GLYPHS_URL,
    ),
  };
}

export type AiApiMode = "responses" | "chat";

export type AiConfig = {
  baseUrl: string;
  apiKey: string | null;
  model: string;
  mode: AiApiMode;
};

/**
 * In-app AI planner provider configuration (CHAT-7). Returns null when AI_BASE_URL is blank or
 * invalid so manual trip creation and editing always work without crashing pages.
 */
export function aiConfig(): AiConfig | null {
  const rawBase = process.env.AI_BASE_URL?.trim();
  if (!rawBase) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawBase);
  } catch {
    console.error("[ai] invalid configuration");
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    console.error("[ai] invalid configuration");
    return null;
  }
  const baseUrl = rawBase.replace(/\/+$/, "");
  const apiKey = process.env.AI_API_KEY?.trim() || null;
  const model = process.env.AI_MODEL?.trim() || "gpt-5.4";
  const rawMode = process.env.AI_API_MODE?.trim().toLowerCase();
  if (rawMode && rawMode !== "responses" && rawMode !== "chat") {
    console.error("[ai] invalid configuration");
    return null;
  }
  const mode: AiApiMode = rawMode === "chat" ? "chat" : "responses";
  return { baseUrl, apiKey, model, mode };
}
