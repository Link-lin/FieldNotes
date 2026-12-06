import "server-only";
import { randomUUID } from "node:crypto";
import type { Kysely } from "kysely";
import type { Conn, Tx } from "@/server/core/db/client";
import type { DB } from "@/server/core/db/schema";
import { forbidden, HttpError, notFound } from "@/server/core/http/errors";
import { isUuid } from "@/server/core/http/request";
import { errorTag } from "@/server/core/http/respond";
import type { ActiveAiRunDTO, AiStreamEvent, UploadEvidence } from "@/shared/ai-chat";

export const [AI_RUN_MAX_DURATION_MS, AI_RUN_FINISH_CACHE_MS] = [5 * 60_000, 15_000];
export const INTERRUPTED_ERROR_MESSAGE = "The AI planner run was interrupted. Try again.";
const [TIMEOUT_ERR, GENERIC_ERR] = [
  "The AI planner timed out. Try again.",
  "Something went wrong talking to the AI planner. Try again.",
];
const PRIV_ERR: AiStreamEvent = {
  type: "error",
  code: "forbidden",
  message: "This run is scanning private Gmail data.",
};

type Db = Kysely<DB>;
type TerminalAiEvent = Extract<AiStreamEvent, { type: "done" | "error" | "cancelled" }>;
type DoneEvt = Extract<AiStreamEvent, { type: "done" }>;
type DraftEvt = Extract<AiStreamEvent, { type: "draft_proposal" }>;
type RunSubscriber = { userId?: string; queue: AiStreamEvent[]; closed: boolean; wake: (() => void) | null };
type RunTable = "trip_ai_runs" | "draft_ai_runs";
type RunScopeCol = "trip_id" | "user_id";

export type ManagedRunBase = {
  id: string;
  userId: string;
  scopeId: string;
  controller: AbortController;
  safetyTimer: ReturnType<typeof setTimeout>;
  evictTimer: ReturnType<typeof setTimeout> | null;
  cancelledByUser: boolean;
  timedOut: boolean;
  toolSteps: Array<Extract<AiStreamEvent, { type: "tool_status" }>>;
  accumulatedText: string;
  receipts: Array<Extract<AiStreamEvent, { type: "direct_change" }>>;
  proposals: Array<Extract<AiStreamEvent, { type: "proposal" | "proposal_updated" | "draft_proposal" }>>;
  gmailExpired: Extract<AiStreamEvent, { type: "gmail_expired" }> | null;
  gmailUsed: boolean;
  terminalEvent: TerminalAiEvent | null;
  subscribers: Set<RunSubscriber>;
};

const g = globalThis as unknown as Record<string, Map<string, ManagedRunBase> | undefined>;
const cancelEvt = (runId: string): TerminalAiEvent => ({ type: "cancelled", runId });
export const isoTimestamp = (v: Date | string) => (v instanceof Date ? v : new Date(v)).toISOString();
export const attachOpts = (prep: { transientPromptText: string; uploadEvidence: UploadEvidence } | null) =>
  prep ? { transientUserMessageOverride: prep.transientPromptText, uploadEvidence: prep.uploadEvidence } : {};
export const buildActiveRunDto = (
  row: { id: string; current_step: string | null; current_detail: string | null; started_at: Date | string },
  perms: { canStream: boolean; canCancel: boolean },
): ActiveAiRunDTO => ({
  id: row.id,
  status: "running",
  currentStep: row.current_step,
  currentDetail: row.current_detail,
  startedAt: isoTimestamp(row.started_at),
  ...perms,
});

function wakeSub(sub: RunSubscriber, event?: AiStreamEvent, close = false) {
  if (sub.closed) return;
  if (event) sub.queue.push(event);
  if (close) sub.closed = true;
  const wake = sub.wake;
  sub.wake = null;
  wake?.();
}

function finalizeTerminal(store: Map<string, ManagedRunBase>, run: ManagedRunBase, event: TerminalAiEvent) {
  if (run.terminalEvent) return;
  run.terminalEvent = event;
  clearTimeout(run.safetyTimer);
  for (const sub of [...run.subscribers]) {
    wakeSub(sub, event, true);
    run.subscribers.delete(sub);
  }
  run.evictTimer ??= setTimeout(() => void store.delete(run.id), AI_RUN_FINISH_CACHE_MS);
  run.evictTimer.unref?.();
}

