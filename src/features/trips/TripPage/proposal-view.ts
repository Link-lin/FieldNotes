import type {
  AddChecklistItemsOp,
  AddIdeasOp,
  AddItemOp,
  AiProposedItem,
  DeleteItemOp,
  PromoteIdeaOp,
  SetTripDetailsOp,
  TripProposalDTO,
  UpdateItemOp,
} from "@/shared/ai-chat";
import type { TripView } from "./TripViewNav/TripViewNav";

export type ProposedTripDetails = {
  proposalId: string;
  op: SetTripDetailsOp;
};

export type ProposedAddition = {
  proposalId: string;
  op: AddItemOp;
};

export type ProposedEdit = {
  proposalId: string;
  op: UpdateItemOp;
};

export type ProposedDelete = {
  proposalId: string;
  op: DeleteItemOp;
};

export type ProposedChecklistAddition = {
  proposalId: string;
  op: AddChecklistItemsOp;
};

export type ProposedIdeasAddition = {
  proposalId: string;
  op: AddIdeasOp;
};

export type ProposedIdeaPromotion = {
  proposalId: string;
  op: PromoteIdeaOp;
};

export type ProposalTarget = {
  opId: string;
  kind:
    | "set_trip_details"
    | "add_item"
    | "update_item"
    | "delete_item"
    | "add_checklist_items"
    | "add_ideas"
    | "promote_idea";
  date: string | null;
  view?: TripView;
  selector: string;
  label: string;
};

export type ProposalCounts = {
  add: number;
  update: number;
  delete: number;
  tripDetails: number;
  checklist: number;
  ideas: number;
  promotions: number;
};

export type ProposalView = {
  /** Latest pending `set_trip_details` op across pending proposals, if any. */
  tripDetailOp: ProposedTripDetails | null;
  /** Pending `add_item` ops grouped by target YYYY-MM-DD date, sorted chronologically within each day. */
  additionsByDate: Map<string, ProposedAddition[]>;
  /** Pending `add_item` ops with no date (both undated flights and undated events). */
  undatedAdditions: ProposedAddition[];
  /** Pending `add_item` ops for flights with no date. */
  undatedFlightAdditions: ProposedAddition[];
  /** Pending `add_item` ops for non-flight items with no date. */
  undatedOtherAdditions: ProposedAddition[];
  /** Latest pending `update_item` op per existing item id. */
  editsByItemId: Map<string, ProposedEdit>;
  /** Latest pending `delete_item` op per existing item id. */
  deletesByItemId: Map<string, ProposedDelete>;
  /** Pending `add_checklist_items` ops (PREP-3). */
  checklistOps: ProposedChecklistAddition[];
  /** Pending `add_ideas` ops (IDEA-2). */
  ideaOps: ProposedIdeasAddition[];
  /** Pending `promote_idea` ops (IDEA-2). */
  promoteIdeaOps: ProposedIdeaPromotion[];
  /** Total number of `pending` ops across all `pending` proposals. */
  pendingCount: number;
  /** Breakdown of pending ops by kind for ProposalBar summary. */
  counts: ProposalCounts;
  /** Ordered list of visible pending op targets on the page for the ProposalBar stepper. */
  orderedTargets: ProposalTarget[];
  /** Sorted unique dates introduced by pending `add_item` ops that are not in `existingDays`. */
  extraDates: string[];
  /** Pending op count per YYYY-MM-DD date (additions on that date plus edits/deletes of items on that date). */
  pendingCountByDate: Map<string, number>;
  /** Unique summaries of proposals that still have at least one pending op. */
  summaries: string[];
  /** True when any pending add/update op carries verified Gmail emailEvidence (GMAIL-5). */
  hasEmailEvidence: boolean;
};

/** The YYYY-MM-DD date a proposed item belongs on, or null if undated. */
export function proposedItemDate(item: AiProposedItem): string | null {
  if (item.type === "flight") {
    return item.departure.localDateTime ? item.departure.localDateTime.slice(0, 10) : item.plannedDepartureDate;
  }
  return item.localDate;
}

/** The HH:MM local clock time a proposed item starts at, or null if unscheduled/untimed. */
export function proposedItemTime(item: AiProposedItem): string | null {
  if (item.type === "flight") {
    return item.departure.localDateTime ? item.departure.localDateTime.slice(11, 16) : null;
  }
  return item.localTime;
}

/** Splits a day's proposed additions into timed (chronological) and unscheduled (original order). */
export function splitProposedAdditions(additions: readonly ProposedAddition[]): {
  timed: ProposedAddition[];
  unscheduled: ProposedAddition[];
} {
  const timed: ProposedAddition[] = [];
  const unscheduled: ProposedAddition[] = [];
  for (const entry of additions) {
    if (proposedItemTime(entry.op.item)) timed.push(entry);
    else unscheduled.push(entry);
  }
  timed.sort((a, b) => (proposedItemTime(a.op.item) ?? "").localeCompare(proposedItemTime(b.op.item) ?? ""));
  return { timed, unscheduled };
}

