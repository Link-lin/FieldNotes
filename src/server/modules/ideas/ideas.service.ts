import "server-only";
import type { Kysely } from "kysely";
import { requireTripEditor } from "@/server/auth/access";
import type { Actor } from "@/server/auth/actor";
import type { DB, TripIdeaRow } from "@/server/core/db/schema";
import { HttpError, invalid, notFound } from "@/server/core/http/errors";
import type { Later } from "@/server/core/later";
import { itemDto } from "@/server/modules/items/items.mapper";
import * as itemsRepo from "@/server/modules/items/items.repository";
import { scheduleErrors, toValues } from "@/server/modules/items/items.rules";
import { ITEM_CAP, sentBefore } from "@/server/modules/items/items.service";
import { autoPin, wantsAutoPin } from "@/server/modules/places/auto-pin.service";
import { alreadySaved, claimDeviceId } from "@/server/modules/trips/device-ids";
import { bumpTripVersion } from "@/server/modules/trips/trips.repository";
import type { UsageEvent } from "@/server/modules/usage/usage.rules";
import { countUsage } from "@/server/modules/usage/usage.service";
import type { IdeaStarResultDTO, TripIdeaDTO } from "@/shared/dto";
import { firstPinnableMapUrl } from "@/shared/map-links";
import { trimAmount } from "@/shared/money";
import * as schemas from "@/shared/schemas";
import { dateInZone } from "@/shared/time";
import { ideaDto } from "./ideas.mapper";
import * as repo from "./ideas.repository";

type Db = Kysely<DB>;
export const MAX_TRIP_IDEAS = 100;

export function buildPromoteIdeaCandidate(idea: TripIdeaRow, input: schemas.IdeaPromoteInput = {}) {
  const [localDate, links] = [input.localDate ?? null, idea.links ?? []];
  return {
    type: idea.type,
    title: idea.title,
    location: idea.location,
    notes: idea.notes,
    links,
    mapUrl: firstPinnableMapUrl(links),
    bookingStatus: input.bookingStatus ?? "not_required",
    bookingDueDate: null,
    plannedPrice:
      idea.estimated_amount !== null && idea.estimated_currency
        ? { amount: trimAmount(idea.estimated_amount), currency: idea.estimated_currency, label: "estimate" as const }
        : null,
    paidPrice: null,
    confirmationRef: null,
    localDate,
    localTime: localDate ? (input.localTime ?? null) : null,
    timeZone: null,
    timeDisambiguation: null,
    durationMinutes: input.durationMinutes ?? null,
  };
}

export const createIdea = (
  db: Db,
  actor: Actor,
  tripId: string,
  input: schemas.IdeaCreateInput & { id?: string },
): Promise<TripIdeaDTO> =>
  db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    if (input.id && (await claimDeviceId(tx, trip.id, "idea", input.id))) {
      const sent = await repo.loadOptionalIdeaForUpdate(tx, trip.id, input.id);
      if (!sent) throw alreadySaved();
      return ideaDto({ ...sent, ...(await repo.getIdeaStarStats(tx, trip.id, sent.id, actor.userId)) });
    }
    if ((await repo.countIdeas(tx, trip.id)) >= MAX_TRIP_IDEAS)
      throw invalid([
        { path: "", code: "ideas_cap", message: `A trip can have at most ${MAX_TRIP_IDEAS} saved ideas.` },
      ]);
    const row = await repo.insertIdea(tx, trip.id, {
      ...(input.id && { id: input.id }),
      type: input.type,
      title: input.title,
      location: input.location,
      notes: input.notes,
      links: input.links,
      estimated_amount: input.estimatedPrice?.amount ?? null,
      estimated_currency: input.estimatedPrice?.currency ?? null,
      source: "manual",
    });
    await bumpTripVersion(tx, trip.id);
    return ideaDto(row);
  });

