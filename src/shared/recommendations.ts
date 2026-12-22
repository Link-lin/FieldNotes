import type { IdeaType, PlanItemDTO, TripIdeaDTO, TripSummaryDTO } from "./dto";
import { parseMapUrl, providerLabel } from "./map-links";
import { isInPlan } from "./outcome";

const [MAX_PUBLIC_LINKS, MAX_LINK_LABEL_CHARS] = [20, 80];
export type PublicLink = { label: string; url: string };

export function isPrivateGmailLink(url: string): boolean {
  if (typeof url !== "string" || !url.trim()) return false;
  try {
    const host = new URL(url.trim()).hostname.toLowerCase().replace(/\.+$/, "");
    return host === "mail.google.com" || host.endsWith(".mail.google.com");
  } catch {
    return false;
  }
}

const cleanLine = (value: string) => value.replace(/[\r\n\u0000-\u001F\u007F]+/g, " ").trim();
export const normalizePlaceTitle = (title: string) => title.trim().toLowerCase().replace(/\s+/g, " ");

export function sanitizePublicLinks(
  links: ReadonlyArray<{ label: string; url: string }>,
  mapUrl?: string | null,
  options?: { includeMapUrlAsLink?: boolean },
): PublicLink[] {
  const [result, seen] = [[] as PublicLink[], new Set<string>()];
  const pushValid = (rawUrl: string, rawLabel: string) => {
    const trimmed = rawUrl.trim();
    if (result.length >= MAX_PUBLIC_LINKS || !trimmed || isPrivateGmailLink(trimmed)) return;
    const cleaned = parseMapUrl(trimmed);
    if (!cleaned || isPrivateGmailLink(cleaned) || seen.has(cleaned)) return;
    seen.add(cleaned);
    result.push({
      label: (cleanLine(rawLabel) || providerLabel(cleaned) || "Map").slice(0, MAX_LINK_LABEL_CHARS),
      url: cleaned,
    });
  };
  for (const e of links)
    if (e && typeof e.url === "string") pushValid(e.url, typeof e.label === "string" ? e.label : "");
  if ((options?.includeMapUrlAsLink ?? true) && typeof mapUrl === "string") pushValid(mapUrl, "");
  return result;
}

const CATEGORY_SECTIONS: ReadonlyArray<{ type: IdeaType; heading: string }> = [
  { type: "lodging", heading: "Stays" },
  { type: "meal", heading: "Food & drink" },
  { type: "activity", heading: "Activities" },
  { type: "transport", heading: "Getting around" },
  { type: "other", heading: "Other" },
];

const formatEntry = (title: string, location: string | null, links: readonly PublicLink[]) => {
  const [t, loc] = [cleanLine(title), location ? cleanLine(location) : ""];
  return [
    loc ? `- **${t}** — ${loc}` : `- **${t}**`,
    ...links.map((l) => `  - [${l.label.replace(/[\[\]]/g, "")}](${l.url})`),
  ];
};

export function formatCleanRecommendations(
  trip: Pick<TripSummaryDTO, "title" | "destination">,
  items: readonly PlanItemDTO[],
  ideas: readonly TripIdeaDTO[],
): string {
  const [tripTitle, destination] = [cleanLine(trip.title), cleanLine(trip.destination)];
  const lines = [`# ${tripTitle} — Recommendations`, ...(destination ? [`Destination: ${destination}`] : [])];
  const seenByCat = new Map<IdeaType, Set<string>>(CATEGORY_SECTIONS.map((c) => [c.type, new Set()]));
  const grouped = new Map<IdeaType, string[][]>(CATEGORY_SECTIONS.map((c) => [c.type, []]));
  const allSeen = new Set<string>();

  for (const item of items.filter(isInPlan)) {
    if (item.type === "flight") continue;
    const norm = normalizePlaceTitle(item.title);
    if (!norm || seenByCat.get(item.type)!.has(norm)) continue;
    seenByCat.get(item.type)!.add(norm);
    allSeen.add(norm);
    grouped
      .get(item.type)!
      .push(
        formatEntry(
          item.title,
          item.location,
          sanitizePublicLinks(item.links, item.mapUrl, { includeMapUrlAsLink: true }),
        ),
      );
  }

  let hasSection = false;
  for (const { type, heading } of CATEGORY_SECTIONS) {
    const entries = grouped.get(type)!;
    if (!entries.length) continue;
    hasSection = true;
    lines.push("", `## ${heading}`, ...entries.flat());
  }

  const seenIdeas = new Set<string>();
  const ideaEntries = ideas
    .map((idea, index) => ({ idea, index }))
    .sort((a, b) => b.idea.starCount - a.idea.starCount || a.index - b.index)
    .flatMap(({ idea }) => {
      const norm = normalizePlaceTitle(idea.title);
      if (!norm || allSeen.has(norm) || seenIdeas.has(norm)) return [];
      seenIdeas.add(norm);
      return [
        formatEntry(idea.title, idea.location, sanitizePublicLinks(idea.links, null, { includeMapUrlAsLink: false })),
      ];
    });
  if (ideaEntries.length) {
    hasSection = true;
    lines.push("", "## More ideas", ...ideaEntries.flat());
  }
  if (!hasSection) lines.push("", "No places saved yet.");
  return `${lines.join("\n")}\n`;
}
