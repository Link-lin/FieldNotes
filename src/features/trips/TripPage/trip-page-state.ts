import type { TripProposalDTO } from "@/shared/ai-chat";
import type {
  MoneyDTO,
  PlanItemDTO,
  TripDetailDTO,
  TripExchangeRateDTO,
  TripExpenseDTO,
  TripSummaryDTO,
} from "@/shared/dto";
import { budgetComparisonOf, convertedBudgetComparisonOf, paidTotalsOf, plannedTotalsOf } from "@/shared/money";
import { comparePlanItems } from "@/shared/trip-insights";
import type { TripView } from "./TripViewNav/TripViewNav";

/**
 * Recomputes derived money totals and converted budget comparison whenever optimistic items,
 * standalone expenses, per-trip exchange rates, or trip budget change on the client, keeping `0 ms` UI parity with the server.
 */
export function withLiveTripData(
  data: TripDetailDTO,
  items: PlanItemDTO[],
  exchangeRates: TripExchangeRateDTO[],
  expenses: TripExpenseDTO[] = data.expenses,
  trip: TripDetailDTO["trip"] = data.trip,
): TripDetailDTO {
  const itemsChanged = items !== data.items;
  const ratesChanged = exchangeRates !== data.exchangeRates;
  const expensesChanged = expenses !== data.expenses;
  const tripChanged = trip !== data.trip;
  if (!itemsChanged && !ratesChanged && !expensesChanged && !tripChanged) return data;
  const plannedTotals = itemsChanged ? plannedTotalsOf(items) : data.plannedTotals;
  const paidTotals = itemsChanged || expensesChanged ? paidTotalsOf(items, expenses) : data.paidTotals;
  return {
    ...data,
    trip,
    items,
    expenses,
    plannedTotals,
    paidTotals,
    budgetComparison:
      itemsChanged || tripChanged ? budgetComparisonOf(trip.budget, plannedTotals) : data.budgetComparison,
    exchangeRates,
    convertedBudgetComparison: convertedBudgetComparisonOf(trip.budget, plannedTotals, paidTotals, exchangeRates),
  };
}

/** Merges a saved TripSummaryDTO (plus optional updated budget) onto the trip header/detail state immediately. */
export function mergeTripSummary(
  current: TripDetailDTO["trip"],
  summary: TripSummaryDTO,
  budget?: MoneyDTO | null,
): TripDetailDTO["trip"] {
  return {
    ...current,
    ...summary,
    version: current.version + 1,
    ...(budget !== undefined ? { budget } : {}),
  };
}

export type OptimisticDelete = { version: number; inFlight: boolean };

export type OptimisticUpsert = {
  item: PlanItemDTO;
  minVersion: number;
  /** True only for items newly created/restored/duplicated locally that may not be in the latest SSR snapshot yet. */
  created: boolean;
  inFlight: boolean;
  /** Prior upsert preserved so a failed optimistic review rolls back cleanly without dropping earlier edits. */
  rollbackTo?: OptimisticUpsert;
};

export type OptimisticState = {
  deletes: Record<string, OptimisticDelete>;
  upserts: Record<string, OptimisticUpsert>;
};

export const EMPTY_OPTIMISTIC: OptimisticState = { deletes: {}, upserts: {} };

export function hasOptimisticEntries(state: OptimisticState): boolean {
  return Object.keys(state.deletes).length > 0 || Object.keys(state.upserts).length > 0;
}

/**
 * Reconciles optimistic mutations against a new server item list.
 * Non-in-flight `created: false` upserts are dropped whenever `!srv` so a remote delete is never resurrected.
 */
export function pruneResolvedOptimistic(state: OptimisticState, serverItems: readonly PlanItemDTO[]): OptimisticState {
  if (!hasOptimisticEntries(state)) return state;
  const serverById = new Map(serverItems.map((i) => [i.id, i]));
  let changed = false;

  const nextDeletes: Record<string, OptimisticDelete> = {};
  for (const [id, del] of Object.entries(state.deletes)) {
    const srv = serverById.get(id);
    if (del.inFlight || (srv && srv.version <= del.version)) {
      nextDeletes[id] = del;
    } else {
      changed = true;
    }
  }

  const nextUpserts: Record<string, OptimisticUpsert> = {};
  for (const [id, opt] of Object.entries(state.upserts)) {
    const srv = serverById.get(id);
    const keep =
      opt.inFlight ||
      (opt.created ? !srv || srv.version < opt.minVersion : Boolean(srv && srv.version < opt.minVersion));
    if (keep) {
      nextUpserts[id] = opt;
    } else {
      changed = true;
    }
  }

  return changed ? { deletes: nextDeletes, upserts: nextUpserts } : state;
}

