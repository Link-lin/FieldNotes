import "server-only";
import { cache } from "react";
import { createHash } from "node:crypto";
import type { Kysely } from "kysely";
import { getDb } from "@/server/core/db/client";
import type { DB } from "@/server/core/db/schema";
import type { Actor } from "@/server/auth/actor";
import {
  findRunningDraftAiRun,
  findUserTripDraft,
  hasMeaningfulDraftContent,
  parsePersistedDraft,
} from "@/server/modules/ai/draft.repository";
import { reconcileOrphanedDraftRuns } from "@/server/modules/ai/draft-run-manager";
import { getRunningTripIdsForDashboard } from "@/server/modules/ai/run-manager";
import { compareItems, itemDto } from "@/server/modules/items/items.mapper";
import { liveItems, openBookingItems } from "@/server/modules/items/items.repository";
import { recentCurrencies, recordedSpendingByYear } from "@/server/modules/trips/budget.repository";
import { tripSummary } from "@/server/modules/trips/trips.mapper";
import { visibleTripRoles, visibleTrips } from "@/server/modules/trips/trips.repository";
import type {
  ActiveNewTripDraftSummaryDTO,
  BookingTaskDTO,
  DashboardDTO,
  DashboardStatusDTO,
  Role,
} from "@/shared/dto";
import { canEdit } from "@/shared/roles";
import { dateInZone, dueState } from "@/shared/time";
import { selectStatusTrip } from "@/shared/trip-status";

const byDue = (a: BookingTaskDTO, b: BookingTaskDTO) =>
  (a.dueDate ?? "9999") < (b.dueDate ?? "9999") ? -1 : (a.dueDate ?? "9999") > (b.dueDate ?? "9999") ? 1 : 0;

type VisibleTrip = Awaited<ReturnType<typeof visibleTrips>>[number];

// Your own trips (the creator, while allowlisted) are owner trips; the rest take the role of your grant.
const accessOf = (
  actor: Actor,
  r: Pick<VisibleTrip, "owner_user_id" | "member_role">,
): { role: Role; primaryOwner: boolean } =>
  r.owner_user_id === actor.userId && actor.isOwner
    ? { role: "owner", primaryOwner: true }
    : { role: r.member_role ?? "viewer", primaryOwner: false };

/** Lightweight owned vs. shared trip counts for PrivateLayout and Settings without running full dashboard queries. */
export async function getTripRoleCounts(
  db: Kysely<DB>,
  actor: Actor,
): Promise<{ ownedCount: number; sharedCount: number }> {
  const rows = await visibleTripRoles(db, actor);
  let ownedCount = 0;
  let sharedCount = 0;
  for (const r of rows) {
    if (accessOf(actor, r).role === "owner") ownedCount += 1;
    else sharedCount += 1;
  }
  return { ownedCount, sharedCount };
}

export const tripRoleCountsForPage = cache((actor: Actor) => getTripRoleCounts(getDb(), actor));
export const dashboardForPage = cache((actor: Actor) => getDashboard(getDb(), actor));

const iso = (v: Date | string) => (v instanceof Date ? v : new Date(v)).toISOString();

async function loadDraftDashboardInfo(
  db: Kysely<DB>,
  actor: Actor,
): Promise<{ summary: ActiveNewTripDraftSummaryDTO | null; stamp: string }> {
  if (!actor.isOwner) return { summary: null, stamp: "" };
  await reconcileOrphanedDraftRuns(db, actor.userId);
  const [draftRow, runningRow] = await Promise.all([
    findUserTripDraft(db, actor.userId),
    findRunningDraftAiRun(db, actor.userId),
  ]);
  const parsed = draftRow ? parsePersistedDraft(draftRow.state_json) : null;
  const aiRunning = Boolean(runningRow);
  if (!aiRunning && !hasMeaningfulDraftContent(parsed)) return { summary: null, stamp: "draft:none" };
  const updatedAt = iso(draftRow?.updated_at ?? runningRow!.updated_at);
  const [itemCount, messageCount] = [parsed?.draftItems.length ?? 0, parsed?.messages.length ?? 0];
  return {
    summary: {
      title: parsed?.title.trim() || null,
      destination: parsed?.destination.trim() || null,
      itemCount,
      messageCount,
      aiRunning,
      updatedAt,
    },
    stamp: `draft:${updatedAt}:${aiRunning ? 1 : 0}:${itemCount}:${messageCount}`,
  };
}

