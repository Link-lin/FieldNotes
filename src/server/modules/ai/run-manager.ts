import "server-only";
import { randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { requireTripEditor } from "@/server/auth/access";
import type { Actor } from "@/server/auth/actor";
import type { DB, TripAiRunRow } from "@/server/core/db/schema";
import { forbidden, HttpError, notFound } from "@/server/core/http/errors";
import { isUuid } from "@/server/core/http/request";
import { errorTag } from "@/server/core/http/respond";
import type { Later } from "@/server/core/later";
import { bumpTripVersion } from "@/server/modules/trips/trips.repository";
import type { ActiveAiRunDTO, AiStreamEvent, BookingAttachment } from "@/shared/ai-chat";
import * as chatRepo from "./chat.repository";
import { prepareBookingAttachment, runTripChatEngine, validateTripChatTurnStart } from "./chat.service";

/*
 * Detached background AI planner run manager (CHAT-9):
 * - Decouples AI turn execution from any foreground HTTP request `req.signal`
 * - Enforces single-run concurrency per trip via `trip_ai_runs_one_running_per_trip`
 * - Maintains bounded in-memory replay buffers and subscriber fan-out in `globalThis.__fnAiRuns`
 * - Reconciles orphaned/stale DB `running` rows so trips never stay wedged across restarts
 */

export const AI_RUN_MAX_DURATION_MS = 5 * 60_000;
export const AI_RUN_FINISH_CACHE_MS = 15_000;

const MAX_BUFFERED_TOOL_STEPS = 30;
const MAX_BUFFERED_TEXT_CHARS = 20_000;
const MAX_BUFFERED_RECEIPTS = 10;
const MAX_BUFFERED_PROPOSALS = 10;

const INTERRUPTED_ERROR_MESSAGE = "The AI planner run was interrupted. Try again.";
const TIMEOUT_ERROR_MESSAGE = "The AI planner timed out. Try again.";
const GENERIC_ERROR_MESSAGE = "Something went wrong talking to the AI planner. Try again.";

type TerminalAiEvent =
  | Extract<AiStreamEvent, { type: "done" }>
  | Extract<AiStreamEvent, { type: "error" }>
  | Extract<AiStreamEvent, { type: "cancelled" }>;

type Subscriber = {
  userId?: string;
  queue: AiStreamEvent[];
  closed: boolean;
  wake: (() => void) | null;
};

export type ManagedAiRun = {
  id: string;
  tripId: string;
  userId: string;
  controller: AbortController;
  safetyTimer: ReturnType<typeof setTimeout>;
  evictTimer: ReturnType<typeof setTimeout> | null;
  cancelledByUser: boolean;
  timedOut: boolean;
  toolSteps: Array<Extract<AiStreamEvent, { type: "tool_status" }>>;
  accumulatedText: string;
  receipts: Array<Extract<AiStreamEvent, { type: "direct_change" }>>;
  proposals: Array<Extract<AiStreamEvent, { type: "proposal" }>>;
  gmailExpired: Extract<AiStreamEvent, { type: "gmail_expired" }> | null;
  gmailUsed: boolean;
  terminalEvent: TerminalAiEvent | null;
  subscribers: Set<Subscriber>;
};

declare global {
  var __fnAiRuns: Map<string, ManagedAiRun> | undefined;
}

function getRunStore(): Map<string, ManagedAiRun> {
  if (!globalThis.__fnAiRuns) {
    globalThis.__fnAiRuns = new Map<string, ManagedAiRun>();
  }
  return globalThis.__fnAiRuns;
}

function iso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

export function toActiveAiRunDto(row: TripAiRunRow, actorUserId: string, role: "owner" | "editor"): ActiveAiRunDTO {
  return {
    id: row.id,
    status: "running",
    currentStep: row.current_step,
    currentDetail: row.current_detail,
    startedAt: iso(row.started_at),
    canStream: !row.gmail_used || row.user_id === actorUserId,
    canCancel: !row.gmail_used || row.user_id === actorUserId || role === "owner",
  };
}

function pushToSubscriber(sub: Subscriber, event: AiStreamEvent): void {
  if (sub.closed) return;
  sub.queue.push(event);
  if (sub.wake) {
    const wake = sub.wake;
    sub.wake = null;
    wake();
  }
}

function closeSubscriber(sub: Subscriber): void {
  if (sub.closed) return;
  sub.closed = true;
  if (sub.wake) {
    const wake = sub.wake;
    sub.wake = null;
    wake();
  }
}

function broadcastEvent(run: ManagedAiRun, event: AiStreamEvent): void {
  for (const sub of run.subscribers) {
    pushToSubscriber(sub, event);
  }
}

function scheduleEviction(run: ManagedAiRun): void {
  if (run.evictTimer) return;
  const store = getRunStore();
  run.evictTimer = setTimeout(() => {
    store.delete(run.id);
  }, AI_RUN_FINISH_CACHE_MS);
  run.evictTimer.unref?.();
}

function finalizeTerminal(run: ManagedAiRun, event: TerminalAiEvent): void {
  if (run.terminalEvent) return;
  run.terminalEvent = event;
  clearTimeout(run.safetyTimer);
  for (const sub of [...run.subscribers]) {
    pushToSubscriber(sub, event);
    closeSubscriber(sub);
    run.subscribers.delete(sub);
  }
  scheduleEviction(run);
}

function liveActiveRunIds(tripId?: string): string[] {
  const ids: string[] = [];
  for (const run of getRunStore().values()) {
    if (run.terminalEvent !== null) continue;
    if (tripId && run.tripId !== tripId) continue;
    ids.push(run.id);
  }
  return ids;
}

function isPgUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && (err as { code?: unknown }).code === "23505";
}

