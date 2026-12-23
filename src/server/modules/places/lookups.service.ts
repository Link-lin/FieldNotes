import "server-only";
import type { Kysely } from "kysely";
import type { Actor } from "@/server/auth/actor";
import { requireTripEditor } from "@/server/auth/access";
import type { DB } from "@/server/core/db/schema";
import type { Later } from "@/server/core/later";
import { itemDto } from "@/server/modules/items/items.mapper";
import * as itemsRepo from "@/server/modules/items/items.repository";
import type { PlanItemDTO } from "@/shared/dto";
import { hoursPlace } from "@/shared/opening-hours";
import { dateInZone } from "@/shared/time";
import { autoPin, duePins, wantsAutoPin } from "./auto-pin.service";
import { findPlaceCandidates, placeLookupConfigured } from "./geocode.service";
import { hoursDue, lookUpHours } from "./hours.service";

const MAX_HOURS_PER_CALL = 50;

/** Whether there is anything to look up for an event: a pin for its place name, or its place's listed hours. */
export const wantsLookup = (item: PlanItemDTO) => wantsAutoPin(item) || hoursPlace(item) !== null;

/** MAP-2 and PLAN-13, after commit: pins clear matches, then reads the hours of what is pinned. */
export async function lookUpPlaces(db: Kysely<DB>, tripId: string, itemIds: string[], find = findPlaceCandidates) {
  await autoPin(db, tripId, itemIds, find);
  await lookUpHours(db, tripId, itemIds);
}

/** For an editor who opens a trip: queues what was never looked up, or too long ago. */
export async function queueTripLookups(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  laterFn: Later,
  find = findPlaceCandidates,
  now = new Date(),
) {
  const { trip } = await requireTripEditor(db, actor, tripId);
  if (!placeLookupConfigured()) return { queued: 0 };
  const today = dateInZone(trip.time_zone, now.getTime());
  const items = (await itemsRepo.liveItems(db, tripId)).map((row) => itemDto(row, trip.time_zone, today));
  const hours = (await hoursDue(db, items, today, now)).slice(0, MAX_HOURS_PER_CALL).map((due) => due.item.id);
  const ids = [...new Set([...(await duePins(db, trip)), ...hours])];
  if (ids.length) laterFn(() => lookUpPlaces(db, tripId, ids, find));
  return { queued: ids.length };
}
