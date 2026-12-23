import { haversineKm } from "@/shared/map-links";
import { placeWords, type PlaceLookupCandidate, type PlaceLookupResult } from "@/shared/places";

export type GeocodeRow = {
  lat?: unknown;
  lon?: unknown;
  formatted?: unknown;
  name?: unknown;
  other_names?: unknown;
  address_line1?: unknown;
  result_type?: unknown;
  city?: unknown;
  suburb?: unknown;
  district?: unknown;
  county?: unknown;
  state?: unknown;
  state_code?: unknown;
  country?: unknown;
  country_code?: unknown;
  postcode?: unknown;
  rank?: { confidence?: unknown };
};

const COUNTRY_ALIASES: Record<string, string> = {
  usa: "us",
  "u s a": "us",
  "united states": "us",
  "united states of america": "us",
  uk: "gb",
  "united kingdom": "gb",
};
const normalized = (v: string) => {
  const t = placeWords(v).join(" ");
  return COUNTRY_ALIASES[t] ?? t;
};

const islandVariants = (n: string) => [n, `${n} island`, `island of ${n}`];
const BIG_ISLAND_ALIASES = new Set([
  "big island",
  "the big island",
  "big island of hawaii",
  "island of hawaii",
  "hawaii island",
]);
const ISLAND_ALIASES: Record<string, readonly string[]> = {
  ...Object.fromEntries([...BIG_ISLAND_ALIASES].map((k) => [k, ["hawaii"]])),
  ...Object.fromEntries(islandVariants("oahu").map((k) => [k, ["oahu", "honolulu"]])),
  ...Object.fromEntries(["maui", "kauai"].flatMap((n) => islandVariants(n).map((k) => [k, [n]]))),
};
const NON_PINNABLE_REGIONS = new Set([...Object.keys(ISLAND_ALIASES), ...["molokai", "lanai"].flatMap(islandVariants)]);
const wordSet = (s: string) => new Set(s.split(" "));
const SUBSET_FEATURE_NOUNS = wordSet(
  "beach falls park lookout trail bay crater valley gardens garden harbor harbour pier center centre point cove reef monument volcano volcanoes observatory summit",
);
const NON_PINNABLE_ADMIN = wordSet("county state country city suburb district postcode street");
const STOP_WORDS = wordSet("the a an of and");
const GENERIC_WORDS = wordSet(
  "national state park beach trail visitor center centre district falls black sand recreation area",
);

const US_STATE_CODES: Record<string, string> = Object.fromEntries(
  "alabama:al,alaska:ak,arizona:az,arkansas:ar,california:ca,colorado:co,connecticut:ct,delaware:de,district of columbia:dc,florida:fl,georgia:ga,hawaii:hi,idaho:id,illinois:il,indiana:in,iowa:ia,kansas:ks,kentucky:ky,louisiana:la,maine:me,maryland:md,massachusetts:ma,michigan:mi,minnesota:mn,mississippi:ms,missouri:mo,montana:mt,nebraska:ne,nevada:nv,new hampshire:nh,new jersey:nj,new mexico:nm,new york:ny,north carolina:nc,north dakota:nd,ohio:oh,oklahoma:ok,oregon:or,pennsylvania:pa,rhode island:ri,south carolina:sc,south dakota:sd,tennessee:tn,texas:tx,utah:ut,vermont:vt,virginia:va,washington:wa,west virginia:wv,wisconsin:wi,wyoming:wy"
    .split(",")
    .map((p) => p.split(":") as [string, string]),
);
const US_STATE_NAMES = Object.fromEntries(Object.entries(US_STATE_CODES).map(([n, c]) => [c, n]));

const text = (v: unknown) => (typeof v === "string" ? v : "");
const split = (v: string) =>
  v
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
const isIslandPart = (part: string) => ISLAND_ALIASES[normalized(part)] !== undefined;
const isMultiple = (v: string) => /\s(?:and|&)\s|[();/+]/i.test(v) || split(v).filter(isIslandPart).length >= 2;

function searchParts(location: string, destination: string): string[] {
  const parts = split(location);
  if (parts.length > 1) return parts;
  const destParts = split(destination);
  const ctx = isMultiple(destination)
    ? destParts
        .slice(-1)
        .filter((p) => !isMultiple(p) && !(destParts.filter(isIslandPart).length >= 2 && isIslandPart(p)))
    : destParts;
  return [...parts, ...ctx.filter((p) => !normalized(location).includes(normalized(p)))];
}