/** Live updates (TRIP-11): changes when a trip appears, goes, changes (its version moves with its events), your role on one does, or your new-trip draft/AI run updates. */
function revisionOf(actor: Actor, rows: VisibleTrip[], draftStamp = ""): string {
  const parts = rows.map((r) => `${r.id}.${r.version}.${accessOf(actor, r).role}`).sort();
  if (draftStamp) parts.push(draftStamp);
  return createHash("sha256").update(parts.join(",")).digest("base64url").slice(0, 22);
}

/** The dashboard's revision, which the open dashboard asks for every few seconds. */
export async function getDashboardRevision(db: Kysely<DB>, actor: Actor): Promise<{ revision: string }> {
  const [rows, draftInfo] = await Promise.all([visibleTrips(db, actor), loadDraftDashboardInfo(db, actor)]);
  return { revision: revisionOf(actor, rows, draftInfo.stamp) };
}

/**
 * DASH-1: every trip the person may see with their role on it, and booking counts for the trips they can
 * edit (BOOK-3, due state in each trip's own zone), plus their recent currencies if they may create trips.
 */
export async function getDashboard(db: Kysely<DB>, actor: Actor, now = new Date()): Promise<DashboardDTO> {
  let rows = await visibleTrips(db, actor);
  const editableIds = rows.filter((r) => canEdit(accessOf(actor, r).role)).map((r) => r.id);
  const { runningTripIds, reconciled } = await getRunningTripIdsForDashboard(db, editableIds);
  if (reconciled) rows = await visibleTrips(db, actor);
  const trips = rows.map((r) => ({
    ...tripSummary(r, accessOf(actor, r), now),
    ...(runningTripIds.has(r.id) ? { aiRunning: true } : {}),
  }));
  const editableById = new Map(rows.filter((r) => canEdit(accessOf(actor, r).role)).map((r) => [r.id, r]));
  const ownerBookingTasks: BookingTaskDTO[] = (await openBookingItems(db, [...editableById.keys()]))
    .map((i) => {
      const trip = editableById.get(i.trip_id)!;
      const today = dateInZone(trip.time_zone, now.getTime());
      return {
        tripId: trip.id,
        tripTitle: trip.title,
        itemId: i.id,
        itemTitle: i.title,
        dueDate: i.booking_due_date,
        state: i.booking_due_date ? dueState(i.booking_due_date, today) : ("no_due_date" as const),
      };
    })
    .sort(byDue);
  let statusTrip: DashboardStatusDTO | null = null;
  const featured = selectStatusTrip(trips);
  if (featured) {
    const today = dateInZone(featured.timeZone, now.getTime());
    const items = (await liveItems(db, featured.id))
      .map((r) => itemDto(r, featured.timeZone, today))
      .sort(compareItems);
    const { id, title, startDate, endDate, timeZone, destination, atlasLocation } = featured;
    statusTrip = {
      tripId: id,
      title,
      today,
      trip: { startDate, endDate, timeZone, destination, atlasLocation },
      items,
    };
  }
  const ownedIds = rows.filter((r) => accessOf(actor, r).role === "owner").map((r) => r.id);
  const [recordedSpending, recent, draftInfo] = await Promise.all([
    recordedSpendingByYear(db, ownedIds),
    actor.isOwner ? recentCurrencies(db, actor.userId) : Promise.resolve([]),
    loadDraftDashboardInfo(db, actor),
  ]);
  return {
    canCreateTrips: actor.isOwner,
    trips,
    ownerBookingTasks,
    statusTrip,
    recordedSpending,
    recentCurrencies: recent,
    ...(actor.isOwner ? { activeNewTripDraft: draftInfo.summary } : {}),
    revision: revisionOf(actor, rows, draftInfo.stamp),
  };
}
