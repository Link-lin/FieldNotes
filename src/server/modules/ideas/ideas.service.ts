import "server-only";
import type { Kysely } from "kysely";
import { requireTripEditor } from "@/server/auth/access";
import type { Actor } from "@/server/auth/actor";
import type { DB } from "@/server/core/db/schema";
import { HttpError, invalid, notFound } from "@/server/core/http/errors";
import type { Later } from "@/server/core/later";
import { itemDto } from "@/server/modules/items/items.mapper";
import * as itemsRepo from "@/server/modules/items/items.repository";
import { scheduleErrors, toValues } from "@/server/modules/items/items.rules";
import { ITEM_CAP } from "@/server/modules/items/items.service";
import { autoPin, wantsAutoPin } from "@/server/modules/places/auto-pin.service";
import { bumpTripVersion } from "@/server/modules/trips/trips.repository";
import type { UsageEvent } from "@/server/modules/usage/usage.rules";
import { countUsage } from "@/server/modules/usage/usage.service";
import type { IdeaStarResultDTO, PlanItemDTO, TripIdeaDTO } from "@/shared/dto";
import { firstPinnableMapUrl } from "@/shared/map-links";
import { trimAmount } from "@/shared/money";
import {
  itemInputSchema,
  toFieldErrors,
  type IdeaCreateInput,
  type IdeaPatchInput,
  type IdeaPromoteInput,
} from "@/shared/schemas";
import { dateInZone } from "@/shared/time";
import { ideaDto } from "./ideas.mapper";
import * as repo from "./ideas.repository";

/** IDEA-1: maximum candidate ideas per trip. */
export const MAX_TRIP_IDEAS = 100;

/** IDEA-1, IDEA-2: add a candidate idea under the trip lock, enforcing MAX_TRIP_IDEAS and bumping trips.version. */
export async function createIdea(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  input: IdeaCreateInput,
): Promise<TripIdeaDTO> {
  return db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    const existingCount = await repo.countIdeas(tx, trip.id);
    if (existingCount >= MAX_TRIP_IDEAS) {
      throw invalid([
        {
          path: "",
          code: "ideas_cap",
          message: `A trip can have at most ${MAX_TRIP_IDEAS} saved ideas.`,
        },
      ]);
    }
    const row = await repo.insertIdea(tx, trip.id, {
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
}

/** IDEA-2: edit an existing idea scoped to tripId and bump trips.version. */
export async function updateIdea(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  ideaId: string,
  patch: IdeaPatchInput,
): Promise<TripIdeaDTO> {
  return db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    const row = await repo.updateIdeaRow(tx, trip.id, ideaId, {
      ...(patch.type !== undefined ? { type: patch.type } : {}),
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.location !== undefined ? { location: patch.location } : {}),
      ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
      ...(patch.links !== undefined ? { links: JSON.stringify(patch.links) } : {}),
      ...(patch.estimatedPrice !== undefined
        ? {
            estimated_amount: patch.estimatedPrice?.amount ?? null,
            estimated_currency: patch.estimatedPrice?.currency ?? null,
          }
        : {}),
    });
    if (!row) throw notFound();
    const stats = await repo.getIdeaStarStats(tx, trip.id, row.id, actor.userId);
    await bumpTripVersion(tx, trip.id);
    return ideaDto({ ...row, ...stats });
  });
}

/** IDEA-4: toggle or set a trip editor/owner's star on a saved idea under the trip lock. */
export async function toggleIdeaStar(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  ideaId: string,
  desired?: boolean,
): Promise<IdeaStarResultDTO> {
  return db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    const idea = await repo.loadIdeaForUpdate(tx, trip.id, ideaId);
    const before = await repo.getIdeaStarStats(tx, trip.id, idea.id, actor.userId);
    const target = desired ?? !before.starred_by_me;
    let changed = false;
    if (target && !before.starred_by_me) {
      changed = await repo.insertIdeaStar(tx, idea.id, actor.userId);
    } else if (!target && before.starred_by_me) {
      changed = await repo.deleteIdeaStar(tx, idea.id, actor.userId);
    }
    if (changed) {
      await bumpTripVersion(tx, trip.id);
    }
    const after = changed ? await repo.getIdeaStarStats(tx, trip.id, idea.id, actor.userId) : before;
    return {
      ideaId: idea.id,
      starCount: after.star_count,
      starredByMe: after.starred_by_me,
    };
  });
}

/** IDEA-2: remove an idea scoped to tripId and bump trips.version. */
export async function deleteIdea(db: Kysely<DB>, actor: Actor, tripId: string, ideaId: string): Promise<void> {
  await db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    const deleted = await repo.deleteIdeaRow(tx, trip.id, ideaId);
    if (!deleted) throw notFound();
    await bumpTripVersion(tx, trip.id);
  });
}

/**
 * IDEA-2: atomically promote a saved idea into a live `plan_items` row under the trip lock,
 * delete the idea, bump `trips.version`, and trigger non-blocking `MAP-2` auto-pin after commit.
 */
export async function promoteIdea(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  ideaId: string,
  input: IdeaPromoteInput = {},
  now = new Date(),
  later?: Later,
): Promise<{ item: PlanItemDTO; deletedIdeaId: string }> {
  const result = await db.transaction().execute(async (tx) => {
    const { trip } = await requireTripEditor(tx, actor, tripId, true);
    const idea = await repo.loadIdeaForUpdate(tx, trip.id, ideaId);

    await itemsRepo.purgeExpired(tx, trip.id);
    if ((await itemsRepo.liveCount(tx, trip.id)) >= ITEM_CAP) {
      throw new HttpError(409, "item_cap", `A trip can have at most ${ITEM_CAP} events.`);
    }

    const localDate = input.localDate ?? null;
    const localTime = localDate ? (input.localTime ?? null) : null;
    const links = idea.links ?? [];
    const candidate = {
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
          ? {
              amount: trimAmount(idea.estimated_amount),
              currency: idea.estimated_currency,
              label: "estimate" as const,
            }
          : null,
      paidPrice: null,
      confirmationRef: null,
      localDate,
      localTime,
      timeZone: null,
      timeDisambiguation: null,
      durationMinutes: input.durationMinutes ?? null,
    };

    const parsed = itemInputSchema.safeParse(candidate);
    if (!parsed.success) throw invalid(toFieldErrors(parsed.error));
    const errs = scheduleErrors(parsed.data, trip.time_zone);
    if (errs.length) throw invalid(errs);
    const values = toValues(parsed.data, null);
    if ("path" in values) throw invalid([values]);
    if (parsed.data.plannedPrice) {
      values.price_source = idea.source === "ai" ? "ai" : "owner";
    }

    const row = await itemsRepo.insertItem(tx, trip.id, idea.source, values);
    await repo.deleteIdeaRow(tx, trip.id, idea.id);
    await bumpTripVersion(tx, trip.id);

    const today = dateInZone(trip.time_zone, now.getTime());
    return { item: itemDto(row, trip.time_zone, today), deletedIdeaId: idea.id, ideaSource: idea.source };
  });

  const usage: UsageEvent[] = [{ name: result.ideaSource === "ai" ? "ai_item_created" : "manual_item_created" }];
  if (result.item.bookingStatus === "booked") usage.push({ name: "item_booked" });
  await countUsage(db, usage);

  if (later && wantsAutoPin(result.item)) {
    later(async () => void (await autoPin(db, tripId, [result.item.id])));
  }

  return { item: result.item, deletedIdeaId: result.deletedIdeaId };
}