/**
 * Extracts all pending AI proposal operations grouped for in-place rendering on the trip page (CHAT-4, PREP-3, IDEA-2).
 * Ignores non-pending proposals and non-pending ops. When multiple proposals target the same trip
 * details or item id, the latest proposal (by `createdAt`, then array order) wins.
 */
export function buildProposalView(
  pendingProposals: readonly TripProposalDTO[],
  existingDays: readonly string[] = [],
  itemDateById?: ReadonlyMap<string, string | null>,
  includeTripDetails = true,
): ProposalView {
  const ordered = pendingProposals
    .filter((p) => p.status === "pending")
    .map((p, idx) => ({ p, idx }))
    .sort((a, b) => {
      if (a.p.createdAt === b.p.createdAt) return a.idx - b.idx;
      return a.p.createdAt < b.p.createdAt ? -1 : 1;
    })
    .map((x) => x.p);

  let tripDetailOp: ProposedTripDetails | null = null;
  const additionsByDate = new Map<string, ProposedAddition[]>();
  const undatedAdditions: ProposedAddition[] = [];
  const undatedFlightAdditions: ProposedAddition[] = [];
  const undatedOtherAdditions: ProposedAddition[] = [];
  const editsByItemId = new Map<string, ProposedEdit>();
  const deletesByItemId = new Map<string, ProposedDelete>();
  const checklistOps: ProposedChecklistAddition[] = [];
  const ideaOps: ProposedIdeasAddition[] = [];
  const promoteIdeaOps: ProposedIdeaPromotion[] = [];
  const pendingCountByDate = new Map<string, number>();
  const summarySet = new Set<string>();
  let pendingCount = 0;
  let hasEmailEvidence = false;

  const bumpDate = (date: string | null | undefined) => {
    if (!date) return;
    pendingCountByDate.set(date, (pendingCountByDate.get(date) ?? 0) + 1);
  };

  for (const proposal of ordered) {
    let hasPending = false;
    for (const op of proposal.ops) {
      if (op.status !== "pending") continue;
      // Skip orphaned edits/deletes targeting an item that was manually deleted.
      if ((op.kind === "update_item" || op.kind === "delete_item") && itemDateById && !itemDateById.has(op.itemId)) {
        continue;
      }
      hasPending = true;
      pendingCount += 1;

      if (op.kind === "set_trip_details") {
        tripDetailOp = { proposalId: proposal.id, op };
      } else if (op.kind === "add_item") {
        if (op.emailEvidence) hasEmailEvidence = true;
        const entry: ProposedAddition = { proposalId: proposal.id, op };
        const date = proposedItemDate(op.item);
        if (date) {
          const list = additionsByDate.get(date);
          if (list) list.push(entry);
          else additionsByDate.set(date, [entry]);
          bumpDate(date);
        } else {
          undatedAdditions.push(entry);
          if (op.item.type === "flight") undatedFlightAdditions.push(entry);
          else undatedOtherAdditions.push(entry);
        }
      } else if (op.kind === "update_item") {
        if (op.emailEvidence) hasEmailEvidence = true;
        editsByItemId.set(op.itemId, { proposalId: proposal.id, op });
        bumpDate(itemDateById?.get(op.itemId));
      } else if (op.kind === "delete_item") {
        deletesByItemId.set(op.itemId, { proposalId: proposal.id, op });
        bumpDate(itemDateById?.get(op.itemId));
      } else if (op.kind === "add_checklist_items") {
        checklistOps.push({ proposalId: proposal.id, op });
      } else if (op.kind === "add_ideas") {
        ideaOps.push({ proposalId: proposal.id, op });
      } else if (op.kind === "promote_idea") {
        promoteIdeaOps.push({ proposalId: proposal.id, op });
      }
    }
    if (hasPending && proposal.summary.trim()) {
      summarySet.add(proposal.summary.trim());
    }
  }

  // Sort each day's additions: timed chronologically first, then unscheduled in proposal order.
  for (const [date, list] of additionsByDate.entries()) {
    const { timed, unscheduled } = splitProposedAdditions(list);
    additionsByDate.set(date, [...timed, ...unscheduled]);
  }

  const existingSet = new Set(existingDays);
  const extraDates = [...additionsByDate.keys()].filter((d) => !existingSet.has(d)).sort();

  const counts: ProposalCounts = {
    add: [...additionsByDate.values()].reduce((acc, list) => acc + list.length, 0) + undatedAdditions.length,
    update: editsByItemId.size,
    delete: deletesByItemId.size,
    tripDetails: tripDetailOp ? 1 : 0,
    checklist: checklistOps.reduce((acc, entry) => acc + entry.op.items.length, 0),
    ideas: ideaOps.reduce((acc, entry) => acc + entry.op.items.length, 0),
    promotions: promoteIdeaOps.length,
  };

  // Build visual-order stepper targets: trip details -> dated ops -> undated ops -> ideas/promotions -> checklist.
  const orderedTargets: ProposalTarget[] = [];
  if (tripDetailOp && includeTripDetails) {
    orderedTargets.push({
      opId: tripDetailOp.op.opId,
      kind: "set_trip_details",
      date: null,
      view: "itinerary",
      selector: `[data-trip-proposal-banner="${tripDetailOp.op.opId}"]`,
      label: "Trip detail updates",
    });
  }

  const allDates = new Set<string>([...additionsByDate.keys()]);
  for (const edit of editsByItemId.values()) {
    const d = itemDateById?.get(edit.op.itemId);
    if (d) allDates.add(d);
  }
  for (const del of deletesByItemId.values()) {
    const d = itemDateById?.get(del.op.itemId);
    if (d) allDates.add(d);
  }

  for (const date of [...allDates].sort()) {
    for (const add of additionsByDate.get(date) ?? []) {
      orderedTargets.push({
        opId: add.op.opId,
        kind: "add_item",
        date,
        view: "itinerary",
        selector: `[data-proposed-card="${add.op.opId}"]`,
        label: add.op.item.title,
      });
    }
    for (const edit of editsByItemId.values()) {
      if (itemDateById?.get(edit.op.itemId) === date) {
        orderedTargets.push({
          opId: edit.op.opId,
          kind: "update_item",
          date,
          view: "itinerary",
          selector: `[data-proposed-edit-overlay="${edit.op.opId}"]`,
          label: edit.op.itemTitle,
        });
      }
    }
    for (const del of deletesByItemId.values()) {
      if (itemDateById?.get(del.op.itemId) === date) {
        orderedTargets.push({
          opId: del.op.opId,
          kind: "delete_item",
          date,
          view: "itinerary",
          selector: `[data-proposed-delete-overlay="${del.op.opId}"]`,
          label: del.op.itemTitle,
        });
      }
    }
  }

  for (const edit of editsByItemId.values()) {
    if (!itemDateById?.get(edit.op.itemId)) {
      orderedTargets.push({
        opId: edit.op.opId,
        kind: "update_item",
        date: null,
        view: "itinerary",
        selector: `[data-proposed-edit-overlay="${edit.op.opId}"]`,
        label: edit.op.itemTitle,
      });
    }
  }
  for (const del of deletesByItemId.values()) {
    if (!itemDateById?.get(del.op.itemId)) {
      orderedTargets.push({
        opId: del.op.opId,
        kind: "delete_item",
        date: null,
        view: "itinerary",
        selector: `[data-proposed-delete-overlay="${del.op.opId}"]`,
        label: del.op.itemTitle,
      });
    }
  }
  for (const add of [...undatedFlightAdditions, ...undatedOtherAdditions]) {
    orderedTargets.push({
      opId: add.op.opId,
      kind: "add_item",
      date: null,
      view: "itinerary",
      selector: `[data-proposed-card="${add.op.opId}"]`,
      label: add.op.item.title,
    });
  }
  for (const entry of ideaOps) {
    orderedTargets.push({
      opId: entry.op.opId,
      kind: "add_ideas",
      date: null,
      view: "ideas",
      selector: `[data-proposed-ideas="${entry.op.opId}"]`,
      label: `Proposed ideas (${entry.op.items.length})`,
    });
  }
  for (const entry of promoteIdeaOps) {
    orderedTargets.push({
      opId: entry.op.opId,
      kind: "promote_idea",
      date: entry.op.localDate,
      view: "ideas",
      selector: `[data-proposed-promote="${entry.op.opId}"]`,
      label: `Promote ${entry.op.ideaTitle}`,
    });
  }
  for (const entry of checklistOps) {
    orderedTargets.push({
      opId: entry.op.opId,
      kind: "add_checklist_items",
      date: null,
      view: "prep",
      selector: `[data-proposed-checklist="${entry.op.opId}"]`,
      label: `Proposed packing items (${entry.op.items.length})`,
    });
  }

  return {
    tripDetailOp,
    additionsByDate,
    undatedAdditions,
    undatedFlightAdditions,
    undatedOtherAdditions,
    editsByItemId,
    deletesByItemId,
    checklistOps,
    ideaOps,
    promoteIdeaOps,
    pendingCount,
    counts,
    orderedTargets,
    extraDates,
    pendingCountByDate,
    summaries: [...summarySet],
    hasEmailEvidence,
  };
}
