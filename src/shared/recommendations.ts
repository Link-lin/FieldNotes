import type { IdeaType, PlanItemDTO, TripIdeaDTO, TripSummaryDTO } from "./dto";
import { parseMapUrl, providerLabel } from "./map-links";

/**
 * Pure place-link sanitizer and clean recommendations formatter (DASH-9).
 * Zero React or server-only imports so both client (Copy recommendations) and
 * server (Duplicate places as clean new trip) share identical privacy guarantees.
 */

const MAX_PUBLIC_LINKS = 20;
const MAX_LINK_LABEL_CHARS = 80;

export type PublicLink = { label: string; url: string };

/**
 * Returns true if `url` points to Gmail (`mail.google.com` or `*.mail.google.com`),
 * including trailing-dot FQDN forms (`mail.google.com.`).
 * Personal Gmail booking deep links must never leak into duplicated trips or shared recommendations.
 */
export function isPrivateGmailLink(url: string): boolean {
  if (typeof url !== "string") return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
    return host === "mail.google.com" || host.endsWith(".mail.google.com");
  } catch {
    return false;
  }
}

function cleanSingleLine(value: string): string {
  return value.replace(/[\r\n\u0000-\u001F\u007F]+/g, " ").trim();
}

/**
 * Filters `links` strictly down to recognized public map-provider `https:` URLs
 * (`Google Maps`, `Apple Maps`, `OpenStreetMap`, `Amap`, `Baidu Maps`) with no userinfo
 * and no private Gmail links, stripping tracking parameters, deduplicating, and capping at 20 entries.
 * Arbitrary non-map web/PDF/booking URLs are always dropped.
 * When `mapUrl` is provided and `includeMapUrlAsLink` is not false, appends `mapUrl` if it is a
 * recognized public map URL, not already present, and under the 20-link cap.
 */
export function sanitizePublicLinks(
  links: ReadonlyArray<{ label: string; url: string }>,
  mapUrl?: string | null,
  options?: { includeMapUrlAsLink?: boolean },
): PublicLink[] {
  const result: PublicLink[] = [];
  const seen = new Set<string>();

  for (const entry of links) {
    if (result.length >= MAX_PUBLIC_LINKS) break;
    if (!entry || typeof entry.url !== "string") continue;
    const trimmedUrl = entry.url.trim();
    if (!trimmedUrl || isPrivateGmailLink(trimmedUrl)) continue;
    const cleaned = parseMapUrl(trimmedUrl);
    if (!cleaned || isPrivateGmailLink(cleaned)) continue;
    if (seen.has(cleaned)) continue;
    seen.add(cleaned);

    const rawLabel = typeof entry.label === "string" ? cleanSingleLine(entry.label) : "";
    const fallbackLabel = providerLabel(cleaned) ?? "Map";
    const label = (rawLabel || fallbackLabel).slice(0, MAX_LINK_LABEL_CHARS);
    result.push({ label, url: cleaned });
  }

  const includeMap = options?.includeMapUrlAsLink ?? true;
  if (includeMap && typeof mapUrl === "string" && result.length < MAX_PUBLIC_LINKS) {
    const trimmedMap = mapUrl.trim();
    if (trimmedMap && !isPrivateGmailLink(trimmedMap)) {
      const cleanedMap = parseMapUrl(trimmedMap);
      if (cleanedMap && !isPrivateGmailLink(cleanedMap) && !seen.has(cleanedMap)) {
        seen.add(cleanedMap);
        const label = (providerLabel(cleanedMap) ?? "Map").slice(0, MAX_LINK_LABEL_CHARS);
        result.push({ label, url: cleanedMap });
      }
    }
  }

  return result;
}

const CATEGORY_SECTIONS: ReadonlyArray<{ type: IdeaType; heading: string }> = [
  { type: "lodging", heading: "Stays" },
  { type: "meal", heading: "Food & drink" },
  { type: "activity", heading: "Activities" },
  { type: "transport", heading: "Getting around" },
  { type: "other", heading: "Other" },
];

export function normalizePlaceTitle(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/g, " ");
}

function formatPlaceEntry(title: string, location: string | null, links: readonly PublicLink[]): string[] {
  const cleanTitle = cleanSingleLine(title);
  const cleanLocation = location ? cleanSingleLine(location) : "";
  const lines = [cleanLocation ? `- **${cleanTitle}** — ${cleanLocation}` : `- **${cleanTitle}**`];
  for (const link of links) {
    const safeLabel = link.label.replace(/[\[\]]/g, "");
    lines.push(`  - [${safeLabel}](${link.url})`);
  }
  return lines;
}

/**
 * DASH-9: Formats a clean, shareable Markdown/plain-text recommendation sheet for a trip.
 * Strictly excludes flights, dates/times, planned/paid prices, booking statuses/due dates,
 * confirmation references, private notes, and Gmail links (`mail.google.com`).
 */
export function formatCleanRecommendations(
  trip: Pick<TripSummaryDTO, "title" | "destination">,
  items: readonly PlanItemDTO[],
  ideas: readonly TripIdeaDTO[],
): string {
  const tripTitle = cleanSingleLine(trip.title);
  const destination = cleanSingleLine(trip.destination);
  const lines: string[] = [`# ${tripTitle} — Recommendations`];
  if (destination) {
    lines.push(`Destination: ${destination}`);
  }

  const seenByCategory = new Map<IdeaType, Set<string>>();
  const allSeenTitles = new Set<string>();
  const grouped = new Map<IdeaType, string[][]>();
  for (const { type } of CATEGORY_SECTIONS) {
    seenByCategory.set(type, new Set());
    grouped.set(type, []);
  }

  for (const item of items) {
    if (item.type === "flight") continue;
    const normTitle = normalizePlaceTitle(item.title);
    if (!normTitle) continue;
    const catSeen = seenByCategory.get(item.type)!;
    if (catSeen.has(normTitle)) continue;
    catSeen.add(normTitle);
    allSeenTitles.add(normTitle);

    const publicLinks = sanitizePublicLinks(item.links, item.mapUrl, { includeMapUrlAsLink: true });
    grouped.get(item.type)!.push(formatPlaceEntry(item.title, item.location, publicLinks));
  }

  let hasAnySection = false;
  for (const { type, heading } of CATEGORY_SECTIONS) {
    const entries = grouped.get(type)!;
    if (entries.length === 0) continue;
    hasAnySection = true;
    lines.push("", `## ${heading}`);
    for (const entryLines of entries) {
      lines.push(...entryLines);
    }
  }

  const sortedIdeas = ideas
    .map((idea, index) => ({ idea, index }))
    .sort((a, b) => b.idea.starCount - a.idea.starCount || a.index - b.index)
    .map((entry) => entry.idea);

  const ideaEntries: string[][] = [];
  const seenIdeaTitles = new Set<string>();
  for (const idea of sortedIdeas) {
    const normTitle = normalizePlaceTitle(idea.title);
    if (!normTitle || allSeenTitles.has(normTitle) || seenIdeaTitles.has(normTitle)) continue;
    seenIdeaTitles.add(normTitle);

    const publicLinks = sanitizePublicLinks(idea.links, null, { includeMapUrlAsLink: false });
    ideaEntries.push(formatPlaceEntry(idea.title, idea.location, publicLinks));
  }

  if (ideaEntries.length > 0) {
    hasAnySection = true;
    lines.push("", "## More ideas");
    for (const entryLines of ideaEntries) {
      lines.push(...entryLines);
    }
  }

  if (!hasAnySection) {
    lines.push("", "No places saved yet.");
  }

  return `${lines.join("\n")}\n`;
}