function nameFor(parts: string[]): string {
  let name = parts[0] ?? "";
  for (const part of parts.slice(1)) {
    const [nw, sw] = [placeWords(name), placeWords(part)];
    if (sw.length && nw.length >= sw.length + 2 && nw.slice(-sw.length).join(" ") === sw.join(" "))
      name = name.split(/\s+/).slice(0, -sw.length).join(" ");
  }
  return name;
}

const toHawaiiCounty = (p: string) =>
  /\bbig\s+island\b/i.test(p)
    ? p.replace(/\b(?:the\s+)?big\s+island(?:\s+of\s+hawai[ʻʼ‘’']?i)?\b/gi, "Hawaii County")
    : p;

/** At most three searches; a qualified location is always tried unchanged first. */
export function placeQueries(location: string, destination: string): string[] {
  const parts = searchParts(location.trim(), destination.trim());
  const [name, tail] = [nameFor(parts), parts.slice(1).slice(-2)];
  const compact = tail.filter(
    (p, i) => !tail.slice(i + 1).some((l) => normalized(p.replace(/\bisland\b/gi, "")) === normalized(l)),
  );
  const candidates = [
    parts.join(", "),
    [name, ...parts.slice(1)].join(", "),
    ...(parts.slice(1).some((p) => /\bbig\s+island\b/i.test(p))
      ? [[name, ...parts.slice(1).map(toHawaiiCounty)].join(", "), [name, ...compact.map(toHawaiiCounty)].join(", ")]
      : []),
    [name, ...compact].join(", "),
  ];
  return [...new Set(candidates)].filter(Boolean).slice(0, 3);
}

const containsWords = (haystack: string, needle: string) => {
  const hay = new Set(placeWords(normalized(haystack)));
  return placeWords(normalized(needle)).every((w) => hay.has(w));
};

function matchesRegion(row: GeocodeRow, region: string): boolean {
  const localKeys = ["city", "suburb", "district", "county"] as const;
  const normRegion = normalized(region);
  const aliasNeedles = ISLAND_ALIASES[normRegion];
  if (aliasNeedles) {
    const hay = BIG_ISLAND_ALIASES.has(normRegion) ? text(row.county) : localKeys.map((k) => text(row[k])).join(" ");
    return aliasNeedles.some((n) => containsWords(hay, n));
  }
  const island = /\bisland\b/i.test(region);
  const keys = island
    ? localKeys
    : ([...localKeys, "state", "state_code", "country", "country_code", "postcode"] as const);
  const parts = keys.map((k) => text(row[k]));
  if (!island && (text(row.country_code).toLowerCase() === "us" || normalized(text(row.country)) === "us")) {
    const code = US_STATE_CODES[normalized(text(row.state))];
    const state = US_STATE_NAMES[normalized(text(row.state_code))];
    if (code) parts.push(code);
    if (state) parts.push(state);
  }
  const qualifier = region.replace(/\b(island|county|prefecture|province)\b/gi, "").trim();
  return !!qualifier && containsWords(parts.join(" "), qualifier);
}

const regionsFor = (parts: string[]) =>
  parts
    .slice(1)
    .slice(-2)
    .filter(
      (p) => placeWords(p).length <= 4 && !/^\d+\s+\S/.test(p) && !/\b(resort|hotel|park|trail|district)\b/i.test(p),
    );

/** Reject unrelated fallback results before they ever become selectable pins. */
export function placeMatches(rows: GeocodeRow[], location: string, destination: string): PlaceLookupResult {
  return resultOf(namedRows(rows, location, destination));
}

const NAME_KEY = /^((alt|int|loc|official|short)_)?name(:|$)/;

/** What a place goes by today, the main name first: that one is in English, and the one on its door is among the rest. */
function namesOf(row: GeocodeRow): [string, ...string[]] {
  const others = Object.entries(row.other_names ?? {}).filter(([key]) => NAME_KEY.test(key));
  return [text(row.name) || text(row.address_line1), ...others.flatMap(([, value]) => text(value).split(";"))];
}

/** The rows that could be the named place, best first. */
export function namedRows(rows: GeocodeRow[], location: string, destination: string) {
  const parts = searchParts(location, destination);
  const regions = regionsFor(parts);
  const name = nameFor(parts);
  const nameWordsSet = new Set(placeWords(name));
  const nameWords = placeWords(name).filter((w) => !STOP_WORDS.has(w));
  const distinctive = nameWords.filter((w) => !GENERIC_WORDS.has(w));
  const address = /^\d/.test(name);
  const requestedIslandAlias = NON_PINNABLE_REGIONS.has(normalized(name));

  const ranked = rows
    .flatMap((row) => {
      const [lat, lon] = [row.lat, row.lon];
      if (
        typeof lat !== "number" ||
        typeof lon !== "number" ||
        !Number.isFinite(lat) ||
        !Number.isFinite(lon) ||
        Math.abs(lat) > 90 ||
        Math.abs(lon) > 180 ||
        typeof row.formatted !== "string" ||
        regions.some((r) => !matchesRegion(row, r))
      )
        return [];
      const names: [string, ...string[]] = address ? [row.formatted] : namesOf(row);
      const sameName = names.find((n) => normalized(n) === normalized(name));
      const exactName = sameName !== undefined;
      const returnedName = sameName ?? names[0];
      const returnedWords = new Set(placeWords(returnedName));
      const coverage = nameWords.length ? nameWords.filter((w) => returnedWords.has(w)).length / nameWords.length : 0;
      const distCov = distinctive.length
        ? distinctive.filter((w) => returnedWords.has(w)).length / distinctive.length
        : 0;
      const returnedIsSubset = returnedWords.size > 0 && [...returnedWords].every((w) => nameWordsSet.has(w));
      const hasFeatureNoun = [...returnedWords].some((w) => SUBSET_FEATURE_NOUNS.has(w));
      const subsetAllowed = coverage === 1 || (returnedWords.size >= 2 && hasFeatureNoun);
      const effCoverage =
        !address && distinctive.length > 0 && distCov === 1 && returnedIsSubset && subsetAllowed ? 1 : coverage;
      if (effCoverage < 0.6 || (!address && distinctive.length > 0 && !distinctive.some((w) => returnedWords.has(w))))
        return [];
      const wholeName = effCoverage === 1;
      const confidence =
        typeof row.rank?.confidence === "number" && Number.isFinite(row.rank.confidence)
          ? Math.max(0, Math.min(1, row.rank.confidence))
          : 0;
      const kind = text(row.result_type) || "unknown";
      const precise = address
        ? kind === "building"
        : ["amenity", "building"].includes(kind) ||
          (!NON_PINNABLE_ADMIN.has(kind) &&
            (kind !== "unknown" || (returnedWords.size >= 2 && hasFeatureNoun)) &&
            distinctive.length > 0 &&
            distCov === 1);
      const candidate: PlaceLookupCandidate = {
        label: row.formatted.slice(0, 300),
        latitude: Math.round(lat * 1e5) / 1e5,
        longitude: Math.round(lon * 1e5) / 1e5,
        confidence,
        kind,
      };
      return [
        {
          row,
          candidate,
          name: normalized(names[0]),
          exactName,
          wholeName,
          automatic:
            !requestedIslandAlias &&
            precise &&
            wholeName &&
            (address || distinctive.length > 0) &&
            regions.length > 0 &&
            confidence >= (address ? 0.95 : exactName ? 0.5 : 0.75),
          score: effCoverage * 2 + (exactName ? 1 : 0) + (precise ? 0.5 : 0) + confidence,
        },
      ];
    })
    .sort((a, b) => b.score - a.score);
  return ranked;
}

function resultOf(ranked: ReturnType<typeof namedRows>): PlaceLookupResult {
  const dist = (a: PlaceLookupCandidate, b: PlaceLookupCandidate) =>
    haversineKm([a.latitude, a.longitude], [b.latitude, b.longitude]);
  const unique = ranked.filter(
    (m, i) => !ranked.slice(0, i).some((e) => e.name === m.name && dist(e.candidate, m.candidate) < 0.1),
  );
  const best = unique[0];
  const ambiguous =
    best &&
    unique
      .slice(1)
      .some((o) => o.automatic && (!best.exactName || o.exactName) && dist(best.candidate, o.candidate) > 0.5);
  return {
    candidates: unique.slice(0, 3).map((m) => m.candidate),
    suggestedIndex: best?.automatic && !ambiguous ? 0 : null,
  };
}
