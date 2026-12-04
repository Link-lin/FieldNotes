import "server-only";
import type { Kysely } from "kysely";
import { requireOwnerAccount } from "@/server/auth/access";
import type { Actor } from "@/server/auth/actor";
import type { Tx } from "@/server/core/db/client";
import type { DB, DraftAiRunRow } from "@/server/core/db/schema";
import * as ai from "@/shared/ai-chat";
import { trimAmount } from "@/shared/money";
import {
  prepareBookingAttachment,
  replaceLastUserMessage,
  runDraftChatEngine,
  validateDraftChatTurnStart,
} from "./chat.service";
import * as draftRepo from "./draft.repository";
import * as core from "./run-core";

export type ManagedDraftAiRun = core.ManagedRunBase;
declare global {
  var __fnDraftAiRuns: Map<string, ManagedDraftAiRun> | undefined;
}

type Db = Kysely<DB>;
const reg = core.createRunRegistry("__fnDraftAiRuns", "draft_ai_runs", "user_id");
const parsedDraft = (row: { state_json: unknown } | undefined) =>
  row ? draftRepo.parsePersistedDraft(row.state_json) : null;

export const toActiveDraftAiRunDto = (row: DraftAiRunRow): ai.ActiveAiRunDTO =>
  core.buildActiveRunDto(row, { canStream: true, canCancel: true });

function buildInitialSnapshot(
  body: ai.DraftChatRequest,
  cur: ai.PersistedNewTripDraft | null,
): ai.PersistedNewTripDraft {
  const messages = body.messages.slice(-ai.MAX_INITIAL_MESSAGES);
  if (body.draftSnapshot) return { ...body.draftSnapshot, messages };
  const dt = body.draftTrip;
  return {
    title: dt.title ?? cur?.title ?? "",
    destination: dt.destination ?? cur?.destination ?? "",
    startDate: dt.startDate ?? cur?.startDate ?? "",
    endDate: dt.endDate ?? cur?.endDate ?? "",
    chosenZone: dt.timeZone ?? cur?.chosenZone ?? null,
    zoneTouched: dt.timeZone !== undefined ? true : (cur?.zoneTouched ?? false),
    place: cur?.place ?? null,
    budgetAmount: dt.budget ? trimAmount(dt.budget.amount) : (cur?.budgetAmount ?? ""),
    budgetCurrency: dt.budget?.currency ?? (cur?.budgetCurrency || "USD"),
    touchedFields: cur?.touchedFields ?? [],
    proposedDetails: cur?.proposedDetails ?? null,
    draftItems: body.draftItems.map((d) => ({ clientId: d.opId, item: d.item })),
    messages,
  };
}

export const reconcileOrphanedDraftRuns = (db: Db, userId?: string) => reg.reconcile(db, userId);

const stateDto = (
  row: { state_json: unknown; updated_at: Date | string } | undefined,
  runRow: DraftAiRunRow | undefined,
): ai.NewTripDraftStateDTO => ({
  draft: parsedDraft(row),
  updatedAt: row ? core.isoTimestamp(row.updated_at) : null,
  activeRun: runRow ? toActiveDraftAiRunDto(runRow) : null,
});

const prepDraft = async (db: Db, actor: Actor) => (
  requireOwnerAccount(actor),
  await reconcileOrphanedDraftRuns(db, actor.userId)
);

export async function getNewTripDraftState(db: Db, actor: Actor): Promise<ai.NewTripDraftStateDTO> {
  await prepDraft(db, actor);
  const [draftRow, runRow] = await Promise.all([
    draftRepo.findUserTripDraft(db, actor.userId),
    draftRepo.findRunningDraftAiRun(db, actor.userId),
  ]);
  return stateDto(draftRow, runRow);
}

const findRunningDraft = (tx: Tx, col: "id" | "user_id", val: string) =>
  tx
    .selectFrom("draft_ai_runs")
    .selectAll()
    .where(col, "=", val)
    .where("status", "=", "running")
    .forUpdate()
    .executeTakeFirst();

export async function saveNewTripDraftState(db: Db, actor: Actor, draft: ai.PersistedNewTripDraft, now = new Date()) {
  await prepDraft(db, actor);
  return db.transaction().execute(async (tx) => {
    const runningRow = await findRunningDraft(tx, "user_id", actor.userId);
    let toSave = draft;
    const cur = runningRow ? parsedDraft(await draftRepo.findUserTripDraftForUpdate(tx, actor.userId)) : null;
    if (cur) {
      const ids = new Set(draft.draftItems.map((d) => d.clientId));
      const extra = cur.draftItems.filter((d) => !ids.has(d.clientId));
      toSave = {
        ...draft,
        draftItems: [...draft.draftItems, ...extra].slice(0, ai.MAX_INITIAL_ITEMS),
        messages: cur.messages.length >= draft.messages.length ? cur.messages : draft.messages,
      };
    }
    return stateDto(await draftRepo.upsertUserTripDraft(tx, { userId: actor.userId, state: toSave, now }), runningRow);
  });
}