export const updateIdea = (
  db: Db,
  actor: Actor,
  tripId: string,
  ideaId: string,
  p: schemas.IdeaPatchInput,
): Promise<TripIdeaDTO> =>
  db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    const cols: Record<string, unknown> = {};
    for (const k of ["type", "title", "location", "notes"] as const) if (p[k] !== undefined) cols[k] = p[k];
    if (p.links !== undefined) cols.links = JSON.stringify(p.links);
    if (p.estimatedPrice !== undefined)
      Object.assign(cols, {
        estimated_amount: p.estimatedPrice?.amount ?? null,
        estimated_currency: p.estimatedPrice?.currency ?? null,
      });
    const row = await repo.updateIdeaRow(tx, trip.id, ideaId, cols);
    if (!row) throw notFound();
    const stats = await repo.getIdeaStarStats(tx, trip.id, row.id, actor.userId);
    await bumpTripVersion(tx, trip.id);
    return ideaDto({ ...row, ...stats });
  });

export const toggleIdeaStar = (
  db: Db,
  actor: Actor,
  tripId: string,
  ideaId: string,
  desired?: boolean,
): Promise<IdeaStarResultDTO> =>
  db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    const idea = await repo.loadIdeaForUpdate(tx, trip.id, ideaId);
    const before = await repo.getIdeaStarStats(tx, trip.id, idea.id, actor.userId);
    const target = desired ?? !before.starred_by_me;
    const changed =
      target && !before.starred_by_me
        ? await repo.insertIdeaStar(tx, idea.id, actor.userId)
        : !target && before.starred_by_me
          ? await repo.deleteIdeaStar(tx, idea.id, actor.userId)
          : false;
    if (changed) await bumpTripVersion(tx, trip.id);
    const after = changed ? await repo.getIdeaStarStats(tx, trip.id, idea.id, actor.userId) : before;
    return { ideaId: idea.id, starCount: after.star_count, starredByMe: after.starred_by_me };
  });

export const deleteIdea = (db: Db, actor: Actor, tripId: string, ideaId: string) =>
  db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    if (!(await repo.deleteIdeaRow(tx, trip.id, ideaId))) throw notFound();
    await bumpTripVersion(tx, trip.id);
  });

export async function promoteIdea(
  db: Db,
  actor: Actor,
  tripId: string,
  ideaId: string,
  input: schemas.IdeaPromoteInput & { id?: string } = {},
  now = new Date(),
  later?: Later,
) {
  const res = await db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    // Sent before: the idea is gone, but the event it became is there under the device's id.
    if (input.id && (await claimDeviceId(tx, trip.id, "event", input.id)))
      return { item: await sentBefore(tx, trip, input.id, now), deletedIdeaId: ideaId, ideaSource: null };
    const idea = await repo.loadOptionalIdeaForUpdate(tx, trip.id, ideaId);
    if (!idea) throw new HttpError(404, "not_found", "That idea is no longer in your list.");
    await itemsRepo.purgeExpired(tx, trip.id);
    if ((await itemsRepo.liveCount(tx, trip.id)) >= ITEM_CAP)
      throw new HttpError(409, "item_cap", `A trip can have at most ${ITEM_CAP} events.`);
    const parsed = schemas.itemInputSchema.safeParse(buildPromoteIdeaCandidate(idea, input));
    if (!parsed.success) throw invalid(schemas.toFieldErrors(parsed.error));
    const errs = scheduleErrors(parsed.data, trip.time_zone);
    if (errs.length) throw invalid(errs);
    const values = toValues(parsed.data, null);
    if ("path" in values) throw invalid([values]);
    if (parsed.data.plannedPrice) values.price_source = idea.source === "ai" ? "ai" : "owner";
    const row = await itemsRepo.insertItem(tx, trip.id, idea.source, values, input.id);
    await repo.deleteIdeaRow(tx, trip.id, idea.id);
    await bumpTripVersion(tx, trip.id);
    return {
      item: itemDto(row, trip.time_zone, dateInZone(trip.time_zone, now.getTime())),
      deletedIdeaId: idea.id,
      ideaSource: idea.source,
    };
  });

  if (res.ideaSource === null) return { item: res.item, deletedIdeaId: res.deletedIdeaId };
  const usage: UsageEvent[] = [{ name: res.ideaSource === "ai" ? "ai_item_created" : "manual_item_created" }];
  if (res.item.bookingStatus === "booked") usage.push({ name: "item_booked" });
  await countUsage(db, usage);
  if (later && wantsAutoPin(res.item)) later(async () => void (await autoPin(db, tripId, [res.item.id])));
  return { item: res.item, deletedIdeaId: res.deletedIdeaId };
}
