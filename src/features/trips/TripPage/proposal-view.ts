import type {
  AddChecklistItemsOp,
  AddIdeasOp,
  AddItemOp,
  AiProposedItem,
  DeleteItemOp,
  PromoteIdeaOp,
  ProposalOp,
  SetTripDetailsOp,
  TripProposalDTO,
  UpdateItemOp,
} from "@/shared/ai-chat";
import { fmtDay, fmtShort, plural } from "@/lib/format";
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

export type ProposalOverviewItem = {
  proposalId: string;
  opId: string;
  kind: ProposalOp["kind"];
  label: string;
  badge: string;
  destructive: boolean;
  ownerOnly: boolean;
  selector: string;
  date: string | null;
  view: TripView;
};

export type ProposalOverviewGroup = {
  id: string;
  title: string;
  shortLabel: string;
  subtitle: string;
  items: ProposalOverviewItem[];
  applicableItems: ProposalOverviewItem[];
  hasDestructive: boolean;
};

export type DateGroupLabel = string | { title: string; shortLabel?: string };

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
  /** CHAT-11: Grouped pending ops for the ProposalBar Overview drawer. */
  overviewGroups: ProposalOverviewGroup[];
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

function formatItineraryGroupSub(addCount: number, editCount: number, deleteCount: number): string {
  return [
    addCount > 0 ? `+${addCount} new` : null,
    editCount > 0 ? plural(editCount, "edit") : null,
    deleteCount > 0 ? plural(deleteCount, "delete") : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * Extracts all pending AI proposal operations grouped for in-place rendering on the trip page (CHAT-4, PREP-3, IDEA-2, CHAT-11).
 * Ignores non-pending proposals and non-pending ops. When multiple proposals target the same trip
 * details or item id, the latest proposal (by `createdAt`, then array order) wins.
 */
export function buildProposalView(
  pendingProposals: readonly TripProposalDTO[],
  existingDays: readonly string[] = [],
  itemDateById?: ReadonlyMap<string, string | null>,
  includeTripDetails = true,
  formatDateLabel: (date: string) => DateGroupLabel = fmtDay,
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
        if (op.emailEvidence || op.uploadEvidence) hasEmailEvidence = true;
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
        if (op.emailEvidence || op.uploadEvidence) hasEmailEvidence = true;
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

  // Build visual-order stepper targets and grouped overview items: trip details -> dated ops -> undated ops -> ideas/promotions -> checklist.
  const orderedTargets: ProposalTarget[] = [];
  const overviewGroups: ProposalOverviewGroup[] = [];

  if (tripDetailOp) {
    if (includeTripDetails) {
      orderedTargets.push({
        opId: tripDetailOp.op.opId,
        kind: "set_trip_details",
        date: null,
        view: "itinerary",
        selector: `[data-trip-proposal-banner="${tripDetailOp.op.opId}"]`,
        label: "Trip detail updates",
      });
    }

    const changed: string[] = [];
    if (tripDetailOp.op.title !== undefined) changed.push("title");
    if (tripDetailOp.op.destination !== undefined) changed.push("destination");
    if (tripDetailOp.op.startDate !== undefined || tripDetailOp.op.endDate !== undefined) changed.push("dates");
    if (tripDetailOp.op.timeZone !== undefined) changed.push("time zone");
    if (tripDetailOp.op.budget !== undefined) changed.push("budget");

    const tdItem: ProposalOverviewItem = {
      proposalId: tripDetailOp.proposalId,
      opId: tripDetailOp.op.opId,
      kind: "set_trip_details",
      label: "Trip detail updates",
      badge: "Trip",
      destructive: false,
      ownerOnly: true,
      selector: `[data-trip-proposal-banner="${tripDetailOp.op.opId}"]`,
      date: null,
      view: "itinerary",
    };
    overviewGroups.push({
      id: "trip-details",
      title: "Trip details",
      shortLabel: "Trip details",
      subtitle: changed.length > 0 ? changed.join(" · ") : "Trip settings",
      items: [tdItem],
      applicableItems: includeTripDetails ? [tdItem] : [],
      hasDestructive: false,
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
    const dayOverviewItems: ProposalOverviewItem[] = [];
    let addCount = 0;
    let editCount = 0;
    let deleteCount = 0;

    for (const add of additionsByDate.get(date) ?? []) {
      const selector = `[data-proposed-card="${add.op.opId}"]`;
      orderedTargets.push({
        opId: add.op.opId,
        kind: "add_item",
        date,
        view: "itinerary",
        selector,
        label: add.op.item.title,
      });
      dayOverviewItems.push({
        proposalId: add.proposalId,
        opId: add.op.opId,
        kind: "add_item",
        label: add.op.item.title,
        badge: "New",
        destructive: false,
        ownerOnly: false,
        selector,
        date,
        view: "itinerary",
      });
      addCount += 1;
    }
    for (const edit of editsByItemId.values()) {
      if (itemDateById?.get(edit.op.itemId) === date) {
        const selector = `[data-proposed-edit-overlay="${edit.op.opId}"]`;
        orderedTargets.push({
          opId: edit.op.opId,
          kind: "update_item",
          date,
          view: "itinerary",
          selector,
          label: edit.op.itemTitle,
        });
        dayOverviewItems.push({
          proposalId: edit.proposalId,
          opId: edit.op.opId,
          kind: "update_item",
          label: edit.op.itemTitle,
          badge: "Edit",
          destructive: false,
          ownerOnly: false,
          selector,
          date,
          view: "itinerary",
        });
        editCount += 1;
      }
    }
    for (const del of deletesByItemId.values()) {
      if (itemDateById?.get(del.op.itemId) === date) {
        const selector = `[data-proposed-delete-overlay="${del.op.opId}"]`;
        orderedTargets.push({
          opId: del.op.opId,
          kind: "delete_item",
          date,
          view: "itinerary",
          selector,
          label: del.op.itemTitle,
        });
        dayOverviewItems.push({
          proposalId: del.proposalId,
          opId: del.op.opId,
          kind: "delete_item",
          label: del.op.itemTitle,
          badge: "Remove",
          destructive: true,
          ownerOnly: false,
          selector,
          date,
          view: "itinerary",
        });
        deleteCount += 1;
      }
    }

    if (dayOverviewItems.length > 0) {
      const formatted = formatDateLabel(date);
      const title = typeof formatted === "string" ? formatted : formatted.title;
      const shortLabel = typeof formatted === "string" ? fmtShort(date) : (formatted.shortLabel ?? fmtShort(date));
      overviewGroups.push({
        id: `day:${date}`,
        title,
        shortLabel,
        subtitle: formatItineraryGroupSub(addCount, editCount, deleteCount),
        items: dayOverviewItems,
        applicableItems: dayOverviewItems,
        hasDestructive: deleteCount > 0,
      });
    }
  }

  const undatedOverviewItems: ProposalOverviewItem[] = [];
  let undatedAddCount = 0;
  let undatedEditCount = 0;
  let undatedDeleteCount = 0;

  for (const edit of editsByItemId.values()) {
    if (!itemDateById?.get(edit.op.itemId)) {
      const selector = `[data-proposed-edit-overlay="${edit.op.opId}"]`;
      orderedTargets.push({
        opId: edit.op.opId,
        kind: "update_item",
        date: null,
        view: "itinerary",
        selector,
        label: edit.op.itemTitle,
      });
      undatedOverviewItems.push({
        proposalId: edit.proposalId,
        opId: edit.op.opId,
        kind: "update_item",
        label: edit.op.itemTitle,
        badge: "Edit",
        destructive: false,
        ownerOnly: false,
        selector,
        date: null,
        view: "itinerary",
      });
      undatedEditCount += 1;
    }
  }
  for (const del of deletesByItemId.values()) {
    if (!itemDateById?.get(del.op.itemId)) {
      const selector = `[data-proposed-delete-overlay="${del.op.opId}"]`;
      orderedTargets.push({
        opId: del.op.opId,
        kind: "delete_item",
        date: null,
        view: "itinerary",
        selector,
        label: del.op.itemTitle,
      });
      undatedOverviewItems.push({
        proposalId: del.proposalId,
        opId: del.op.opId,
        kind: "delete_item",
        label: del.op.itemTitle,
        badge: "Remove",
        destructive: true,
        ownerOnly: false,
        selector,
        date: null,
        view: "itinerary",
      });
      undatedDeleteCount += 1;
    }
  }
  for (const add of [...undatedFlightAdditions, ...undatedOtherAdditions]) {
    const selector = `[data-proposed-card="${add.op.opId}"]`;
    orderedTargets.push({
      opId: add.op.opId,
      kind: "add_item",
      date: null,
      view: "itinerary",
      selector,
      label: add.op.item.title,
    });
    undatedOverviewItems.push({
      proposalId: add.proposalId,
      opId: add.op.opId,
      kind: "add_item",
      label: add.op.item.title,
      badge: "New",
      destructive: false,
      ownerOnly: false,
      selector,
      date: null,
      view: "itinerary",
    });
    undatedAddCount += 1;
  }
  if (undatedOverviewItems.length > 0) {
    overviewGroups.push({
      id: "undated",
      title: "Undated",
      shortLabel: "Undated",
      subtitle: formatItineraryGroupSub(undatedAddCount, undatedEditCount, undatedDeleteCount),
      items: undatedOverviewItems,
      applicableItems: undatedOverviewItems,
      hasDestructive: undatedDeleteCount > 0,
    });
  }

  const ideasOverviewItems: ProposalOverviewItem[] = [];
  let ideaItemCount = 0;
  for (const entry of ideaOps) {
    const selector = `[data-proposed-ideas="${entry.op.opId}"]`;
    const label = `Proposed ideas (${entry.op.items.length})`;
    orderedTargets.push({
      opId: entry.op.opId,
      kind: "add_ideas",
      date: null,
      view: "ideas",
      selector,
      label,
    });
    ideasOverviewItems.push({
      proposalId: entry.proposalId,
      opId: entry.op.opId,
      kind: "add_ideas",
      label: `+${plural(entry.op.items.length, "idea")}`,
      badge: "Ideas",
      destructive: false,
      ownerOnly: false,
      selector,
      date: null,
      view: "ideas",
    });
    ideaItemCount += entry.op.items.length;
  }
  for (const entry of promoteIdeaOps) {
    const selector = `[data-proposed-promote="${entry.op.opId}"]`;
    orderedTargets.push({
      opId: entry.op.opId,
      kind: "promote_idea",
      date: entry.op.localDate,
      view: "ideas",
      selector,
      label: `Promote ${entry.op.ideaTitle}`,
    });
    ideasOverviewItems.push({
      proposalId: entry.proposalId,
      opId: entry.op.opId,
      kind: "promote_idea",
      label: entry.op.ideaTitle,
      badge: "Promote",
      destructive: false,
      ownerOnly: false,
      selector,
      date: entry.op.localDate,
      view: "ideas",
    });
  }
  if (ideasOverviewItems.length > 0) {
    overviewGroups.push({
      id: "ideas",
      title: "Ideas",
      shortLabel: "Ideas",
      subtitle: [
        ideaItemCount > 0 ? `+${plural(ideaItemCount, "idea")}` : null,
        promoteIdeaOps.length > 0 ? plural(promoteIdeaOps.length, "promotion") : null,
      ]
        .filter(Boolean)
        .join(" · "),
      items: ideasOverviewItems,
      applicableItems: ideasOverviewItems,
      hasDestructive: false,
    });
  }

  const prepOverviewItems: ProposalOverviewItem[] = [];
  let prepItemCount = 0;
  for (const entry of checklistOps) {
    const selector = `[data-proposed-checklist="${entry.op.opId}"]`;
    const label = `Proposed packing items (${entry.op.items.length})`;
    orderedTargets.push({
      opId: entry.op.opId,
      kind: "add_checklist_items",
      date: null,
      view: "prep",
      selector,
      label,
    });
    prepOverviewItems.push({
      proposalId: entry.proposalId,
      opId: entry.op.opId,
      kind: "add_checklist_items",
      label: `+${plural(entry.op.items.length, "packing item")}`,
      badge: "Prep",
      destructive: false,
      ownerOnly: false,
      selector,
      date: null,
      view: "prep",
    });
    prepItemCount += entry.op.items.length;
  }
  if (prepOverviewItems.length > 0) {
    overviewGroups.push({
      id: "prep",
      title: "Prep checklist",
      shortLabel: "Prep",
      subtitle: `+${plural(prepItemCount, "packing item")}`,
      items: prepOverviewItems,
      applicableItems: prepOverviewItems,
      hasDestructive: false,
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
    overviewGroups,
    extraDates,
    pendingCountByDate,
    summaries: [...summarySet],
    hasEmailEvidence,
  };
}