/**
 * Reconciles any `trip_ai_runs` row still marked `'running'` when no live in-memory runner exists
 * (e.g. after a server restart) or when its `updated_at` timestamp is older than 5 minutes.
 * Bumps `trips.version` for reconciled trips so open clients refresh cleanly.
 * Returns `true` if one or more orphaned runs were reconciled.
 */
export async function reconcileOrphanedAiRuns(db: Kysely<DB>, tripId?: string): Promise<boolean> {
  const cutoffMs = Date.now() - AI_RUN_MAX_DURATION_MS;
  let check = db.selectFrom("trip_ai_runs").select(["id", "trip_id", "updated_at"]).where("status", "=", "running");
  if (tripId) check = check.where("trip_id", "=", tripId);
  const runningRows = await check.execute();
  if (runningRows.length === 0) return false;

  const store = getRunStore();
  const hasOrphan = runningRows.some((row) => {
    const live = store.get(row.id);
    if (!live || live.terminalEvent !== null) return true;
    return new Date(row.updated_at).getTime() < cutoffMs;
  });
  if (!hasOrphan) return false;

  const reconciledRunIds = await db.transaction().execute(async (tx) => {
    const activeIds = liveActiveRunIds(tripId);
    const cutoff = new Date(Date.now() - AI_RUN_MAX_DURATION_MS);
    let q = tx
      .updateTable("trip_ai_runs")
      .set({
        status: "failed",
        error_message: INTERRUPTED_ERROR_MESSAGE,
        updated_at: sql`now()`,
        finished_at: sql`now()`,
      })
      .where("status", "=", "running");
    if (tripId) q = q.where("trip_id", "=", tripId);
    if (activeIds.length > 0) {
      q = q.where((eb) => eb.or([eb("id", "not in", activeIds), eb("updated_at", "<", cutoff)]));
    }
    const updated = await q.returning(["id", "trip_id"]).execute();
    const tripIds = [...new Set(updated.map((r) => r.trip_id))];
    for (const tid of tripIds) {
      await bumpTripVersion(tx, tid);
    }
    return updated.map((r) => r.id);
  });

  for (const runId of reconciledRunIds) {
    const live = store.get(runId);
    if (live && live.terminalEvent === null) {
      live.timedOut = true;
      live.controller.abort();
      finalizeTerminal(live, {
        type: "error",
        code: "ai_interrupted",
        message: INTERRUPTED_ERROR_MESSAGE,
      });
    }
  }

  return reconciledRunIds.length > 0;
}

/** Loads the active `running` AI run DTO for a trip (editors/owners only). */
export async function getActiveAiRunForTrip(
  db: Kysely<DB>,
  tripId: string,
  actorUserId: string,
  role: "owner" | "editor",
): Promise<ActiveAiRunDTO | null> {
  const row = await db
    .selectFrom("trip_ai_runs")
    .selectAll()
    .where("trip_id", "=", tripId)
    .where("status", "=", "running")
    .executeTakeFirst();
  if (!row) return null;
  return toActiveAiRunDto(row, actorUserId, role);
}