export function mergeOptimisticItems(serverItems: PlanItemDTO[], state: OptimisticState): PlanItemDTO[] {
  if (!hasOptimisticEntries(state)) return serverItems;
  const merged = new Map<string, PlanItemDTO>();
  for (const srv of serverItems) {
    if (!(srv.id in state.deletes)) merged.set(srv.id, srv);
  }
  for (const [id, opt] of Object.entries(state.upserts)) {
    if (id in state.deletes) continue;
    const existing = merged.get(id);
    if (!existing || opt.inFlight || opt.item.version >= existing.version) {
      merged.set(id, opt.item);
    }
  }
  return [...merged.values()].sort(comparePlanItems);
}

/** Rolls back failed in-flight review upserts while preserving any earlier unresolved upserts. */
export function rollbackReviewUpserts(state: OptimisticState, list: readonly PlanItemDTO[]): OptimisticState {
  const nextUpserts = { ...state.upserts };
  let changed = false;
  for (const item of list) {
    const cur = nextUpserts[item.id];
    if (!cur?.inFlight) continue;
    changed = true;
    if (cur.rollbackTo) nextUpserts[item.id] = cur.rollbackTo;
    else delete nextUpserts[item.id];
  }
  return changed ? { ...state, upserts: nextUpserts } : state;
}

export type SettledProposals = {
  proposalIds: ReadonlySet<string>;
  opKeys: ReadonlySet<string>;
};

export function opSettlementKey(proposalId: string, opId: string): string {
  return `${proposalId}:${opId}`;
}

/**
 * Prevents stale SSR refreshes or in-flight `GET /chat` responses from bringing back
 * proposals or individual ops that the user just applied or dismissed in this session.
 */
export function filterSettledProposals(
  proposals: readonly TripProposalDTO[],
  settled: SettledProposals,
): TripProposalDTO[] {
  if (settled.proposalIds.size === 0 && settled.opKeys.size === 0) {
    return proposals.filter((p) => p.status === "pending" && p.ops.some((op) => op.status === "pending"));
  }
  const out: TripProposalDTO[] = [];
  for (const prop of proposals) {
    if (prop.status !== "pending" || settled.proposalIds.has(prop.id)) continue;
    const ops = prop.ops.map((op) =>
      op.status === "pending" && settled.opKeys.has(opSettlementKey(prop.id, op.opId))
        ? { ...op, status: "dismissed" as const }
        : op,
    );
    if (!ops.some((op) => op.status === "pending")) continue;
    out.push({ ...prop, ops });
  }
  return out;
}

/** Reconciles client `day`, `view`, and `chat` search parameters onto `href` when preserving nav state across panel popstate. */
export function mergeNavSearch(href: string, nav: { day: string; view: TripView; chatOpen: boolean }): string | null {
  const url = new URL(href);
  const before = `${url.pathname}${url.search}${url.hash}`;
  if (nav.day === "all") url.searchParams.delete("day");
  else url.searchParams.set("day", nav.day);
  if (nav.view === "itinerary") url.searchParams.delete("view");
  else url.searchParams.set("view", nav.view);
  if (nav.chatOpen) url.searchParams.set("chat", "1");
  else url.searchParams.delete("chat");
  const after = `${url.pathname}${url.search}${url.hash}`;
  return after === before ? null : after;
}

export function upsertOptimistic(
  state: OptimisticState,
  item: PlanItemDTO,
  opts: {
    minVersion?: number;
    created?: boolean;
    inFlight?: boolean;
    replaceId?: string;
    clearDelete?: boolean;
    rollbackTo?: OptimisticUpsert;
  } = {},
): OptimisticState {
  const { minVersion = item.version, created, inFlight = false, replaceId, clearDelete = true, rollbackTo } = opts;
  let deletes = state.deletes;
  if (clearDelete && item.id in state.deletes) {
    deletes = { ...state.deletes };
    delete deletes[item.id];
  }
  const upserts = { ...state.upserts };
  if (replaceId) delete upserts[replaceId];
  upserts[item.id] = {
    item,
    minVersion,
    created: created ?? Boolean(state.upserts[item.id]?.created),
    inFlight,
    ...(rollbackTo ? { rollbackTo } : {}),
  };
  return { deletes, upserts };
}

