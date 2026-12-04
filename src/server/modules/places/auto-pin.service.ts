import "server-only";
import { sql, type Kysely } from "kysely";
import type { Actor } from "@/server/auth/actor";
import { requireTripEditor } from "@/server/auth/access";
import type { DB } from "@/server/core/db/schema";
import { errorTag } from "@/server/core/http/respond";
import type { Later } from "@/server/core/later";
import { createIntervalGate, TtlLruCache } from "@/server/core/lru";
import { bumpTripVersion } from "@/server/modules/trips/trips.repository";
import type { PlanItemDTO } from "@/shared/dto";
import { openStreetMapPointUrl } from "@/shared/map-links";
import type { PlaceLookupResult } from "@/shared/places";
import { findPlaceCandidates, placeLookupConfigured } from "./geocode.service";

const [ATTEMPT_TTL_MS, MAX_BACKFILL_PER_CALL] = [30 * 60_000, 50];
const attemptedCache = new TtlLruCache<string, true>({ maxSize: 5_000, globalKey: "__fnAutoPinAttempted" });
const autoPinGate = createIntervalGate(250);

/** Clears the in-memory backfill attempt cache; for tests. */
export const clearAutoPinAttemptedForTests = () => attemptedCache.clear();

/** Whether an event gets an automatic pin: non-flight with a place name and no map link yet. */
export const wantsAutoPin = (item: Pick<PlanItemDTO, "type" | "location" | "mapUrl">) =>
  item.type !== "flight" && !!item.location?.trim() && !item.mapUrl;

/** MAP-2: looks up place names after commit and pins clear matches under a lock. */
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
    const lookups = new Map<string, Promise<PlaceLookupResult | null>>();
    let pinned = 0;
    for (const row of rows) {
      const place = row.location?.trim();
      if (row.type === "flight" || !place || row.map_url) continue;
      if (!lookups.has(place))
        lookups.set(
          place,
          find(place, trip.destination, { pace: () => autoPinGate.wait() }).catch(() => null),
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

/** Queues one-time background auto-pinning for unpinned non-flight items, deduplicated for 30 min. */
export async function queueTripAutoPinBackfill(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  laterFn: Later,
  find = findPlaceCandidates,
) {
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

  const [now, dest, candidateIds] = [Date.now(), trip.destination.trim(), [] as string[]];
  for (const row of rows) {
    const place = row.location?.trim();
    if (!place) continue;
    const key = `${tripId}:${row.id}:${place}:${dest}`;
    if (attemptedCache.has(key, now)) continue;
    attemptedCache.set(key, true, ATTEMPT_TTL_MS, now);
    candidateIds.push(row.id);
    if (candidateIds.length >= MAX_BACKFILL_PER_CALL) break;
  }
  if (candidateIds.length) laterFn(async () => void (await autoPin(db, tripId, candidateIds, find)));
  return { queued: candidateIds.length };
}