/**
 * Batch-reconciles and returns the subset of `tripIds` that currently have a live running AI turn.
 * Single batch query in the normal case (zero N+1).
 */
export async function getRunningTripIdsForDashboard(
  db: Kysely<DB>,
  tripIds: string[],
): Promise<{ runningTripIds: Set<string>; reconciled: boolean }> {
  if (tripIds.length === 0) return { runningTripIds: new Set(), reconciled: false };
  const rows = await db
    .selectFrom("trip_ai_runs")
    .select(["id", "trip_id", "updated_at"])
    .where("trip_id", "in", tripIds)
    .where("status", "=", "running")
    .execute();
  if (rows.length === 0) return { runningTripIds: new Set(), reconciled: false };

  const store = getRunStore();
  const cutoffMs = Date.now() - AI_RUN_MAX_DURATION_MS;
  const staleTripIds = new Set<string>();
  const liveTripIds = new Set<string>();

  for (const row of rows) {
    const live = store.get(row.id);
    const stale = !live || live.terminalEvent !== null || new Date(row.updated_at).getTime() < cutoffMs;
    if (stale) {
      staleTripIds.add(row.trip_id);
    } else {
      liveTripIds.add(row.trip_id);
    }
  }

  let reconciled = false;
  for (const tid of staleTripIds) {
    if (await reconcileOrphanedAiRuns(db, tid)) reconciled = true;
  }

  return { runningTripIds: liveTripIds, reconciled };
}

async function markRunFailed(
  db: Kysely<DB>,
  run: ManagedAiRun,
  errorMessage: string,
  event: Extract<AiStreamEvent, { type: "error" }>,
): Promise<void> {
  if (run.terminalEvent) return;
  await db.transaction().execute(async (tx) => {
    const updated = await tx
      .updateTable("trip_ai_runs")
      .set({
        status: "failed",
        error_message: errorMessage.slice(0, 500),
        updated_at: sql`now()`,
        finished_at: sql`now()`,
      })
      .where("id", "=", run.id)
      .where("status", "=", "running")
      .returning("id")
      .executeTakeFirst();
    if (updated) {
      await bumpTripVersion(tx, run.tripId);
    }
  });
  finalizeTerminal(run, event);
}

async function markRunCancelled(db: Kysely<DB>, run: ManagedAiRun): Promise<void> {
  if (run.terminalEvent) return;
  const cancelled = await db.transaction().execute(async (tx) => {
    const updated = await tx
      .updateTable("trip_ai_runs")
      .set({
        status: "cancelled",
        updated_at: sql`now()`,
        finished_at: sql`now()`,
      })
      .where("id", "=", run.id)
      .where("status", "=", "running")
      .returning("id")
      .executeTakeFirst();
    if (!updated) return false;
    await bumpTripVersion(tx, run.tripId);
    return true;
  });
  if (cancelled) {
    finalizeTerminal(run, { type: "cancelled", runId: run.id });
  }
}