export function dropOptimisticUpsert(state: OptimisticState, id: string, restore?: OptimisticUpsert): OptimisticState {
  if (!(id in state.upserts) && !restore) return state;
  const upserts = { ...state.upserts };
  if (restore) upserts[id] = restore;
  else delete upserts[id];
  return { ...state, upserts };
}

export function setOptimisticDelete(
  state: OptimisticState,
  id: string,
  entry: OptimisticDelete | null,
): OptimisticState {
  if (!entry) {
    if (!(id in state.deletes)) return state;
    const deletes = { ...state.deletes };
    delete deletes[id];
    return { ...state, deletes };
  }
  const upserts = { ...state.upserts };
  delete upserts[id];
  return { deletes: { ...state.deletes, [id]: entry }, upserts };
}

/** Applies newly created/updated/deleted items returned by a proposal apply response into the optimistic store. */
export function applyProposalItemsToOptimistic(
  state: OptimisticState,
  appliedItems: readonly PlanItemDTO[],
  deletedItems: ReadonlyArray<{ id: string; version: number }>,
  existingIds: ReadonlySet<string>,
): OptimisticState {
  let next = state;
  for (const item of appliedItems) {
    next = upsertOptimistic(next, item, { created: !existingIds.has(item.id) });
  }
  for (const del of deletedItems) {
    next = setOptimisticDelete(next, del.id, { version: del.version, inFlight: false });
  }
  return next;
}

/** Marks overdue booking items as cleared in-flight while preserving prior optimistic state for rollback. */
export function startOptimisticClearOverdue(state: OptimisticState, snapshot: readonly PlanItemDTO[]): OptimisticState {
  let next = state;
  for (const item of snapshot) {
    next = upsertOptimistic(
      next,
      { ...item, bookingDueDate: null, bookingDueState: null, version: item.version + 1 },
      { minVersion: item.version + 1, inFlight: true, rollbackTo: next.upserts[item.id] },
    );
  }
  return next;
}

/** Rolls back failed in-flight clear-overdue upserts while preserving any earlier unresolved upserts. */
export function rollbackOptimisticClearOverdue(
  state: OptimisticState,
  snapshot: readonly PlanItemDTO[],
): OptimisticState {
  return rollbackReviewUpserts(state, snapshot);
}

/** Reconciles server-cleared overdue items and rolls back any snapshot item absent from `cleared`. */
export function reconcileClearOverdue(
  state: OptimisticState,
  snapshot: readonly PlanItemDTO[],
  cleared: ReadonlyArray<{ itemId: string; version: number }>,
): OptimisticState {
  const clearedById = new Map(cleared.map((c) => [c.itemId, c]));
  const nextUpserts = { ...state.upserts };
  let changed = false;

  for (const orig of snapshot) {
    const entry = clearedById.get(orig.id);
    const cur = nextUpserts[orig.id];
    if (entry) {
      changed = true;
      nextUpserts[orig.id] = {
        item: { ...orig, bookingDueDate: null, bookingDueState: null, version: entry.version },
        minVersion: entry.version,
        created: Boolean(cur?.rollbackTo?.created ?? cur?.created),
        inFlight: false,
      };
    } else if (cur?.inFlight) {
      changed = true;
      if (cur.rollbackTo) nextUpserts[orig.id] = cur.rollbackTo;
      else delete nextUpserts[orig.id];
    }
  }

  return changed ? { ...state, upserts: nextUpserts } : state;
}

/** Preserves in-flight optimistic temp entries (`opt-prep-*` / `opt-idea-*`) when incoming SSR props arrive. */
export function reconcilePendingTemps<T extends { id: string }>(
  serverItems: readonly T[],
  currentItems: readonly T[],
  tempPrefix: string,
): T[] {
  const temps = currentItems.filter((item) => item.id.startsWith(tempPrefix));
  if (temps.length === 0) return [...serverItems];
  return [...serverItems, ...temps];
}

/** Replaces an optimistic temp entry with the persisted record, guarding against concurrent refresh races. */
export function reconcileAddedItem<T extends { id: string }>(prev: readonly T[], tempId: string, created: T): T[] {
  if (prev.some((item) => item.id === tempId)) {
    return prev.map((item) => (item.id === tempId ? created : item));
  }
  if (prev.some((item) => item.id === created.id)) return [...prev];
  return [...prev, created];
}
