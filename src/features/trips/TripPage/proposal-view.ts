import type {
  AddItemOp,
  AiProposedItem,
  DeleteItemOp,
  SetTripDetailsOp,
  TripProposalDTO,
  UpdateItemOp,
} from "@/shared/ai-chat";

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
  /** Total number of `pending` ops across all `pending` proposals. */
  pendingCount: number;
  /** Sorted unique dates introduced by pending `add_item` ops that are not in `existingDays`. */
  extraDates: string[];
  /** Pending op count per YYYY-MM-DD date (additions on that date plus edits/deletes of items on that date). */
  pendingCountByDate: Map<string, number>;
  /** Unique summaries of proposals that still have at least one pending op. */
  summaries: string[];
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
 * Extracts all pending AI proposal operations grouped for in-place rendering on the trip page (CHAT-4).
 * Ignores non-pending proposals and non-pending ops. When multiple proposals target the same trip
 * details or item id, the latest proposal (by `createdAt`, then array order) wins.
 */
export function buildProposalView(
  pendingProposals: readonly TripProposalDTO[],
  existingDays: readonly string[] = [],
  itemDateById?: ReadonlyMap<string, string | null>,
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
  const pendingCountByDate = new Map<string, number>();
  const summarySet = new Set<string>();
  let pendingCount = 0;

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
        editsByItemId.set(op.itemId, { proposalId: proposal.id, op });
        bumpDate(itemDateById?.get(op.itemId));
      } else if (op.kind === "delete_item") {
        deletesByItemId.set(op.itemId, { proposalId: proposal.id, op });
        bumpDate(itemDateById?.get(op.itemId));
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

  return {
    tripDetailOp,
    additionsByDate,
    undatedAdditions,
    undatedFlightAdditions,
    undatedOtherAdditions,
    editsByItemId,
    deletesByItemId,
    pendingCount,
    extraDates,
    pendingCountByDate,
    summaries: [...summarySet],
  };
}