function killLive(
  map: Map<string, ManagedRunBase>,
  live: ManagedRunBase | undefined,
  evt: TerminalAiEvent | null,
  flag?: "cancelledByUser" | "timedOut",
) {
  if (!live || live.terminalEvent !== null) return;
  if (flag) live[flag] = true;
  live.controller.abort();
  if (evt) finalizeTerminal(map, live, evt);
}

function bufferEvent(run: ManagedRunBase, e: AiStreamEvent) {
  if (e.type === "tool_status") {
    if (run.toolSteps.length >= 30) run.toolSteps.shift();
    run.toolSteps.push(e);
  } else if (e.type === "token" && run.accumulatedText.length < 20_000)
    run.accumulatedText = (run.accumulatedText + e.text).slice(0, 20_000);
  else if (e.type === "direct_change" && run.receipts.length < 10) run.receipts.push(e);
  else if (
    (e.type === "proposal" || e.type === "proposal_updated" || e.type === "draft_proposal") &&
    run.proposals.length < 20
  )
    run.proposals.push(e);
  else if (e.type === "gmail_expired") run.gmailExpired = e;
}

async function* createSubscriberStream(run: ManagedRunBase | undefined, signal?: AbortSignal, userId?: string) {
  if (!run || signal?.aborted || (run.gmailUsed && userId && run.userId !== userId)) return;
  const term = run.terminalEvent;
  const sub: RunSubscriber = { userId, queue: [], closed: term !== null, wake: null };
  const onAbort = () => (wakeSub(sub, undefined, true), run.subscribers.delete(sub));
  if (!term) {
    run.subscribers.add(sub);
    signal?.addEventListener("abort", onAbort, { once: true });
  }
  try {
    const chunks: AiStreamEvent[][] = [[{ type: "run_started", runId: run.id }], run.toolSteps];
    if (run.accumulatedText) chunks.push([{ type: "token", text: run.accumulatedText }]);
    chunks.push(run.receipts, run.proposals);
    if (run.gmailExpired) chunks.push([run.gmailExpired]);
    if (term) chunks.push([term]);
    for (const evt of chunks.flat()) {
      if (signal?.aborted) return;
      yield evt;
    }
    while (!term && !signal?.aborted) {
      while (sub.queue.length) {
        if (signal?.aborted) return;
        yield sub.queue.shift()!;
      }
      if (sub.closed) break;
      await new Promise<void>((r) => (sub.queue.length || sub.closed || signal?.aborted ? r() : (sub.wake = r)));
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    onAbort();
  }
}

async function updateRunningRow(
  conn: Conn,
  tbl: RunTable,
  id: string,
  patch: Record<string, unknown>,
  col?: RunScopeCol,
  val?: string,
) {
  const q = conn
    .updateTable(tbl as "trip_ai_runs")
    .set({ ...patch, updated_at: new Date() })
    .where("id", "=", id)
    .where("status", "=", "running")
    .$if(Boolean(col), (qb) => qb.where(col as "user_id", "=", val!));
  return Boolean(await q.returning("id").executeTakeFirst());
}

type LaunchOpts<R> = {
  db: Db;
  userId: string;
  scopeId: string;
  gmailUsed: boolean;
  conflictMessage: string;
  logTag: string;
  persistStart: (runId: string) => Promise<R>;
  startEngine: (run: ManagedRunBase, persisted: R) => AsyncGenerator<AiStreamEvent>;
  onDraftProposal?: (run: ManagedRunBase, persisted: R, evt: DraftEvt) => Promise<void>;
  onFinishTx?: (tx: Tx, run: ManagedRunBase, persisted: R, doneEvt?: DoneEvt) => Promise<void>;
};

async function runPump<R>(
  table: RunTable,
  map: Map<string, ManagedRunBase>,
  run: ManagedRunBase,
  persisted: R,
  opts: LaunchOpts<R>,
) {
  const finish = async (patch: Record<string, unknown>, evt: TerminalAiEvent, doneEvt?: DoneEvt) => {
    if (run.terminalEvent) return;
    const ok = await opts.db.transaction().execute(async (tx) => {
      if (!(await updateRunningRow(tx, table, run.id, { ...patch, finished_at: new Date() }))) return false;
      await opts.onFinishTx?.(tx, run, persisted, doneEvt);
      return true;
    });
    if (ok) finalizeTerminal(map, run, evt);
    else if (doneEvt) finalizeTerminal(map, run, cancelEvt(run.id));
  };
  const failErr = (code: string, msg: string) =>
    finish({ status: "failed", error_message: msg.slice(0, 500) }, { type: "error", code, message: msg });
  const finishStop = (fromCatch: boolean, err?: unknown) =>
    run.cancelledByUser || (!fromCatch && !run.timedOut && run.controller.signal.aborted)
      ? finish({ status: "cancelled" }, cancelEvt(run.id))
      : run.timedOut
        ? failErr("ai_timeout", TIMEOUT_ERR)
        : (fromCatch && console.error(`[${opts.logTag}] ${errorTag(err)}`), failErr("ai_error", GENERIC_ERR));

  const engine = opts.startEngine(run, persisted);
  let done = false;
  try {
    for await (const e of engine) {
      if (run.controller.signal.aborted || run.cancelledByUser) break;
      if (e.type === "error") return ((done = true), void (await failErr(e.code, e.message)));
      if (e.type === "done") {
        done = true;
        const msgId = table === "trip_ai_runs" ? { assistant_message_id: "id" in e.message ? e.message.id : null } : {};
        return void (await finish({ status: "completed", ...msgId }, e, e));
      }
      bufferEvent(run, e);
      if (e.type === "tool_status") {
        const gm = e.step === "searching_gmail" || e.step === "reading_email";
        const becameGm = gm && !run.gmailUsed;
        if (becameGm) run.gmailUsed = true;
        await updateRunningRow(opts.db, table, run.id, {
          current_step: e.step,
          current_detail: e.detail,
          ...(gm ? { gmail_used: true } : {}),
        });
        if (becameGm)
          for (const sub of [...run.subscribers])
            if (sub.userId && sub.userId !== run.userId) {
              wakeSub(sub, PRIV_ERR, true);
              run.subscribers.delete(sub);
            }
      } else if (e.type === "draft_proposal" && !run.cancelledByUser && !run.controller.signal.aborted)
        await opts.onDraftProposal?.(run, persisted, e);
      for (const sub of run.subscribers) wakeSub(sub, e);
    }
    if (!done) await finishStop(false);
  } catch (err) {
    await finishStop(true, err);
  } finally {
    clearTimeout(run.safetyTimer);
    await engine.return?.(undefined).catch(() => {});
  }
}

type StreamOpts = { throwMissing?: boolean; privateToUserId?: string };
type CancelOpts = { forbidOtherGmailUserId?: string; onCancelledTx?: (tx: Tx) => Promise<void> };
type ReconciledRow = { id: string; trip_id?: string };
type OnReconciled = (tx: Tx, u: ReconciledRow[]) => Promise<void>;
const denyGmail = (uid: string | undefined, gm: boolean, ownerId: string | null) => {
  if (uid && gm && ownerId !== uid) throw forbidden();
};

const RUN_INIT = {
  evictTimer: null,
  cancelledByUser: false,
  timedOut: false,
  accumulatedText: "",
  gmailExpired: null,
  terminalEvent: null,
} as const;

export function createRunRegistry(globalKey: string, table: RunTable, scopeCol: RunScopeCol) {
  const [tbl, col, isTrip] = [table as "trip_ai_runs", scopeCol as "trip_id", table === "trip_ai_runs"];
  const store = () => (g[globalKey] ??= new Map());
  const isStale = (id: string, updatedAt: Date | string, cutoffMs: number) => {
    const live = store().get(id);
    return !live || live.terminalEvent !== null || new Date(updatedAt).getTime() < cutoffMs;
  };
  const findRow = (db: Db, scopeVal: string, runId?: string | null) => {
    const base = db.selectFrom(tbl).select(["id", "user_id", "gmail_used", "status"]).where(col, "=", scopeVal);
    return (runId ? base.where("id", "=", runId) : base.where("status", "=", "running")).executeTakeFirst();
  };

  return {
    store,
    isStale,
    subscribe: (runId: string, sig?: AbortSignal, uid?: string) => createSubscriberStream(store().get(runId), sig, uid),
    abortScope(scopeVal: string, byUser = true) {
      const map = store();
      for (const run of map.values())
        if (run.scopeId === scopeVal)
          killLive(map, run, byUser ? cancelEvt(run.id) : null, byUser ? "cancelledByUser" : undefined);
    },
    async cancelScopeTx(tx: Tx, scopeVal: string) {
      const now = new Date();
      const q = tx
        .updateTable(tbl)
        .set({ status: "cancelled", updated_at: now, finished_at: now })
        .where(col, "=", scopeVal)
        .where("status", "=", "running");
      return (await q.returning("id").execute()).length;
    },
    async reconcile(db: Db, scopeVal?: string, onUpdated?: OnReconciled) {
      const cols = isTrip ? (["id", "trip_id", "updated_at"] as const) : (["id", "updated_at"] as const);
      const rows = await db
        .selectFrom(tbl)
        .select(cols)
        .where("status", "=", "running")
        .$if(Boolean(scopeVal), (qb) => qb.where(col, "=", scopeVal!))
        .execute();
      const cutoffMs = Date.now() - AI_RUN_MAX_DURATION_MS;
      if (!rows.some((r) => isStale(r.id, r.updated_at, cutoffMs))) return false;
      const map = store();
      const activeIds = [...map.values()]
        .filter((x) => !x.terminalEvent && (!scopeVal || x.scopeId === scopeVal))
        .map((x) => x.id);
      const cutoff = new Date(cutoffMs);
      const ids = await db.transaction().execute(async (tx) => {
        const now = new Date();
        const upd = tx
          .updateTable(tbl)
          .set({ status: "failed", error_message: INTERRUPTED_ERROR_MESSAGE, updated_at: now, finished_at: now })
          .where("status", "=", "running")
          .$if(Boolean(scopeVal), (qb) => qb.where(col, "=", scopeVal!))
          .$if(activeIds.length > 0, (qb) =>
            qb.where((eb) => eb.or([eb("id", "not in", activeIds), eb("updated_at", "<", cutoff)])),
          );
        const updated = (await upd.returning(isTrip ? ["id", "trip_id"] : ["id"]).execute()) as ReconciledRow[];
        if (updated.length) await onUpdated?.(tx, updated);
        return updated.map((x) => x.id);
      });
      const intEvt: TerminalAiEvent = { type: "error", code: "ai_interrupted", message: INTERRUPTED_ERROR_MESSAGE };
      for (const id of ids) killLive(map, map.get(id), intEvt, "timedOut");
      return ids.length > 0;
    },
    async resolveStreamRun(db: Db, scopeVal: string, reqId?: string | null, opts: StreamOpts = {}) {
      const row = !reqId || isUuid(reqId) ? await findRow(db, scopeVal, reqId) : undefined;
      if (!row) {
        if (reqId && opts.throwMissing) throw notFound();
        return null;
      }
      denyGmail(opts.privateToUserId, row.gmail_used, row.user_id);
      const live = store().get(row.id);
      if (live) denyGmail(opts.privateToUserId, live.gmailUsed, live.userId);
      return live ?? null;
    },
    async cancel(db: Db, runId: string, scopeVal: string, opts: CancelOpts = {}) {
      const row = isUuid(runId) ? await findRow(db, scopeVal, runId) : undefined;
      if (!row) throw notFound();
      denyGmail(opts.forbidOtherGmailUserId, row.gmail_used, row.user_id);
      if (row.status !== "running") return { cancelled: row.status === "cancelled", runId };
      const ok = await db.transaction().execute(async (tx) => {
        const patch = { status: "cancelled", finished_at: new Date() };
        const hit = await updateRunningRow(tx, table, runId, patch, scopeCol, scopeVal);
        if (hit) await opts.onCancelledTx?.(tx);
        return hit;
      });
      if (ok) killLive(store(), store().get(runId), cancelEvt(runId), "cancelledByUser");
      return { cancelled: ok, runId };
    },
    async launch<R>(opts: LaunchOpts<R>): Promise<{ runId: string }> {
      const [runId, map, controller] = [randomUUID(), store(), new AbortController()];
      const safetyTimer = setTimeout(() => ((run.timedOut = true), controller.abort()), AI_RUN_MAX_DURATION_MS);
      safetyTimer.unref?.();
      const { userId, scopeId, gmailUsed } = opts;
      const run: ManagedRunBase = {
        id: runId,
        userId,
        scopeId,
        controller,
        safetyTimer,
        toolSteps: [],
        receipts: [],
        proposals: [],
        subscribers: new Set(),
        gmailUsed,
        ...RUN_INIT,
      };
      map.set(runId, run);
      try {
        void runPump(table, map, run, await opts.persistStart(runId), opts);
        return { runId };
      } catch (err) {
        clearTimeout(run.safetyTimer);
        map.delete(runId);
        if (typeof err === "object" && err !== null && (err as { code?: unknown }).code === "23505")
          throw new HttpError(409, "ai_run_in_progress", opts.conflictMessage);
        throw err;
      }
    },
  };
}
