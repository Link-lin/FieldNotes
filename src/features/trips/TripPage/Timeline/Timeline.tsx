import type { ApplyProposalOverride } from "@/shared/ai-chat";
import type { PlanItemDTO } from "@/shared/dto";
import { ProposedCard } from "../ProposedCard/ProposedCard";
import { proposedItemTime, type ProposedAddition, type ProposedDelete, type ProposedEdit } from "../proposal-view";
import { EventRow } from "./EventRow/EventRow";
import styles from "./Timeline.module.css";

type Props = {
  items: PlanItemDTO[];
  /** Stop numbers by item id; rows without one get a plain bullet. */
  numbers: Map<string, { n: number; need: boolean }> | null;
  canEdit: boolean;
  tripZone: string;
  menuFor: string | null;
  onMenu: (id: string | null) => void;
  onOpen: (item: PlanItemDTO) => void;
  onEdit: (item: PlanItemDTO) => void;
  onReview: (item: PlanItemDTO) => void;
  onDuplicate: (item: PlanItemDTO) => void;
  onDelete: (item: PlanItemDTO) => void;
  onAskAi?: (item: PlanItemDTO) => void;
  /** Currently open event id (highlighted on the timeline while docked). */
  activeEventId?: string | null;
  /** Pending AI additions belonging to this timeline group (rendered in chronological order when timed). */
  proposedAdditions?: ProposedAddition[];
  editsByItemId?: ReadonlyMap<string, ProposedEdit>;
  deletesByItemId?: ReadonlyMap<string, ProposedDelete>;
  proposalBusy?: boolean;
  isSharedTrip?: boolean;
  recentCurrencies?: string[];
  defaultCurrency?: string;
  onApplyProposalOp?: (
    proposalId: string,
    opId: string,
    override?: ApplyProposalOverride,
  ) => Promise<string | null> | void;
  onDismissProposalOp?: (proposalId: string, opId: string) => void;
};

type TimelineEntry = { kind: "live"; item: PlanItemDTO } | { kind: "proposed"; addition: ProposedAddition };

function liveTimeKey(item: PlanItemDTO): string | null {
  if (item.flightDetails) {
    return item.flightDetails.departure.localDateTime ? item.flightDetails.departure.localDateTime.slice(11, 16) : null;
  }
  return item.localTime;
}

/** Interleaves live items and proposed additions by HH:MM clock time while preserving each list's relative order. */
function mergeTimelineEntries(items: PlanItemDTO[], proposedAdditions: ProposedAddition[]): TimelineEntry[] {
  if (proposedAdditions.length === 0) return items.map((item) => ({ kind: "live", item }));
  if (items.length === 0) return proposedAdditions.map((addition) => ({ kind: "proposed", addition }));

  const out: TimelineEntry[] = [];
  let i = 0;
  let j = 0;
  while (i < items.length && j < proposedAdditions.length) {
    const liveItem = items[i]!;
    const proposed = proposedAdditions[j]!;
    const liveClock = liveTimeKey(liveItem);
    const propClock = proposedItemTime(proposed.op.item);
    if (liveClock && propClock && propClock < liveClock) {
      out.push({ kind: "proposed", addition: proposed });
      j += 1;
    } else {
      out.push({ kind: "live", item: liveItem });
      i += 1;
    }
  }
  while (i < items.length) {
    out.push({ kind: "live", item: items[i]! });
    i += 1;
  }
  while (j < proposedAdditions.length) {
    out.push({ kind: "proposed", addition: proposedAdditions[j]! });
    j += 1;
  }
  return out;
}

/** A vertical line of events in time order, with in-place AI proposed additions and overlays (CHAT-4). */
export function Timeline({
  items,
  numbers,
  canEdit,
  tripZone,
  menuFor,
  onMenu,
  onOpen,
  onEdit,
  onReview,
  onDuplicate,
  onDelete,
  onAskAi,
  activeEventId = null,
  proposedAdditions = [],
  editsByItemId,
  deletesByItemId,
  proposalBusy = false,
  isSharedTrip = false,
  recentCurrencies = [],
  defaultCurrency,
  onApplyProposalOp,
  onDismissProposalOp,
}: Props) {
  const showProposedAdditions = canEdit && Boolean(onApplyProposalOp && onDismissProposalOp);
  const entries = mergeTimelineEntries(items, showProposedAdditions ? proposedAdditions : []);
  if (entries.length === 0) return null;

  return (
    <ul className={styles.timeline} data-timeline>
      {entries.map((entry) =>
        entry.kind === "live" ? (
          <EventRow
            key={entry.item.id}
            item={entry.item}
            num={numbers?.get(entry.item.id) ?? null}
            canEdit={canEdit}
            tripZone={tripZone}
            menuOpen={menuFor === entry.item.id}
            onMenu={(o) => onMenu(o ? entry.item.id : null)}
            onOpen={() => onOpen(entry.item)}
            onEdit={() => onEdit(entry.item)}
            onReview={() => onReview(entry.item)}
            onDuplicate={() => onDuplicate(entry.item)}
            onDelete={() => onDelete(entry.item)}
            onAskAi={onAskAi ? () => onAskAi(entry.item) : undefined}
            selected={activeEventId === entry.item.id}
            pendingEdit={editsByItemId?.get(entry.item.id) ?? null}
            pendingDelete={deletesByItemId?.get(entry.item.id) ?? null}
            proposalBusy={proposalBusy}
            isSharedTrip={isSharedTrip}
            recentCurrencies={recentCurrencies}
            defaultCurrency={defaultCurrency}
            onApplyProposalOp={onApplyProposalOp}
            onDismissProposalOp={onDismissProposalOp}
          />
        ) : (
          <li key={`proposed-${entry.addition.proposalId}-${entry.addition.op.opId}`} className={styles.proposedRow}>
            <ProposedCard
              proposalId={entry.addition.proposalId}
              op={entry.addition.op}
              tripZone={tripZone}
              busy={proposalBusy}
              isSharedTrip={isSharedTrip}
              recentCurrencies={recentCurrencies}
              defaultCurrency={defaultCurrency}
              onApply={onApplyProposalOp!}
              onDismiss={onDismissProposalOp!}
            />
          </li>
        ),
      )}
    </ul>
  );
}
