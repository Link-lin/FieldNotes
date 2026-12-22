import "server-only";
import type { Tx } from "@/server/core/db/client";
import { HttpError } from "@/server/core/http/errors";

export type DeviceKind = "event" | "idea" | "expense";

/** It arrived before and has been deleted since: the device's change is saved, there is just nothing to show. */
export const alreadySaved = () => new HttpError(410, "already_saved", "This was already saved, and deleted since.");

/** The same answer whatever holds the id, so it tells nothing about what that is. */
const taken = () => new HttpError(409, "id_taken", "That couldn't be saved. Try adding it again.");

/**
 * Claims an id a device chose for something it is creating; true when this is a repeat of a create already done.
 * The row makes two requests for one id wait for each other, and survives what it names.
 */
export async function claimDeviceId(tx: Tx, tripId: string, kind: DeviceKind, id: string): Promise<boolean> {
  const claimed = await tx
    .insertInto("device_ids")
    .values({ id, trip_id: tripId, kind })
    .onConflict((oc) => oc.column("id").doNothing())
    .returning("id")
    .executeTakeFirst();
  if (claimed) {
    // An id the server gave out is not the device's to use either.
    const used = await tx
      .selectFrom("plan_items")
      .select("id")
      .where("id", "=", id)
      .union(tx.selectFrom("trip_ideas").select("id").where("id", "=", id))
      .union(tx.selectFrom("trip_expenses").select("id").where("id", "=", id))
      .executeTakeFirst();
    if (used) throw taken();
    return false;
  }
  const held = await tx.selectFrom("device_ids").select(["trip_id", "kind"]).where("id", "=", id).executeTakeFirst();
  if (held?.trip_id !== tripId || held.kind !== kind) throw taken();
  return true;
}
