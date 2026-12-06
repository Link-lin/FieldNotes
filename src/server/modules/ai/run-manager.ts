import "server-only";
import type { Kysely } from "kysely";
import { requireTripEditor } from "@/server/auth/access";
import type { Actor } from "@/server/auth/actor";
import type { DB, TripAiRunRow } from "@/server/core/db/schema";
import type { Later } from "@/server/core/later";
import { bumpTripVersion } from "@/server/modules/trips/trips.repository";
import type { ActiveAiRunDTO, AiUiContext, BookingAttachment } from "@/shared/ai-chat";
import * as chatRepo from "./chat.repository";
import { prepareBookingAttachment, runTripChatEngine, validateTripChatTurnStart } from "./chat.service";
import * as core from "./run-core";

export { AI_RUN_FINISH_CACHE_MS, AI_RUN_MAX_DURATION_MS } from "./run-core";
export type ManagedAiRun = core.ManagedRunBase;
declare global {
  var __fnAiRuns: Map<string, ManagedAiRun> | undefined;
}

const reg = core.createRunRegistry("__fnAiRuns", "trip_ai_runs", "trip_id");

export const toActiveAiRunDto = (row: TripAiRunRow, actorUserId: string, role: "owner" | "editor"): ActiveAiRunDTO =>
  core.buildActiveRunDto(row, {
    canStream: !row.gmail_used || row.user_id === actorUserId,
    canCancel: !row.gmail_used || row.user_id === actorUserId || role === "owner",
  });

export const reconcileOrphanedAiRuns = (db: Kysely<DB>, tripId?: string): Promise<boolean> =>
  reg.reconcile(db, tripId, async (tx, updated) => {
    for (const tid of new Set(updated.map((r) => r.trip_id!))) await bumpTripVersion(tx, tid);
  });

export async function getActiveAiRunForTrip(
  db: Kysely<DB>,
  tripId: string,
  actorUserId: string,
  role: "owner" | "editor",
) {
  const row = await db
    .selectFrom("trip_ai_runs")
    .selectAll()
    .where("trip_id", "=", tripId)
    .where("status", "=", "running")
    .executeTakeFirst();
  return row ? toActiveAiRunDto(row, actorUserId, role) : null;
}

export async function getRunningTripIdsForDashboard(db: Kysely<DB>, tripIds: string[]) {
  if (!tripIds.length) return { runningTripIds: new Set<string>(), reconciled: false };
  const rows = await db
    .selectFrom("trip_ai_runs")
    .select(["id", "trip_id", "updated_at"])
    .where("trip_id", "in", tripIds)
    .where("status", "=", "running")
    .execute();
  if (!rows.length) return { runningTripIds: new Set<string>(), reconciled: false };
  const cutoffMs = Date.now() - core.AI_RUN_MAX_DURATION_MS;
  const [staleTripIds, liveTripIds] = [new Set<string>(), new Set<string>()];
  for (const r of rows) (reg.isStale(r.id, r.updated_at, cutoffMs) ? staleTripIds : liveTripIds).add(r.trip_id);
  let reconciled = false;
  for (const tid of staleTripIds) if (await reconcileOrphanedAiRuns(db, tid)) reconciled = true;
  return { runningTripIds: liveTripIds, reconciled };
}

export async function startBackgroundTripChatTurn(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  rawMessage: string,
  later?: Later,
  now = new Date(),
  bookingAttachment?: BookingAttachment,
  uiContext?: AiUiContext,
): Promise<{ runId: string }> {
  const config = await validateTripChatTurnStart(db, actor, tripId);
  await reconcileOrphanedAiRuns(db, tripId);
  const prepared = bookingAttachment ? prepareBookingAttachment(rawMessage, bookingAttachment) : null;
  return reg.launch({
    db,
    userId: actor.userId,
    scopeId: tripId,
    gmailUsed: Boolean(prepared),
    conflictMessage: "The AI planner is already working on this trip.",
    logTag: "ai-run",
    persistStart: (runId) =>
      db.transaction().execute(async (tx) => {
        await requireTripEditor(tx, actor, tripId);
        const content = prepared ? prepared.persistedUserMessage : rawMessage;
        const userRow = await chatRepo.insertMessage(tx, {
          tripId,
          userId: actor.userId,
          role: "user",
          content,
          createdAt: now,
        });
        await tx
          .insertInto("trip_ai_runs")
          .values({
            id: runId,
            trip_id: tripId,
            user_id: actor.userId,
            user_message_id: userRow.id,
            status: "running",
            gmail_used: Boolean(prepared),
            started_at: now,
            updated_at: now,
          })
          .execute();
        await bumpTripVersion(tx, tripId);
        return userRow.created_at;
      }),
    startEngine: (run, userMessageCreatedAt) =>
      runTripChatEngine({
        db,
        actor,
        tripId,
        userMessageCreatedAt,
        config,
        signal: run.controller.signal,
        later,
        ...(uiContext ? { uiContext } : {}),
        ...core.attachOpts(prepared),
      }),
    onFinishTx: (tx, run) => bumpTripVersion(tx, run.scopeId),
  });
}

export const subscribeToAiRun = reg.subscribe;

export async function getStreamableRunForTrip(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  requestedRunId?: string | null,
) {
  await requireTripEditor(db, actor, tripId);
  await reconcileOrphanedAiRuns(db, tripId);
  return reg.resolveStreamRun(db, tripId, requestedRunId, { privateToUserId: actor.userId });
}

export async function cancelAiRun(db: Kysely<DB>, actor: Actor, tripId: string, runId: string) {
  const access = await requireTripEditor(db, actor, tripId);
  return reg.cancel(db, runId, tripId, {
    ...(access.role !== "owner" ? { forbidOtherGmailUserId: actor.userId } : {}),
    onCancelledTx: (tx) => bumpTripVersion(tx, tripId),
  });
}

export const cancelTripRunsTx = reg.cancelScopeTx;
export const abortLiveRunsForTrip = reg.abortScope;