async function pumpRun(db: Kysely<DB>, run: ManagedAiRun, engine: AsyncGenerator<AiStreamEvent>): Promise<void> {
  let terminalHandled = false;
  try {
    for await (const event of engine) {
      if (run.controller.signal.aborted || run.cancelledByUser) {
        break;
      }

      if (event.type === "tool_status") {
        if (run.toolSteps.length >= MAX_BUFFERED_TOOL_STEPS) {
          run.toolSteps.shift();
        }
        run.toolSteps.push(event);
        const usesGmail = event.step === "searching_gmail" || event.step === "reading_email";
        const becameGmail = usesGmail && !run.gmailUsed;
        if (becameGmail) {
          run.gmailUsed = true;
        }
        await db
          .updateTable("trip_ai_runs")
          .set({
            current_step: event.step,
            current_detail: event.detail,
            ...(usesGmail ? { gmail_used: true } : {}),
            updated_at: sql`now()`,
          })
          .where("id", "=", run.id)
          .where("status", "=", "running")
          .execute();
        if (becameGmail) {
          for (const sub of [...run.subscribers]) {
            if (sub.userId && sub.userId !== run.userId) {
              pushToSubscriber(sub, {
                type: "error",
                code: "forbidden",
                message: "This run is scanning private Gmail data.",
              });
              closeSubscriber(sub);
              run.subscribers.delete(sub);
            }
          }
        }
        broadcastEvent(run, event);
      } else if (event.type === "token") {
        if (run.accumulatedText.length < MAX_BUFFERED_TEXT_CHARS) {
          run.accumulatedText = (run.accumulatedText + event.text).slice(0, MAX_BUFFERED_TEXT_CHARS);
        }
        broadcastEvent(run, event);
      } else if (event.type === "direct_change") {
        if (run.receipts.length < MAX_BUFFERED_RECEIPTS) {
          run.receipts.push(event);
        }
        broadcastEvent(run, event);
      } else if (event.type === "proposal") {
        if (run.proposals.length < MAX_BUFFERED_PROPOSALS) {
          run.proposals.push(event);
        }
        broadcastEvent(run, event);
      } else if (event.type === "gmail_expired") {
        run.gmailExpired = event;
        broadcastEvent(run, event);
      } else if (event.type === "done") {
        terminalHandled = true;
        const assistantId = "id" in event.message ? event.message.id : null;
        const completed = await db.transaction().execute(async (tx) => {
          const updated = await tx
            .updateTable("trip_ai_runs")
            .set({
              status: "completed",
              assistant_message_id: assistantId,
              updated_at: sql`now()`,
              finished_at: sql`now()`,
            })
            .where("id", "=", run.id)
            .where("status", "=", "running")
            .returning("id")
            .executeTakeFirst();
          if (!updated) return false;
          await bumpTripVersion(tx, run.tripId);
          return true;
        });
        if (completed) {
          finalizeTerminal(run, event);
        } else {
          finalizeTerminal(run, { type: "cancelled", runId: run.id });
        }
        return;
      } else if (event.type === "error") {
        terminalHandled = true;
        await markRunFailed(db, run, event.message, event);
        return;
      }
    }

    if (!terminalHandled) {
      if (run.cancelledByUser || (!run.timedOut && run.controller.signal.aborted)) {
        await markRunCancelled(db, run);
      } else if (run.timedOut) {
        await markRunFailed(db, run, TIMEOUT_ERROR_MESSAGE, {
          type: "error",
          code: "ai_timeout",
          message: TIMEOUT_ERROR_MESSAGE,
        });
      } else {
        await markRunFailed(db, run, GENERIC_ERROR_MESSAGE, {
          type: "error",
          code: "ai_error",
          message: GENERIC_ERROR_MESSAGE,
        });
      }
    }
  } catch (err) {
    if (run.cancelledByUser) {
      await markRunCancelled(db, run);
    } else if (run.timedOut) {
      await markRunFailed(db, run, TIMEOUT_ERROR_MESSAGE, {
        type: "error",
        code: "ai_timeout",
        message: TIMEOUT_ERROR_MESSAGE,
      });
    } else {
      console.error(`[ai-run] ${errorTag(err)}`);
      await markRunFailed(db, run, GENERIC_ERROR_MESSAGE, {
        type: "error",
        code: "ai_error",
        message: GENERIC_ERROR_MESSAGE,
      });
    }
  } finally {
    clearTimeout(run.safetyTimer);
    try {
      await engine.return?.(undefined);
    } catch {
      // Ignore generator cleanup errors.
    }
  }
}

/**
 * Starts a detached background AI planner run for a trip (`POST /api/trips/[tripId]/chat`).
 * Persists the user message and `trip_ai_runs` row atomically (rolling back cleanly on `23505` conflict -> `409`),
 * and launches the engine with a dedicated server-side `AbortController` independent of `req.signal`.
 */
