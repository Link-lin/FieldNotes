import "server-only";
import { randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { requireOwnerAccount } from "@/server/auth/access";
import type { Actor } from "@/server/auth/actor";
import type { DB, DraftAiRunRow } from "@/server/core/db/schema";
import { HttpError, notFound } from "@/server/core/http/errors";
import { isUuid } from "@/server/core/http/request";
import { errorTag } from "@/server/core/http/respond";
import {
  applyProposalOpsToDraftState,
  MAX_INITIAL_ITEMS,
  MAX_INITIAL_MESSAGES,
  type ActiveAiRunDTO,
  type AiStreamEvent,
  type DraftChatRequest,
  type NewTripDraftStateDTO,
  type PersistedNewTripDraft,
} from "@/shared/ai-chat";
import { trimAmount } from "@/shared/money";
import { prepareBookingAttachment, runDraftChatEngine, validateDraftChatTurnStart } from "./chat.service";
import * as draftRepo from "./draft.repository";
import { AI_RUN_FINISH_CACHE_MS, AI_RUN_MAX_DURATION_MS } from "./run-manager";

/*
 * Detached background AI planner run manager & draft persistence for `/trips/new` (CHAT-10):
 * - Persists per-user draft state in `user_trip_drafts`
 * - Decouples draft AI turns from `req.signal` with single-run concurrency per user (`draft_ai_runs_one_running_per_user`)
 * - Maintains bounded in-memory replay buffers and subscriber fan-out in `globalThis.__fnDraftAiRuns`
 * - Reconciles orphaned/stale DB `running` rows across restarts
 */

const MAX_BUFFERED_TOOL_STEPS = 30;
const MAX_BUFFERED_TEXT_CHARS = 20_000;
const MAX_BUFFERED_PROPOSALS = 10;

const INTERRUPTED_ERROR_MESSAGE = "The AI planner run was interrupted. Try again.";
const TIMEOUT_ERROR_MESSAGE = "The AI planner timed out. Try again.";
const GENERIC_ERROR_MESSAGE = "Something went wrong talking to the AI planner. Try again.";

type TerminalAiEvent =
  | Extract<AiStreamEvent, { type: "done" }>
  | Extract<AiStreamEvent, { type: "error" }>
  | Extract<AiStreamEvent, { type: "cancelled" }>;

type Subscriber = {
  queue: AiStreamEvent[];
  closed: boolean;
  wake: (() => void) | null;
};

export type ManagedDraftAiRun = {
  id: string;
  userId: string;
  controller: AbortController;
  safetyTimer: ReturnType<typeof setTimeout>;
  evictTimer: ReturnType<typeof setTimeout> | null;
  cancelledByUser: boolean;
  timedOut: boolean;
  toolSteps: Array<Extract<AiStreamEvent, { type: "tool_status" }>>;
  accumulatedText: string;
  proposals: Array<Extract<AiStreamEvent, { type: "draft_proposal" }>>;
  gmailExpired: Extract<AiStreamEvent, { type: "gmail_expired" }> | null;
  gmailUsed: boolean;
  terminalEvent: TerminalAiEvent | null;
  subscribers: Set<Subscriber>;
};

declare global {
  var __fnDraftAiRuns: Map<string, ManagedDraftAiRun> | undefined;
}

function getDraftRunStore(): Map<string, ManagedDraftAiRun> {
  if (!globalThis.__fnDraftAiRuns) {
    globalThis.__fnDraftAiRuns = new Map<string, ManagedDraftAiRun>();
  }
  return globalThis.__fnDraftAiRuns;
}

function iso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

export function toActiveDraftAiRunDto(row: DraftAiRunRow): ActiveAiRunDTO {
  return {
    id: row.id,
    status: "running",
    currentStep: row.current_step,
    currentDetail: row.current_detail,
    startedAt: iso(row.started_at),
    canStream: true,
    canCancel: true,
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

function broadcastEvent(run: ManagedDraftAiRun, event: AiStreamEvent): void {
  for (const sub of run.subscribers) {
    pushToSubscriber(sub, event);
  }
}

function scheduleEviction(run: ManagedDraftAiRun): void {
  if (run.evictTimer) return;
  const store = getDraftRunStore();
  run.evictTimer = setTimeout(() => {
    store.delete(run.id);
  }, AI_RUN_FINISH_CACHE_MS);
  run.evictTimer.unref?.();
}

function finalizeTerminal(run: ManagedDraftAiRun, event: TerminalAiEvent): void {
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

function liveActiveDraftRunIds(userId?: string): string[] {
  const ids: string[] = [];
  for (const run of getDraftRunStore().values()) {
    if (run.terminalEvent !== null) continue;
    if (userId && run.userId !== userId) continue;
    ids.push(run.id);
  }
  return ids;
}

function isPgUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && (err as { code?: unknown }).code === "23505";
}

function buildInitialDraftSnapshot(
  body: DraftChatRequest,
  existing: PersistedNewTripDraft | null,
): PersistedNewTripDraft {
  const incomingMessages = body.messages.slice(-MAX_INITIAL_MESSAGES);
  if (body.draftSnapshot) {
    return {
      ...body.draftSnapshot,
      messages: incomingMessages,
    };
  }
  const dt = body.draftTrip;
  const fallbackCurrency = existing?.budgetCurrency || "USD";
  return {
    title: dt.title ?? existing?.title ?? "",
    destination: dt.destination ?? existing?.destination ?? "",
    startDate: dt.startDate ?? existing?.startDate ?? "",
    endDate: dt.endDate ?? existing?.endDate ?? "",
    chosenZone: dt.timeZone ?? existing?.chosenZone ?? null,
    zoneTouched: dt.timeZone !== undefined ? true : (existing?.zoneTouched ?? false),
    place: existing?.place ?? null,
    budgetAmount: dt.budget ? trimAmount(dt.budget.amount) : (existing?.budgetAmount ?? ""),
    budgetCurrency: dt.budget?.currency ?? fallbackCurrency,
    touchedFields: existing?.touchedFields ?? [],
    proposedDetails: existing?.proposedDetails ?? null,
    draftItems: body.draftItems.map((d) => ({ clientId: d.opId, item: d.item })),
    messages: incomingMessages,
  };
}

/**
 * Reconciles any `draft_ai_runs` row still marked `'running'` when no live in-memory runner exists
 * or when its `updated_at` timestamp is older than 5 minutes.
 */
export async function reconcileOrphanedDraftRuns(db: Kysely<DB>, userId?: string): Promise<boolean> {
  const cutoffMs = Date.now() - AI_RUN_MAX_DURATION_MS;
  let check = db.selectFrom("draft_ai_runs").select(["id", "user_id", "updated_at"]).where("status", "=", "running");
  if (userId) check = check.where("user_id", "=", userId);
  const runningRows = await check.execute();
  if (runningRows.length === 0) return false;

  const store = getDraftRunStore();
  const hasOrphan = runningRows.some((row) => {
    const live = store.get(row.id);
    if (!live || live.terminalEvent !== null) return true;
    return new Date(row.updated_at).getTime() < cutoffMs;
  });
  if (!hasOrphan) return false;

  const activeIds = liveActiveDraftRunIds(userId);
  const cutoff = new Date(Date.now() - AI_RUN_MAX_DURATION_MS);
  let q = db
    .updateTable("draft_ai_runs")
    .set({
      status: "failed",
      error_message: INTERRUPTED_ERROR_MESSAGE,
      updated_at: sql`now()`,
      finished_at: sql`now()`,
    })
    .where("status", "=", "running");
  if (userId) q = q.where("user_id", "=", userId);
  if (activeIds.length > 0) {
    q = q.where((eb) => eb.or([eb("id", "not in", activeIds), eb("updated_at", "<", cutoff)]));
  }
  const updated = await q.returning(["id"]).execute();

  for (const r of updated) {
    const live = store.get(r.id);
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

  return updated.length > 0;
}

/** `GET /api/ai/draft`: loads the owner's persisted `/trips/new` draft and any active background AI run. */
export async function getNewTripDraftState(db: Kysely<DB>, actor: Actor): Promise<NewTripDraftStateDTO> {
  requireOwnerAccount(actor);
  await reconcileOrphanedDraftRuns(db, actor.userId);
  const [draftRow, runRow] = await Promise.all([
    draftRepo.findUserTripDraft(db, actor.userId),
    draftRepo.findRunningDraftAiRun(db, actor.userId),
  ]);
  return {
    draft: draftRow ? draftRepo.parsePersistedDraft(draftRow.state_json) : null,
    updatedAt: draftRow ? iso(draftRow.updated_at) : null,
    activeRun: runRow ? toActiveDraftAiRunDto(runRow) : null,
  };
}

/**
 * `PUT /api/ai/draft`: saves form/item edits to `user_trip_drafts`.
 * If a `draft_ai_runs` is currently running for this user, preserves server-tracked `messages`
 * and merges any server-staged `draftItems` not present in the incoming snapshot so edits never clobber AI progress.
 */
export async function saveNewTripDraftState(
  db: Kysely<DB>,
  actor: Actor,
  draft: PersistedNewTripDraft,
  now = new Date(),
): Promise<NewTripDraftStateDTO> {
  requireOwnerAccount(actor);
  await reconcileOrphanedDraftRuns(db, actor.userId);

  return db.transaction().execute(async (tx) => {
    const runningRow = await tx
      .selectFrom("draft_ai_runs")
      .selectAll()
      .where("user_id", "=", actor.userId)
      .where("status", "=", "running")
      .forUpdate()
      .executeTakeFirst();

    let toSave = draft;
    if (runningRow) {
      const existingRow = await draftRepo.findUserTripDraftForUpdate(tx, actor.userId);
      const existingDraft = existingRow ? draftRepo.parsePersistedDraft(existingRow.state_json) : null;
      if (existingDraft) {
        const mergedMessages =
          existingDraft.messages.length >= draft.messages.length ? existingDraft.messages : draft.messages;
        const incomingIds = new Set(draft.draftItems.map((d) => d.clientId));
        const mergedItems = [
          ...draft.draftItems,
          ...existingDraft.draftItems.filter((d) => !incomingIds.has(d.clientId)),
        ].slice(0, MAX_INITIAL_ITEMS);
        toSave = {
          ...draft,
          draftItems: mergedItems,
          messages: mergedMessages,
        };
      }
    }

    const saved = await draftRepo.upsertUserTripDraft(tx, {
      userId: actor.userId,
      state: toSave,
      now,
    });
    return {
      draft: draftRepo.parsePersistedDraft(saved.state_json),
      updatedAt: iso(saved.updated_at),
      activeRun: runningRow ? toActiveDraftAiRunDto(runningRow) : null,
    };
  });
}

/**
 * `DELETE /api/ai/draft`: cancels any active draft AI run and deletes the owner's saved `/trips/new` draft.
 */
export async function clearNewTripDraftState(db: Kysely<DB>, actor: Actor): Promise<void> {
  requireOwnerAccount(actor);
  abortLiveDraftRunsForUser(actor.userId, true);
  await db.transaction().execute(async (tx) => {
    await tx
      .updateTable("draft_ai_runs")
      .set({ status: "cancelled", updated_at: sql`now()`, finished_at: sql`now()` })
      .where("user_id", "=", actor.userId)
      .where("status", "=", "running")
      .execute();
    await draftRepo.deleteUserTripDraft(tx, actor.userId);
  });
}

async function markDraftRunFailed(
  db: Kysely<DB>,
  run: ManagedDraftAiRun,
  errorMessage: string,
  event: Extract<AiStreamEvent, { type: "error" }>,
): Promise<void> {
  if (run.terminalEvent) return;
  await db
    .updateTable("draft_ai_runs")
    .set({
      status: "failed",
      error_message: errorMessage.slice(0, 500),
      updated_at: sql`now()`,
      finished_at: sql`now()`,
    })
    .where("id", "=", run.id)
    .where("status", "=", "running")
    .execute();
  finalizeTerminal(run, event);
}

async function markDraftRunCancelled(db: Kysely<DB>, run: ManagedDraftAiRun): Promise<void> {
  if (run.terminalEvent) return;
  const updated = await db
    .updateTable("draft_ai_runs")
    .set({
      status: "cancelled",
      updated_at: sql`now()`,
      finished_at: sql`now()`,
    })
    .where("id", "=", run.id)
    .where("status", "=", "running")
    .returning("id")
    .executeTakeFirst();
  if (updated) {
    finalizeTerminal(run, { type: "cancelled", runId: run.id });
  }
}

async function pumpDraftRun(
  db: Kysely<DB>,
  run: ManagedDraftAiRun,
  engine: AsyncGenerator<AiStreamEvent>,
  fallbackDraft: PersistedNewTripDraft,
): Promise<void> {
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
        if (usesGmail) run.gmailUsed = true;
        await db
          .updateTable("draft_ai_runs")
          .set({
            current_step: event.step,
            current_detail: event.detail,
            ...(usesGmail ? { gmail_used: true } : {}),
            updated_at: sql`now()`,
          })
          .where("id", "=", run.id)
          .where("status", "=", "running")
          .execute();
        broadcastEvent(run, event);
      } else if (event.type === "token") {
        if (run.accumulatedText.length < MAX_BUFFERED_TEXT_CHARS) {
          run.accumulatedText = (run.accumulatedText + event.text).slice(0, MAX_BUFFERED_TEXT_CHARS);
        }
        broadcastEvent(run, event);
      } else if (event.type === "draft_proposal") {
        if (run.proposals.length < MAX_BUFFERED_PROPOSALS) {
          run.proposals.push(event);
        }
        if (!run.cancelledByUser && !run.controller.signal.aborted) {
          await db.transaction().execute(async (tx) => {
            const active = await tx
              .selectFrom("draft_ai_runs")
              .select("id")
              .where("id", "=", run.id)
              .where("status", "=", "running")
              .forUpdate()
              .executeTakeFirst();
            if (!active) return;
            const existingRow = await draftRepo.findUserTripDraftForUpdate(tx, run.userId);
            const currentState =
              (existingRow ? draftRepo.parsePersistedDraft(existingRow.state_json) : null) ?? fallbackDraft;
            const nextState = applyProposalOpsToDraftState(currentState, event.summary, event.ops);
            await draftRepo.upsertUserTripDraft(tx, {
              userId: run.userId,
              state: nextState,
              gmailUsed: run.gmailUsed,
            });
          });
        }
        broadcastEvent(run, event);
      } else if (event.type === "gmail_expired") {
        run.gmailExpired = event;
        broadcastEvent(run, event);
      } else if (event.type === "done") {
        terminalHandled = true;
        const completed = await db.transaction().execute(async (tx) => {
          const updated = await tx
            .updateTable("draft_ai_runs")
            .set({
              status: "completed",
              updated_at: sql`now()`,
              finished_at: sql`now()`,
            })
            .where("id", "=", run.id)
            .where("status", "=", "running")
            .returning("id")
            .executeTakeFirst();
          if (!updated) return false;
          const existingRow = await draftRepo.findUserTripDraftForUpdate(tx, run.userId);
          const currentState =
            (existingRow ? draftRepo.parsePersistedDraft(existingRow.state_json) : null) ?? fallbackDraft;
          const nextMessages = [
            ...currentState.messages,
            { role: "assistant" as const, content: event.message.content },
          ].slice(-MAX_INITIAL_MESSAGES);
          await draftRepo.upsertUserTripDraft(tx, {
            userId: run.userId,
            state: { ...currentState, messages: nextMessages },
            gmailUsed: run.gmailUsed,
          });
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
        await markDraftRunFailed(db, run, event.message, event);
        return;
      }
    }

    if (!terminalHandled) {
      if (run.cancelledByUser || (!run.timedOut && run.controller.signal.aborted)) {
        await markDraftRunCancelled(db, run);
      } else if (run.timedOut) {
        await markDraftRunFailed(db, run, TIMEOUT_ERROR_MESSAGE, {
          type: "error",
          code: "ai_timeout",
          message: TIMEOUT_ERROR_MESSAGE,
        });
      } else {
        await markDraftRunFailed(db, run, GENERIC_ERROR_MESSAGE, {
          type: "error",
          code: "ai_error",
          message: GENERIC_ERROR_MESSAGE,
        });
      }
    }
  } catch (err) {
    if (run.cancelledByUser) {
      await markDraftRunCancelled(db, run);
    } else if (run.timedOut) {
      await markDraftRunFailed(db, run, TIMEOUT_ERROR_MESSAGE, {
        type: "error",
        code: "ai_timeout",
        message: TIMEOUT_ERROR_MESSAGE,
      });
    } else {
      console.error(`[draft-ai-run] ${errorTag(err)}`);
      await markDraftRunFailed(db, run, GENERIC_ERROR_MESSAGE, {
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
 * Starts a detached background AI planner run for `/trips/new` (`POST /api/ai/chat/draft`).
 * Persists the user's draft snapshot + messages and `draft_ai_runs` row atomically,
 * throwing `409 ai_run_in_progress` if a draft run is already active for this user.
 */
function replaceLastUserMessage(
  messages: Array<{ role: "user" | "assistant"; content: string }>,
  content: string,
): Array<{ role: "user" | "assistant"; content: string }> {
  const next = [...messages];
  for (let i = next.length - 1; i >= 0; i -= 1) {
    if (next[i]!.role === "user") {
      next[i] = { role: "user", content };
      return next;
    }
  }
  return next;
}

export async function startOrStreamDraftChatTurn(
  db: Kysely<DB>,
  actor: Actor,
  body: DraftChatRequest,
  now = new Date(),
): Promise<{ runId: string }> {
  const config = validateDraftChatTurnStart(actor);
  await reconcileOrphanedDraftRuns(db, actor.userId);

  const lastUserMsg = [...body.messages].reverse().find((m) => m.role === "user")?.content ?? "";
  const prepared = body.bookingAttachment ? prepareBookingAttachment(lastUserMsg, body.bookingAttachment) : null;
  const sanitizedBody: DraftChatRequest = prepared
    ? {
        ...body,
        messages: replaceLastUserMessage(body.messages, prepared.persistedUserMessage),
        ...(body.draftSnapshot
          ? {
              draftSnapshot: {
                ...body.draftSnapshot,
                messages: replaceLastUserMessage(body.draftSnapshot.messages, prepared.persistedUserMessage),
              },
            }
          : {}),
      }
    : body;

  const runId = randomUUID();
  const controller = new AbortController();
  const store = getDraftRunStore();

  const run: ManagedDraftAiRun = {
    id: runId,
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
    proposals: [],
    gmailExpired: null,
    gmailUsed: Boolean(prepared),
    terminalEvent: null,
    subscribers: new Set(),
  };
  run.safetyTimer.unref?.();

  // Register before transaction commit so concurrent reconcilers never treat the new row as orphaned.
  store.set(runId, run);

  let initialSnapshot: PersistedNewTripDraft;
  try {
    initialSnapshot = await db.transaction().execute(async (tx) => {
      await tx
        .insertInto("draft_ai_runs")
        .values({
          id: runId,
          user_id: actor.userId,
          status: "running",
          gmail_used: Boolean(prepared),
          started_at: now,
          updated_at: now,
        })
        .execute();

      const existingRow = await draftRepo.findUserTripDraftForUpdate(tx, actor.userId);
      const existingDraft = existingRow ? draftRepo.parsePersistedDraft(existingRow.state_json) : null;
      const snapshot = buildInitialDraftSnapshot(sanitizedBody, existingDraft);
      await draftRepo.upsertUserTripDraft(tx, {
        userId: actor.userId,
        state: snapshot,
        gmailUsed: Boolean(prepared),
        now,
      });
      return snapshot;
    });
  } catch (err) {
    clearTimeout(run.safetyTimer);
    store.delete(runId);
    if (isPgUniqueViolation(err)) {
      throw new HttpError(409, "ai_run_in_progress", "The AI planner is already drafting your new trip.");
    }
    throw err;
  }

  const engine = runDraftChatEngine({
    db,
    actor,
    body: sanitizedBody,
    config,
    signal: controller.signal,
    ...(prepared
      ? {
          transientUserMessageOverride: prepared.transientPromptText,
          uploadEvidence: prepared.uploadEvidence,
        }
      : {}),
  });

  void pumpDraftRun(db, run, engine, initialSnapshot);

  return { runId };
}

/**
 * Subscribes to a live (or recently finished within 15s) background draft AI run.
 * Client abort ONLY detaches this subscriber — never aborts the background draft run.
 */
export function subscribeToDraftAiRun(
  runId: string,
  subscriberSignal?: AbortSignal,
  subscriberUserId?: string,
): AsyncIterable<AiStreamEvent> {
  async function* iterate(): AsyncGenerator<AiStreamEvent> {
    const run = getDraftRunStore().get(runId);
    if (!run) return;
    if (subscriberSignal?.aborted) return;
    if (subscriberUserId && run.userId !== subscriberUserId) return;

    const bufferedTools = [...run.toolSteps];
    const bufferedText = run.accumulatedText;
    const bufferedProposals = [...run.proposals];
    const bufferedGmailExpired = run.gmailExpired;
    const terminal = run.terminalEvent;

    const sub: Subscriber = {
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
 * Resolves a streamable draft AI run for `GET /api/ai/chat/draft/stream`.
 * Throws `404` when `requestedRunId` does not exist or belongs to another user.
 * Returns `null` when no runId is requested and no active run exists (route returns 204).
 */
export async function reconnectDraftChatStream(
  db: Kysely<DB>,
  actor: Actor,
  requestedRunId?: string | null,
): Promise<ManagedDraftAiRun | null> {
  requireOwnerAccount(actor);
  await reconcileOrphanedDraftRuns(db, actor.userId);

  const store = getDraftRunStore();

  if (requestedRunId) {
    if (!isUuid(requestedRunId)) throw notFound();
    const row = await db
      .selectFrom("draft_ai_runs")
      .select(["id", "user_id", "status"])
      .where("id", "=", requestedRunId)
      .where("user_id", "=", actor.userId)
      .executeTakeFirst();
    if (!row) throw notFound();
    return store.get(requestedRunId) ?? null;
  }

  const activeRow = await draftRepo.findRunningDraftAiRun(db, actor.userId);
  if (!activeRow) return null;
  return store.get(activeRow.id) ?? null;
}

/**
 * Explicitly cancels a background draft AI run (`POST /api/ai/chat/draft/runs/[runId]/cancel`).
 * Throws `404` if the run does not exist or belongs to another user. Idempotent (`204`).
 */
export async function cancelDraftChatRun(
  db: Kysely<DB>,
  actor: Actor,
  runId: string,
): Promise<{ cancelled: boolean; runId: string }> {
  requireOwnerAccount(actor);
  if (!isUuid(runId)) throw notFound();

  const row = await db
    .selectFrom("draft_ai_runs")
    .selectAll()
    .where("id", "=", runId)
    .where("user_id", "=", actor.userId)
    .executeTakeFirst();
  if (!row) throw notFound();

  const live = getDraftRunStore().get(runId);
  if (row.status === "cancelled") {
    return { cancelled: true, runId };
  }
  if (row.status !== "running") {
    return { cancelled: false, runId };
  }

  const updated = await db
    .updateTable("draft_ai_runs")
    .set({
      status: "cancelled",
      updated_at: sql`now()`,
      finished_at: sql`now()`,
    })
    .where("id", "=", runId)
    .where("user_id", "=", actor.userId)
    .where("status", "=", "running")
    .returning("id")
    .executeTakeFirst();

  if (!updated) {
    return { cancelled: false, runId };
  }

  if (live) {
    live.cancelledByUser = true;
    live.controller.abort();
    finalizeTerminal(live, { type: "cancelled", runId });
  }

  return { cancelled: true, runId };
}

/** Aborts any live in-memory draft AI runs for `userId` (used by `clearNewTripDraftState`, `createTrip`, `deleteAccount`). */
export function abortLiveDraftRunsForUser(userId: string, cancelledByUser = true): void {
  for (const run of getDraftRunStore().values()) {
    if (run.userId !== userId) continue;
    if (run.terminalEvent !== null) continue;
    if (cancelledByUser) run.cancelledByUser = true;
    run.controller.abort();
    if (cancelledByUser) {
      finalizeTerminal(run, { type: "cancelled", runId: run.id });
    }
  }
}
