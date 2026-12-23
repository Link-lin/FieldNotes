import "server-only";
import { createHash } from "node:crypto";
import type { Kysely } from "kysely";
import type { DB } from "@/server/core/db/schema";
import { errorTag } from "@/server/core/http/respond";
import { TtlLruCache } from "@/server/core/lru";
import { itemDto } from "@/server/modules/items/items.mapper";
import * as itemsRepo from "@/server/modules/items/items.repository";
import { bumpTripVersion } from "@/server/modules/trips/trips.repository";
import type { PlanItemDTO } from "@/shared/dto";
import { haversineKm, openStreetMapPointUrl } from "@/shared/map-links";
import { hoursPlace, listedDates, type OpeningHoursDTO } from "@/shared/opening-hours";
import { addDays, dateInZone } from "@/shared/time";
import { namedRows, type GeocodeRow } from "./geocode.rules";
import { askGeoapify, automaticLookupGate, placeLookupConfigured } from "./geocode.service";
import { listedDays } from "./hours.rules";

const DAY_MS = 24 * 3_600_000;
/** An answer older than this is asked for again; one older than `KEPT_MS` is removed. */
const [FRESH_MS, KEPT_MS, FAILED_TTL_MS] = [30 * DAY_MS, 90 * DAY_MS, 30 * 60_000];
/** How near the event's pin the listed place has to be. */
const NEAR_KM = 0.3;

const failed = new TtlLruCache<string, true>({ maxSize: 5_000, globalKey: "__fnHoursFailed" });
const asking = new Map<string, Promise<void>>();

/** Forgets which lookups failed; for tests. */
export const clearFailedHoursForTests = () => failed.clear();

type Place = NonNullable<ReturnType<typeof hoursPlace>>;
export type Answer = { hours: string | null; osmUrl: string | null; countryCode: string | null; state: string | null };
const NOTHING: Answer = { hours: null, osmUrl: null, countryCode: null, state: null };

const fingerprintOf = (place: Pick<Place, "key">) => createHash("sha256").update(place.key).digest("hex");

/** The events whose hours still matter, with the place each would be looked up as. */
const upcoming = (items: readonly PlanItemDTO[], today: string) => {
  const since = addDays(today, -1);
  return items.flatMap((item) => {
    const place = item.localDate && item.localDate >= since ? hoursPlace(item) : null;
    return place ? [{ item, place, fingerprint: fingerprintOf(place) }] : [];
  });
};

async function rowsOf(db: Kysely<DB>, fingerprints: string[], now: Date) {
  if (!fingerprints.length) return new Map<string, never>();
  const rows = await db
    .selectFrom("place_hours")
    .selectAll()
    .where("fingerprint", "in", [...new Set(fingerprints)])
    .where("checked_at", ">", new Date(now.getTime() - KEPT_MS))
    .execute();
  return new Map(rows.map((row) => [row.fingerprint, row]));
}

/** Keeps an answer for a place, and drops the ones nobody has asked about in a long time. */
export async function saveHours(db: Kysely<DB>, place: Pick<Place, "key">, answer: Answer, now = new Date()) {
  const values = {
    hours: answer.hours,
    osm_url: answer.osmUrl,
    country_code: answer.countryCode,
    state: answer.state,
    checked_at: now,
  };
  await db
    .insertInto("place_hours")
    .values({ fingerprint: fingerprintOf(place), ...values })
    .onConflict((c) => c.column("fingerprint").doUpdateSet(values))
    .execute();
  await db
    .deleteFrom("place_hours")
    .where("checked_at", "<=", new Date(now.getTime() - KEPT_MS))
    .execute();
}

/** PLAN-13: what the trip page carries of the listed hours. Only reads: a viewer's page looks nothing up. */
export async function listingsFor(
  db: Kysely<DB>,
  items: readonly PlanItemDTO[],
  trip: { startDate: string; endDate: string },
  today: string,
  now = new Date(),
): Promise<OpeningHoursDTO> {
  if (!placeLookupConfigured()) return {};
  const events = upcoming(items, today);
  const rows = await rowsOf(
    db,
    events.map((e) => e.fingerprint),
    now,
  );
  const dates = listedDates(trip, today);
  return Object.fromEntries(
    events.flatMap(({ item, place, fingerprint }) => {
      const row = rows.get(fingerprint);
      if (!row?.hours || !row.osm_url) return [];
      // An event can be dated outside the trip, or further ahead than the days carried for every place.
      const own = dates.includes(item.localDate!) ? [] : [addDays(item.localDate!, -1), item.localDate!];
      const days = listedDays({ hours: row.hours, countryCode: row.country_code, state: row.state }, [
        ...dates,
        ...own,
      ]);
      return Object.keys(days).length ? [[item.id, { place: place.key, url: row.osm_url, days }]] : [];
    }),
  );
}

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);
const listOf = (data: unknown, key: "results" | "features"): object[] => {
  const list = data && typeof data === "object" ? (data as Record<string, unknown>)[key] : null;
  if (!Array.isArray(list)) throw new Error("place_lookup_invalid");
  return list.filter((entry): entry is object => !!entry && typeof entry === "object");
};

const OSM_TYPES: Record<string, string> = { n: "node", w: "way", r: "relation" };

type Properties = Record<string, unknown>;