export async function startBackgroundTripChatTurn(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  rawMessage: string,
  later?: Later,
  now = new Date(),
  bookingAttachment?: BookingAttachment,
): Promise<{ runId: string }> {
  const config = await validateTripChatTurnStart(db, actor, tripId);
  await reconcileOrphanedAiRuns(db, tripId);

  const prepared = bookingAttachment ? prepareBookingAttachment(rawMessage, bookingAttachment) : null;
  const persistedMessage = prepared ? prepared.persistedUserMessage : rawMessage;

  const runId = randomUUID();
  const controller = new AbortController();
  const store = getRunStore();

  const run: ManagedAiRun = {
    id: runId,
    tripId,
    userId: actor.userId,
    controller,
    safetyTimer: setTimeout(() => {
      run.timedOut = true;
      controller.abort();
    }, AI_RUN_MAX_DURATION_MS),
    evictTimer: null,
    cancelledByUser: false,
    timedOut: false,
    toolSteps: [],
    accumulatedText: "",
    receipts: [],
    proposals: [],
    gmailExpired: null,
    gmailUsed: Boolean(prepared),
    terminalEvent: null,
    subscribers: new Set(),
  };
  run.safetyTimer.unref?.();

  // Register before transaction commit so concurrent reconcilers never treat the new row as orphaned.
  store.set(runId, run);

  let userCreatedAt: Date | string;
  try {
    const inserted = await db.transaction().execute(async (tx) => {
      await requireTripEditor(tx, actor, tripId);
      const userRow = await chatRepo.insertMessage(tx, {
        tripId,
        userId: actor.userId,
        role: "user",
        content: persistedMessage,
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
      return userRow;
    });
    userCreatedAt = inserted.created_at;
  } catch (err) {
    clearTimeout(run.safetyTimer);
    store.delete(runId);
    if (isPgUniqueViolation(err)) {
      throw new HttpError(409, "ai_run_in_progress", "The AI planner is already working on this trip.");
    }
    throw err;
  }

  const engine = runTripChatEngine({
    db,
    actor,
    tripId,
    userMessageCreatedAt: userCreatedAt,
    config,
    signal: controller.signal,
    later,
    ...(prepared
      ? {
          transientUserMessageOverride: prepared.transientPromptText,
          uploadEvidence: prepared.uploadEvidence,
        }
      : {}),
  });

  void pumpRun(db, run, engine);

  return { runId };
}

/**
 * Subscribes to a live (or recently finished within 15s) background AI run.
 * Immediately replays `run_started`, buffered `tool_status` steps, accumulated text, receipts, proposals,
 * and `gmail_expired`, then streams live events until completion or `subscriberSignal` abort.
 * Client abort ONLY detaches this subscriber — it NEVER aborts the server-side run.
 */
export function subscribeToAiRun(
  runId: string,
  subscriberSignal?: AbortSignal,
  subscriberUserId?: string,
): AsyncIterable<AiStreamEvent> {
  async function* iterate(): AsyncGenerator<AiStreamEvent> {
    const run = getRunStore().get(runId);
    if (!run) return;
    if (subscriberSignal?.aborted) return;
    if (run.gmailUsed && subscriberUserId && run.userId !== subscriberUserId) return;

    // Snapshot buffered state and register live subscriber atomically before any `yield` or `await`.
    const bufferedTools = [...run.toolSteps];
    const bufferedText = run.accumulatedText;
    const bufferedReceipts = [...run.receipts];
    const bufferedProposals = [...run.proposals];
    const bufferedGmailExpired = run.gmailExpired;
    const terminal = run.terminalEvent;

    const sub: Subscriber = {
      userId: subscriberUserId,
      queue: [],
      closed: terminal !== null,
      wake: null,
    };

    const onAbort = () => {
      closeSubscriber(sub);
      run.subscribers.delete(sub);
    };

    if (!terminal) {
      run.subscribers.add(sub);
      subscriberSignal?.addEventListener("abort", onAbort, { once: true });
    }

    try {
      yield { type: "run_started", runId: run.id };

      for (const step of bufferedTools) {
        if (subscriberSignal?.aborted) return;
        yield step;
      }
      if (bufferedText.length > 0) {
        if (subscriberSignal?.aborted) return;
        yield { type: "token", text: bufferedText };
      }
      for (const receipt of bufferedReceipts) {
        if (subscriberSignal?.aborted) return;
        yield receipt;
      }
      for (const proposal of bufferedProposals) {
        if (subscriberSignal?.aborted) return;
        yield proposal;
      }
      if (bufferedGmailExpired) {
        if (subscriberSignal?.aborted) return;
        yield bufferedGmailExpired;
      }

      if (terminal) {
        if (subscriberSignal?.aborted) return;
        yield terminal;
        return;
      }

      while (!subscriberSignal?.aborted) {
        while (sub.queue.length > 0) {
          if (subscriberSignal?.aborted) return;
          const next = sub.queue.shift()!;
          yield next;
        }
        if (sub.closed) break;
        await new Promise<void>((resolve) => {
          if (sub.queue.length > 0 || sub.closed || subscriberSignal?.aborted) {
            resolve();
            return;
          }
          sub.wake = resolve;
        });
      }
    } finally {
      subscriberSignal?.removeEventListener("abort", onAbort);
      closeSubscriber(sub);
      run.subscribers.delete(sub);
    }
  }

  return iterate();
}

/**
 * Resolves the run to stream for `GET /api/trips/[tripId]/chat/stream`.
 * Enforces `requireTripEditor` (403 for viewers, 404 for strangers) and GMAIL creator isolation (403).
 * Returns `null` when no active/streamable run exists (route responds with `204 No Content`).
 */
export async function getStreamableRunForTrip(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  requestedRunId?: string | null,
): Promise<ManagedAiRun | null> {
  await requireTripEditor(db, actor, tripId);
  await reconcileOrphanedAiRuns(db, tripId);

  const store = getRunStore();

  if (requestedRunId) {
    if (!isUuid(requestedRunId)) return null;
    const row = await db
      .selectFrom("trip_ai_runs")
      .select(["id", "user_id", "gmail_used", "status"])
      .where("id", "=", requestedRunId)
      .where("trip_id", "=", tripId)
      .executeTakeFirst();
    if (!row) return null;
    if (row.gmail_used && row.user_id !== actor.userId) {
      throw forbidden();
    }
    const live = store.get(requestedRunId);
    if (!live) return null;
    if (live.gmailUsed && live.userId !== actor.userId) {
      throw forbidden();
    }
    return live;
  }

  const activeRow = await db
    .selectFrom("trip_ai_runs")
    .select(["id", "user_id", "gmail_used"])
    .where("trip_id", "=", tripId)
    .where("status", "=", "running")
    .executeTakeFirst();
  if (!activeRow) return null;
  if (activeRow.gmail_used && activeRow.user_id !== actor.userId) {
    throw forbidden();
  }
  const live = store.get(activeRow.id);
  if (!live) return null;
  if (live.gmailUsed && live.userId !== actor.userId) {
    throw forbidden();
  }
  return live;
}

/**
 * Explicitly cancels a background AI run (`POST /api/trips/[tripId]/chat/runs/[runId]/cancel`).
 * Only the run creator or a trip owner may cancel a Gmail-using run (`403` otherwise).
 */
export async function cancelAiRun(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  runId: string,
): Promise<{ cancelled: boolean; runId: string }> {
  const access = await requireTripEditor(db, actor, tripId);
  if (!isUuid(runId)) throw notFound();

  const row = await db
    .selectFrom("trip_ai_runs")
    .selectAll()
    .where("id", "=", runId)
    .where("trip_id", "=", tripId)
    .executeTakeFirst();
  if (!row) throw notFound();

  const role = access.role === "owner" ? "owner" : "editor";
  if (row.gmail_used && row.user_id !== actor.userId && role !== "owner") {
    throw forbidden();
  }

  const live = getRunStore().get(runId);

  if (row.status === "cancelled") {
    return { cancelled: true, runId };
  }
  if (row.status !== "running") {
    return { cancelled: false, runId };
  }

  const transitioned = await db.transaction().execute(async (tx) => {
    const updated = await tx
      .updateTable("trip_ai_runs")
      .set({
        status: "cancelled",
        updated_at: sql`now()`,
        finished_at: sql`now()`,
      })
      .where("id", "=", runId)
      .where("trip_id", "=", tripId)
      .where("status", "=", "running")
      .returning("id")
      .executeTakeFirst();
    if (!updated) return false;
    await bumpTripVersion(tx, tripId);
    return true;
  });

  if (!transitioned) {
    return { cancelled: false, runId };
  }

  if (live) {
    live.cancelledByUser = true;
    live.controller.abort();
    finalizeTerminal(live, { type: "cancelled", runId });
  }

  return { cancelled: true, runId };
}

/**
 * Aborts any live in-memory run for `tripId` (used by `clearTripChat` and `deleteTrip`).
 */
export function abortLiveRunsForTrip(tripId: string, cancelledByUser = true): void {
  for (const run of getRunStore().values()) {
    if (run.tripId !== tripId) continue;
    if (run.terminalEvent !== null) continue;
    if (cancelledByUser) run.cancelledByUser = true;
    run.controller.abort();
    if (cancelledByUser) {
      finalizeTerminal(run, { type: "cancelled", runId: run.id });
    }
  }
}
