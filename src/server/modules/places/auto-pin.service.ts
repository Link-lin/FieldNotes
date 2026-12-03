import "server-only";
import { sql, type Kysely } from "kysely";
import type { Actor } from "@/server/auth/actor";
import { requireTripEditor } from "@/server/auth/access";
import type { DB } from "@/server/core/db/schema";
import { errorTag } from "@/server/core/http/respond";
import type { Later } from "@/server/core/later";
import { bumpTripVersion } from "@/server/modules/trips/trips.repository";
import type { PlanItemDTO } from "@/shared/dto";
import type { PlaceLookupResult } from "@/shared/places";
import { openStreetMapPointUrl } from "@/shared/map-links";
import { findPlaceCandidates, placeLookupConfigured } from "./geocode.service";

/** Automatic lookups start at most this often, under Geoapify's free-plan rate of five a second. */
const SPACING_MS = 250;
const MAX_ATTEMPTED = 5_000;
const ATTEMPT_TTL_MS = 30 * 60_000;
const MAX_BACKFILL_PER_CALL = 50;

const globalForAutoPin = globalThis as unknown as {
  __fnAutoPinAttempted?: Map<string, number>;
};

function attemptedMap(): Map<string, number> {
  return (globalForAutoPin.__fnAutoPinAttempted ??= new Map());
}

/** Clears the in-memory backfill attempt cache; for tests. */
export function clearAutoPinAttemptedForTests(): void {
  attemptedMap().clear();
}

function wasRecentlyAttempted(key: string, now: number): boolean {
  const map = attemptedMap();
  const expiresAt = map.get(key);
  if (expiresAt === undefined) return false;
  if (now >= expiresAt) {
    map.delete(key);
    return false;
  }
  return true;
}

function recordAttempted(key: string, now: number): void {
  const map = attemptedMap();
  if (map.has(key)) map.delete(key);
  if (map.size >= MAX_ATTEMPTED) {
    for (const [k, exp] of map) {
      if (now >= exp) map.delete(k);
    }
    while (map.size >= MAX_ATTEMPTED) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }
  map.set(key, now + ATTEMPT_TTL_MS);
}

let nextSlot = 0;
async function pace(): Promise<void> {
  const now = Date.now();
  const at = Math.max(now, nextSlot);
  nextSlot = at + SPACING_MS;
  if (at > now) await new Promise((resolve) => setTimeout(resolve, at - now));
}

/** Whether an event gets an automatic pin: it has a place name and no map link yet, and isn't a flight (airports pin those). */
export const wantsAutoPin = (item: Pick<PlanItemDTO, "type" | "location" | "mapUrl">): boolean =>
  item.type !== "flight" && !!item.location?.trim() && !item.mapUrl;

/**
 * MAP-2: looks up these events' place names and pins each one whose lookup finds a single clear match, the match the
 * import preview would choose for the owner. Runs after the response, so nobody waits for it. An event changed in the
 * meantime (renamed, given a map link or deleted) is left alone; a failed lookup leaves it unpinned, and Find place on map
 * still works. Each pin is its own small write, so pins appear one by one on an open page (TRIP-11). Returns how many.
 */
export async function autoPin(
  db: Kysely<DB>,
  tripId: string,
  itemIds: string[],
  find = findPlaceCandidates,
): Promise<number> {
  if (!itemIds.length || !placeLookupConfigured()) return 0;
  try {
    const trip = await db.selectFrom("trips").select(["destination"]).where("id", "=", tripId).executeTakeFirst();
    if (!trip) return 0;
    const rows = await db
      .selectFrom("plan_items")
      .select(["id", "type", "location", "map_url"])
      .where("trip_id", "=", tripId)
      .where("id", "in", itemIds)
      .where("deleted_at", "is", null)
      .execute();
    // One lookup per place name: an AI planner often adds the same place twice.
    const lookups = new Map<string, Promise<PlaceLookupResult | null>>();
    let pinned = 0;
    for (const row of rows) {
      const place = row.location?.trim();
      if (row.type === "flight" || !place || row.map_url) continue;
      if (!lookups.has(place))
        lookups.set(
          place,
          find(place, trip.destination, { pace }).catch(() => null),
        );
      const result = await lookups.get(place)!;
      const match = result && result.suggestedIndex !== null ? result.candidates[result.suggestedIndex] : undefined;
      if (!match) continue;
      const done = await db.transaction().execute(async (tx) => {
        await tx.selectFrom("trips").select("id").where("id", "=", tripId).forUpdate().executeTakeFirst();
        const now = await tx
          .selectFrom("plan_items")
          .select(["location", "map_url"])
          .where("id", "=", row.id)
          .where("deleted_at", "is", null)
          .forUpdate()
          .executeTakeFirst();
        if (!now || now.map_url || now.location?.trim() !== place) return false;
        await tx
          .updateTable("plan_items")
          .set({
            map_url: openStreetMapPointUrl(match.latitude, match.longitude),
            latitude: match.latitude.toFixed(5),
            longitude: match.longitude.toFixed(5),
            pin_source: "lookup",
            version: sql`version + 1`,
            updated_at: sql`now()`,
          })
          .where("id", "=", row.id)
          .execute();
        await bumpTripVersion(tx, tripId);
        return true;
      });
      if (done) pinned += 1;
    }
    return pinned;
  } catch (err) {
    console.error(`[auto-pin] ${errorTag(err)}`);
    return 0;
  }
}

/**
 * Queues one-time background auto-pinning for existing unpinned items on a trip, deduplicating
 * `(tripId, itemId, location, destination)` in a bounded 30-minute process cache so reloads do not
 * re-query unresolved places.
 */
export async function queueTripAutoPinBackfill(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  laterFn: Later,
  find = findPlaceCandidates,
): Promise<{ queued: number }> {
  const { trip } = await requireTripEditor(db, actor, tripId);
  if (!placeLookupConfigured()) return { queued: 0 };

  const rows = await db
    .selectFrom("plan_items")
    .select(["id", "location"])
    .where("trip_id", "=", tripId)
    .where("deleted_at", "is", null)
    .where("type", "<>", "flight")
    .where("location", "is not", null)
    .where("map_url", "is", null)
    .where("latitude", "is", null)
    .orderBy("local_date", "asc")
    .orderBy("created_at", "asc")
    .execute();

  const now = Date.now();
  const dest = trip.destination.trim();
  const candidateIds: string[] = [];

  for (const row of rows) {
    const place = row.location?.trim();
    if (!place) continue;
    const key = `${tripId}:${row.id}:${place}:${dest}`;
    if (wasRecentlyAttempted(key, now)) continue;
    recordAttempted(key, now);
    candidateIds.push(row.id);
    if (candidateIds.length >= MAX_BACKFILL_PER_CALL) break;
  }

  if (candidateIds.length > 0) {
    laterFn(async () => void (await autoPin(db, tripId, candidateIds, find)));
  }
  return { queued: candidateIds.length };
}