/** A station, a platform or a metro entrance. */
const isStop = (found: Properties | undefined) =>
  Array.isArray(found?.categories) && found.categories.some((c) => String(c).startsWith("public_transport"));

function answerOf(found: Properties | undefined, at: { latitude: number; longitude: number }): Answer {
  const hours = text(found?.opening_hours);
  if (!hours) return NOTHING;
  const raw = (found!.datasource as { raw?: Properties } | undefined)?.raw;
  const type = OSM_TYPES[String(raw?.osm_type)];
  return {
    hours,
    osmUrl:
      type && typeof raw?.osm_id === "number"
        ? `https://www.openstreetmap.org/${type}/${raw.osm_id}`
        : openStreetMapPointUrl(at.latitude, at.longitude),
    countryCode: text(found!.country_code),
    state: text(found!.state),
  };
}

/** Asks Geoapify for the place of this name by this pin, then for its details. Only those two leave the app. */
async function findHours(place: Place, pace: () => Promise<void>): Promise<Answer> {
  const ask = async (path: string, params: Record<string, string>, key: "results" | "features") => {
    const url = new URL(path, "https://api.geoapify.com");
    url.search = new URLSearchParams({ ...params, apiKey: process.env.GEOAPIFY_API_KEY!.trim() }).toString();
    await pace();
    return listOf(await askGeoapify(url, AbortSignal.timeout(15_000)), key);
  };

  const filter = `circle:${place.longitude},${place.latitude},${NEAR_KM * 1000}`;
  const rows = await ask("/v1/geocode/search", { text: place.name, filter, limit: "5", format: "json" }, "results");
  const away = (at: { latitude: number; longitude: number }) =>
    haversineKm([place.latitude, place.longitude], [at.latitude, at.longitude]);
  const near = namedRows(rows as GeocodeRow[], place.name, "")
    .filter((m) => m.wholeName && away(m.candidate) <= NEAR_KM)
    .sort((a, b) => Number(b.exactName) - Number(a.exactName) || away(a.candidate) - away(b.candidate));
  const match = near[0];
  // "Duke's" could be the restaurant or the barber: only the name itself, or the one name that has it, will do.
  if (!match || (!match.exactName && near.some((m) => m.name !== match.name))) return NOTHING;

  // A station often has the name of the sight beside it, and is meant only when nothing else there has it.
  let stop: Answer | null = null;
  for (const { row, candidate } of near.filter((m) => m.exactName === match.exactName)) {
    const id = text((row as { place_id?: unknown }).place_id);
    if (!id) return NOTHING;
    const [feature] = await ask("/v2/place-details", { id }, "features");
    const found = (feature as { properties?: Properties } | undefined)?.properties;
    const answer = answerOf(found, candidate);
    if (!isStop(found)) return answer;
    stop ??= answer;
  }
  return stop ?? NOTHING;
}

/** The events whose place has no fresh answer and did not fail a moment ago. */
export async function hoursDue(db: Kysely<DB>, items: readonly PlanItemDTO[], today: string, now = new Date()) {
  const events = upcoming(items, today);
  const rows = await rowsOf(
    db,
    events.map((e) => e.fingerprint),
    now,
  );
  return events.flatMap((event) => {
    const row = rows.get(event.fingerprint);
    const fresh = row && now.getTime() - row.checked_at.getTime() < FRESH_MS;
    return fresh || failed.has(event.fingerprint, now.getTime()) ? [] : [{ ...event, had: row?.hours ?? null }];
  });
}

/** Looks up what is due among these events, after commit, and lets open pages know of anything new. */
export async function lookUpHours(db: Kysely<DB>, tripId: string, itemIds: string[], now = new Date()) {
  if (!itemIds.length || !placeLookupConfigured()) return;
  try {
    const trip = await db.selectFrom("trips").select("time_zone").where("id", "=", tripId).executeTakeFirst();
    if (!trip) return;
    const today = dateInZone(trip.time_zone, now.getTime());
    const rows = await itemsRepo.liveItems(db, tripId);
    const items = rows.filter((r) => itemIds.includes(r.id)).map((r) => itemDto(r, trip.time_zone, today));
    const due = await hoursDue(db, items, today, now);
    for (const [fingerprint, { place, had }] of new Map(due.map((d) => [d.fingerprint, d]))) {
      let lookup = asking.get(fingerprint);
      if (!lookup) {
        lookup = (async () => {
          // Another call may have answered it since it was found due.
          const row = (await rowsOf(db, [fingerprint], now)).get(fingerprint);
          if (row && now.getTime() - row.checked_at.getTime() < FRESH_MS) return;
          try {
            await saveHours(db, place, await findHours(place, () => automaticLookupGate.wait()), now);
          } catch (err) {
            // Nothing is kept, so it is asked again another time.
            failed.set(fingerprint, true, FAILED_TTL_MS, now.getTime());
            console.error(`[place-hours] ${errorTag(err)}`);
          }
        })().finally(() => asking.delete(fingerprint));
        asking.set(fingerprint, lookup);
      }
      await lookup;
      // Whoever asked, each trip that waited tells its own open pages.
      const answered = (await rowsOf(db, [fingerprint], now)).get(fingerprint)?.hours ?? null;
      if (answered !== had) await db.transaction().execute((tx) => bumpTripVersion(tx, tripId));
    }
  } catch (err) {
    console.error(`[place-hours] ${errorTag(err)}`);
  }
}
