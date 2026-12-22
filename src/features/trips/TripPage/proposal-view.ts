import type {
  AddChecklistItemsOp,
  AddIdeasOp,
  AddItemOp,
  AiProposedItem,
  ApplyProposalOverride,
  DeleteItemOp,
  PromoteIdeaOp,
  ProposalOp,
  SetTripDetailsOp,
  TripProposalDTO,
  UpdateItemOp,
} from "@/shared/ai-chat";
import { fmtDay, fmtShort, plural } from "@/lib/format";
import type { TripView } from "./TripViewNav/TripViewNav";

export type ProposedTripDetails = { proposalId: string; op: SetTripDetailsOp };
export type ProposedAddition = { proposalId: string; op: AddItemOp };
export type ProposedEdit = { proposalId: string; op: UpdateItemOp };
export type ProposedDelete = { proposalId: string; op: DeleteItemOp };
export type ProposedChecklistAddition = { proposalId: string; op: AddChecklistItemsOp };
export type ProposedIdeasAddition = { proposalId: string; op: AddIdeasOp };
export type ProposedIdeaPromotion = { proposalId: string; op: PromoteIdeaOp };

export type ProposalTarget = {
  proposalId: string;
  opId: string;
  kind: ProposalOp["kind"];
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
  tripDetailOp: ProposedTripDetails | null;
  additionsByDate: Map<string, ProposedAddition[]>;
  undatedAdditions: ProposedAddition[];
  undatedFlightAdditions: ProposedAddition[];
  undatedOtherAdditions: ProposedAddition[];
  editsByItemId: Map<string, ProposedEdit>;
  deletesByItemId: Map<string, ProposedDelete>;
  checklistOps: ProposedChecklistAddition[];
  ideaOps: ProposedIdeasAddition[];
  promoteIdeaOps: ProposedIdeaPromotion[];
  pendingCount: number;
  counts: ProposalCounts;
  orderedTargets: ProposalTarget[];
  overviewGroups: ProposalOverviewGroup[];
  extraDates: string[];
  pendingCountByDate: Map<string, number>;
  summaries: string[];
  hasEmailEvidence: boolean;
};

export function proposedItemDate(item: AiProposedItem): string | null {
  return item.type === "flight"
    ? item.departure.localDateTime
      ? item.departure.localDateTime.slice(0, 10)
      : item.plannedDepartureDate
    : item.localDate;
}

export function proposedItemTime(item: AiProposedItem): string | null {
  return item.type === "flight"
    ? item.departure.localDateTime
      ? item.departure.localDateTime.slice(11, 16)
      : null
    : item.localTime;
}

export function splitProposedAdditions(
  additions: readonly ProposedAddition[],
  stagedEdits?: Readonly<Record<string, ApplyProposalOverride>>,
): {
  timed: ProposedAddition[];
  unscheduled: ProposedAddition[];
} {
  const timed: ProposedAddition[] = [];
  const unscheduled: ProposedAddition[] = [];
  const timeOf = (entry: ProposedAddition) => proposedItemTime(stagedEdits?.[entry.op.opId]?.item ?? entry.op.item);
  for (const entry of additions) {
    if (timeOf(entry)) timed.push(entry);
    else unscheduled.push(entry);
  }
  timed.sort((a, b) => (timeOf(a) ?? "").localeCompare(timeOf(b) ?? ""));
  return { timed, unscheduled };
}