export async function clearDraftTx(tx: Tx, userId: string): Promise<void> {
  await reg.cancelScopeTx(tx, userId);
  await draftRepo.deleteUserTripDraft(tx, userId);
}

export async function clearNewTripDraftState(db: Db, actor: Actor): Promise<void> {
  requireOwnerAccount(actor);
  reg.abortScope(actor.userId, true);
  await db.transaction().execute((tx) => clearDraftTx(tx, actor.userId));
}

const updateDraft = async (
  tx: Tx,
  userId: string,
  fallback: ai.PersistedNewTripDraft,
  gmailUsed: boolean,
  fn: (cur: ai.PersistedNewTripDraft) => ai.PersistedNewTripDraft,
) =>
  void (await draftRepo.upsertUserTripDraft(tx, {
    userId,
    state: fn(parsedDraft(await draftRepo.findUserTripDraftForUpdate(tx, userId)) ?? fallback),
    gmailUsed,
  }));

export async function startOrStreamDraftChatTurn(db: Db, actor: Actor, body: ai.DraftChatRequest, now = new Date()) {
  const config = validateDraftChatTurnStart(actor);
  await reconcileOrphanedDraftRuns(db, actor.userId);
  const lastUserMsg = [...body.messages].reverse().find((m) => m.role === "user")?.content ?? "";
  const prepared = body.bookingAttachment ? prepareBookingAttachment(lastUserMsg, body.bookingAttachment) : null;
  const swap = (ms: ai.DraftChatRequest["messages"]) => replaceLastUserMessage(ms, prepared!.persistedUserMessage);
  const snap =
    prepared && body.draftSnapshot
      ? { draftSnapshot: { ...body.draftSnapshot, messages: swap(body.draftSnapshot.messages) } }
      : {};
  const sanitizedBody: ai.DraftChatRequest = prepared ? { ...body, messages: swap(body.messages), ...snap } : body;
  const gmailUsed = Boolean(prepared);
  return reg.launch({
    db,
    userId: actor.userId,
    scopeId: actor.userId,
    gmailUsed,
    conflictMessage: "The AI planner is already drafting your new trip.",
    logTag: "draft-ai-run",
    persistStart: (runId) =>
      db.transaction().execute(async (tx) => {
        await tx
          .insertInto("draft_ai_runs")
          .values({
            id: runId,
            user_id: actor.userId,
            status: "running",
            gmail_used: gmailUsed,
            started_at: now,
            updated_at: now,
          })
          .execute();
        const cur = parsedDraft(await draftRepo.findUserTripDraftForUpdate(tx, actor.userId));
        const snapshot = buildInitialSnapshot(sanitizedBody, cur);
        await draftRepo.upsertUserTripDraft(tx, { userId: actor.userId, state: snapshot, gmailUsed, now });
        return snapshot;
      }),
    startEngine: (run) =>
      runDraftChatEngine({
        db,
        actor,
        body: sanitizedBody,
        config,
        signal: run.controller.signal,
        ...core.attachOpts(prepared),
      }),
    onDraftProposal: (run, fallback, evt) =>
      db.transaction().execute(async (tx) => {
        if (await findRunningDraft(tx, "id", run.id))
          await updateDraft(tx, run.userId, fallback, run.gmailUsed, (cur) =>
            ai.applyProposalOpsToDraftState(cur, evt.summary, evt.ops),
          );
      }),
    onFinishTx: (tx, run, fallback, evt) =>
      evt
        ? updateDraft(tx, run.userId, fallback, run.gmailUsed, (cur) => ({
            ...cur,
            messages: [...cur.messages, { role: "assistant" as const, content: evt.message.content }].slice(
              -ai.MAX_INITIAL_MESSAGES,
            ),
          }))
        : Promise.resolve(),
  });
}

export const subscribeToDraftAiRun = reg.subscribe;

export const reconnectDraftChatStream = async (db: Kysely<DB>, actor: Actor, requestedRunId?: string | null) => (
  requireOwnerAccount(actor),
  await reconcileOrphanedDraftRuns(db, actor.userId),
  reg.resolveStreamRun(db, actor.userId, requestedRunId, { throwMissing: true })
);

export const cancelDraftChatRun = (db: Kysely<DB>, actor: Actor, runId: string) => (
  requireOwnerAccount(actor),
  reg.cancel(db, runId, actor.userId)
);

export const abortLiveDraftRunsForUser = reg.abortScope;