function formatItinerarySub(add: number, edit: number, del: number): string {
  return [
    add > 0 ? `+${add} new` : null,
    edit > 0 ? plural(edit, "edit") : null,
    del > 0 ? plural(del, "delete") : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Extracts all pending AI proposal ops grouped for in-place rendering on the trip page (CHAT-4, PREP-3, IDEA-2, CHAT-11). */
export function buildProposalView(
  pendingProposals: readonly TripProposalDTO[],
  existingDays: readonly string[] = [],
  itemDateById?: ReadonlyMap<string, string | null>,
  includeTripDetails = true,
  formatDateLabel: (date: string) => DateGroupLabel = fmtDay,
  stagedEdits: Readonly<Record<string, ApplyProposalOverride>> = {},
): ProposalView {
  const ordered = pendingProposals
    .filter((p) => p.status === "pending")
    .map((p, idx) => ({ p, idx }))
    .sort((a, b) => a.p.createdAt.localeCompare(b.p.createdAt) || a.idx - b.idx)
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
    if (date) pendingCountByDate.set(date, (pendingCountByDate.get(date) ?? 0) + 1);
  };

  for (const proposal of ordered) {
    let hasPending = false;
    for (const op of proposal.ops) {
      if (op.status !== "pending") continue;
      if ((op.kind === "update_item" || op.kind === "delete_item") && itemDateById && !itemDateById.has(op.itemId)) {
        continue;
      }
      hasPending = true;
      pendingCount += 1;
      if (op.kind === "set_trip_details") tripDetailOp = { proposalId: proposal.id, op };
      else if (op.kind === "add_item") {
        if (op.emailEvidence || op.uploadEvidence) hasEmailEvidence = true;
        const entry: ProposedAddition = { proposalId: proposal.id, op };
        const effItem = stagedEdits[op.opId]?.item ?? op.item;
        const date = proposedItemDate(effItem);
        if (date) {
          additionsByDate.set(date, [...(additionsByDate.get(date) ?? []), entry]);
          bumpDate(date);
        } else {
          undatedAdditions.push(entry);
          (effItem.type === "flight" ? undatedFlightAdditions : undatedOtherAdditions).push(entry);
        }
      } else if (op.kind === "update_item" || op.kind === "delete_item") {
        if (op.kind === "update_item" && (op.emailEvidence || op.uploadEvidence)) hasEmailEvidence = true;
        (op.kind === "update_item" ? editsByItemId : deletesByItemId).set(op.itemId, {
          proposalId: proposal.id,
          op,
        } as never);
        bumpDate(itemDateById?.get(op.itemId));
      } else if (op.kind === "add_checklist_items") checklistOps.push({ proposalId: proposal.id, op });
      else if (op.kind === "add_ideas") ideaOps.push({ proposalId: proposal.id, op });
      else if (op.kind === "promote_idea") promoteIdeaOps.push({ proposalId: proposal.id, op });
    }
    if (hasPending && proposal.summary.trim()) summarySet.add(proposal.summary.trim());
  }

  for (const [date, list] of additionsByDate.entries()) {
    const { timed, unscheduled } = splitProposedAdditions(list, stagedEdits);
    additionsByDate.set(date, [...timed, ...unscheduled]);
  }

  const existingSet = new Set(existingDays);
  const extraDates = [...additionsByDate.keys()].filter((d) => !existingSet.has(d)).sort();
  const counts: ProposalCounts = {
    add: [...additionsByDate.values()].reduce((acc, list) => acc + list.length, 0) + undatedAdditions.length,
    update: editsByItemId.size,
    delete: deletesByItemId.size,
    tripDetails: tripDetailOp ? 1 : 0,
    checklist: checklistOps.reduce(
      (acc, entry) => acc + (stagedEdits[entry.op.opId]?.checklistItems?.length ?? entry.op.items.length),
      0,
    ),
    ideas: ideaOps.reduce(
      (acc, entry) => acc + (stagedEdits[entry.op.opId]?.ideas?.length ?? entry.op.items.length),
      0,
    ),
    promotions: promoteIdeaOps.length,
  };

  const orderedTargets: ProposalTarget[] = [];
  const overviewGroups: ProposalOverviewGroup[] = [];

  const pushTargetAndItem = (
    bucket: ProposalOverviewItem[],
    entry: {
      proposalId: string;
      opId: string;
      kind: ProposalOp["kind"];
      date: string | null;
      view: TripView;
      selector: string;
      targetLabel: string;
      itemLabel?: string;
      badge: string;
      destructive?: boolean;
      ownerOnly?: boolean;
      skipTarget?: boolean;
    },
  ) => {
    if (!entry.skipTarget) {
      orderedTargets.push({
        proposalId: entry.proposalId,
        opId: entry.opId,
        kind: entry.kind,
        date: entry.date,
        view: entry.view,
        selector: entry.selector,
        label: entry.targetLabel,
      });
    }
    bucket.push({
      proposalId: entry.proposalId,
      opId: entry.opId,
      kind: entry.kind,
      label: entry.itemLabel ?? entry.targetLabel,
      badge: entry.badge,
      destructive: Boolean(entry.destructive),
      ownerOnly: Boolean(entry.ownerOnly),
      selector: entry.selector,
      date: entry.date,
      view: entry.view,
    });
  };

  if (tripDetailOp) {
    const { op, proposalId } = tripDetailOp;
    const td = stagedEdits[op.opId]?.tripDetails ?? op;
    const changed = [
      td.title !== undefined && "title",
      td.destination !== undefined && "destination",
      (td.startDate !== undefined || td.endDate !== undefined) && "dates",
      td.timeZone !== undefined && "time zone",
      td.budget !== undefined && "budget",
    ].filter((x): x is string => Boolean(x));
    const bucket: ProposalOverviewItem[] = [];
    pushTargetAndItem(bucket, {
      proposalId,
      opId: op.opId,
      kind: "set_trip_details",
      date: null,
      view: "itinerary",
      selector: `[data-trip-proposal-banner="${op.opId}"]`,
      targetLabel: "Trip detail updates",
      badge: "Trip",
      ownerOnly: true,
      skipTarget: !includeTripDetails,
    });
    overviewGroups.push({
      id: "trip-details",
      title: "Trip details",
      shortLabel: "Trip details",
      subtitle: changed.length > 0 ? changed.join(" · ") : "Trip settings",
      items: bucket,
      applicableItems: includeTripDetails ? bucket : [],
      hasDestructive: false,
    });
  }

  const allDates = new Set<string>(additionsByDate.keys());
  for (const edit of editsByItemId.values()) {
    const d = itemDateById?.get(edit.op.itemId);
    if (d) allDates.add(d);
  }
  for (const del of deletesByItemId.values()) {
    const d = itemDateById?.get(del.op.itemId);
    if (d) allDates.add(d);
  }

  const pushItineraryGroup = (date: string | null, adds: ProposedAddition[], editsFirst: boolean) => {
    const bucket: ProposalOverviewItem[] = [];
    let addCount = 0;
    let editCount = 0;
    let delCount = 0;
    const addPush = (a: ProposedAddition) => {
      const effItem = stagedEdits[a.op.opId]?.item ?? a.op.item;
      pushTargetAndItem(bucket, {
        proposalId: a.proposalId,
        opId: a.op.opId,
        kind: "add_item",
        date,
        view: "itinerary",
        selector: `[data-proposed-card="${a.op.opId}"]`,
        targetLabel: effItem.title,
        badge: "New",
      });
      addCount += 1;
    };
    const matchDate = (itemId: string) => (date ? itemDateById?.get(itemId) === date : !itemDateById?.get(itemId));
    const editPush = () => {
      for (const e of editsByItemId.values()) {
        if (!matchDate(e.op.itemId)) continue;
        const effTitle = stagedEdits[e.op.opId]?.patch?.title ?? e.op.itemTitle;
        pushTargetAndItem(bucket, {
          proposalId: e.proposalId,
          opId: e.op.opId,
          kind: "update_item",
          date,
          view: "itinerary",
          selector: `[data-proposed-edit-overlay="${e.op.opId}"]`,
          targetLabel: effTitle,
          badge: "Edit",
        });
        editCount += 1;
      }
      for (const d of deletesByItemId.values()) {
        if (!matchDate(d.op.itemId)) continue;
        pushTargetAndItem(bucket, {
          proposalId: d.proposalId,
          opId: d.op.opId,
          kind: "delete_item",
          date,
          view: "itinerary",
          selector: `[data-proposed-delete-overlay="${d.op.opId}"]`,
          targetLabel: d.op.itemTitle,
          badge: "Remove",
          destructive: true,
        });
        delCount += 1;
      }
    };

    if (editsFirst) {
      editPush();
      adds.forEach(addPush);
    } else {
      adds.forEach(addPush);
      editPush();
    }
    if (bucket.length === 0) return;

    const formatted = date ? formatDateLabel(date) : null;
    overviewGroups.push({
      id: date ? `day:${date}` : "undated",
      title: date ? (typeof formatted === "string" ? formatted : formatted!.title) : "Undated",
      shortLabel: date
        ? typeof formatted === "string"
          ? fmtShort(date)
          : (formatted!.shortLabel ?? fmtShort(date))
        : "Undated",
      subtitle: formatItinerarySub(addCount, editCount, delCount),
      items: bucket,
      applicableItems: bucket,
      hasDestructive: delCount > 0,
    });
  };

  for (const date of [...allDates].sort()) pushItineraryGroup(date, additionsByDate.get(date) ?? [], false);
  pushItineraryGroup(null, [...undatedFlightAdditions, ...undatedOtherAdditions], true);

  const ideasBucket: ProposalOverviewItem[] = [];
  let ideaCount = 0;
  for (const entry of ideaOps) {
    const effLen = stagedEdits[entry.op.opId]?.ideas?.length ?? entry.op.items.length;
    pushTargetAndItem(ideasBucket, {
      proposalId: entry.proposalId,
      opId: entry.op.opId,
      kind: "add_ideas",
      date: null,
      view: "ideas",
      selector: `[data-proposed-ideas="${entry.op.opId}"]`,
      targetLabel: `Proposed ideas (${effLen})`,
      itemLabel: `+${plural(effLen, "idea")}`,
      badge: "Ideas",
    });
    ideaCount += effLen;
  }
  for (const entry of promoteIdeaOps) {
    const promoOv = stagedEdits[entry.op.opId]?.promoteIdea;
    const effDate = promoOv?.localDate !== undefined ? promoOv.localDate : entry.op.localDate;
    pushTargetAndItem(ideasBucket, {
      proposalId: entry.proposalId,
      opId: entry.op.opId,
      kind: "promote_idea",
      date: effDate,
      view: "ideas",
      selector: `[data-proposed-promote="${entry.op.opId}"]`,
      targetLabel: `Add ${entry.op.ideaTitle} to a day`,
      itemLabel: entry.op.ideaTitle,
      badge: "Add to a day",
    });
  }
  if (ideasBucket.length > 0) {
    overviewGroups.push({
      id: "ideas",
      title: "Ideas",
      shortLabel: "Ideas",
      subtitle: [
        ideaCount > 0 ? `+${plural(ideaCount, "idea")}` : null,
        promoteIdeaOps.length > 0 ? plural(promoteIdeaOps.length, "idea") + " to add to a day" : null,
      ]
        .filter(Boolean)
        .join(" · "),
      items: ideasBucket,
      applicableItems: ideasBucket,
      hasDestructive: false,
    });
  }

  const prepBucket: ProposalOverviewItem[] = [];
  let prepCount = 0;
  for (const entry of checklistOps) {
    const effLen = stagedEdits[entry.op.opId]?.checklistItems?.length ?? entry.op.items.length;
    pushTargetAndItem(prepBucket, {
      proposalId: entry.proposalId,
      opId: entry.op.opId,
      kind: "add_checklist_items",
      date: null,
      view: "prep",
      selector: `[data-proposed-checklist="${entry.op.opId}"]`,
      targetLabel: `Proposed packing items (${effLen})`,
      itemLabel: `+${plural(effLen, "packing item")}`,
      badge: "Prep",
    });
    prepCount += effLen;
  }
  if (prepBucket.length > 0) {
    overviewGroups.push({
      id: "prep",
      title: "Prep checklist",
      shortLabel: "Prep",
      subtitle: `+${plural(prepCount, "packing item")}`,
      items: prepBucket,
      applicableItems: prepBucket,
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
