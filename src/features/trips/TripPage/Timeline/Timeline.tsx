"use client";

import { Fragment, useState } from "react";
import type { ApplyProposalOverride } from "@/shared/ai-chat";
import type { PlanItemDTO, TripIdeaDTO } from "@/shared/dto";
import type { DayFreeWindow } from "@/shared/trip-insights";
import { Button } from "@/components/ui/Button/Button";
import { PlusIcon } from "@/components/ui/Icon/icons";
import { Tag } from "@/components/ui/Tag/Tag";
import { TYPE_LABEL } from "@/lib/format";
import type { AiChatContext } from "@/features/trips/AiChatPanel/AiChatPanel";
import { ProposedCard } from "../ProposedCard/ProposedCard";
import { proposedItemTime, type ProposedAddition, type ProposedDelete, type ProposedEdit } from "../proposal-view";
import type { SunMark } from "./day-sun";
import { EventRow } from "./EventRow/EventRow";
import { rowState } from "./EventRow/row-state";
import styles from "./Timeline.module.css";

type TimelineEntry = { kind: "live"; item: PlanItemDTO } | { kind: "proposed"; addition: ProposedAddition };

const liveTimeKey = (item: PlanItemDTO) =>
  item.flightDetails ? (item.flightDetails.departure.localDateTime?.slice(11, 16) ?? null) : item.localTime;

function mergeTimelineEntries(
  items: PlanItemDTO[],
  proposedAdditions: ProposedAddition[],
  stagedEdits?: Readonly<Record<string, ApplyProposalOverride>>,
): TimelineEntry[] {
  if (proposedAdditions.length === 0) return items.map((item) => ({ kind: "live", item }));
  if (items.length === 0) return proposedAdditions.map((addition) => ({ kind: "proposed", addition }));
  const out: TimelineEntry[] = [];
  let [i, j] = [0, 0];
  while (i < items.length && j < proposedAdditions.length) {
    const add = proposedAdditions[j]!;
    const effItem = stagedEdits?.[add.op.opId]?.item ?? add.op.item;
    const [liveClock, propClock] = [liveTimeKey(items[i]!), proposedItemTime(effItem)];
    if (liveClock && propClock && propClock < liveClock)
      out.push({ kind: "proposed", addition: proposedAdditions[j++]! });
    else out.push({ kind: "live", item: items[i++]! });
  }
  while (i < items.length) out.push({ kind: "live", item: items[i++]! });
  while (j < proposedAdditions.length) out.push({ kind: "proposed", addition: proposedAdditions[j++]! });
  return out;
}

/** Where each sunrise or sunset line goes: before the first entry that starts later, else at the end. */
function sunPlaces(entries: TimelineEntry[], sun: SunMark[], staged?: Readonly<Record<string, ApplyProposalOverride>>) {
  const places = new Map<number, SunMark[]>();
  for (const mark of sun) {
    const later = entries.findIndex((e) => {
      const clock =
        e.kind === "live"
          ? liveTimeKey(e.item)
          : proposedItemTime(staged?.[e.addition.op.opId]?.item ?? e.addition.op.item);
      return Boolean(clock && clock > mark.time);
    });
    const at = later < 0 ? entries.length : later;
    // A sunrise before everything planned divides nothing.
    if (mark.label === "Sunrise" && at === 0) continue;
    places.set(at, [...(places.get(at) ?? []), mark]);
  }
  return places;
}

/** A day's events in time order, with AI proposed additions and overlays in place (CHAT-4). */
export function Timeline({
  items,
  numbers,
  canEdit,
  tripZone,
  tripDates = [],
  menuFor,
  onMenu,
  onOpen,
  onEdit,
  onReview,
  onDuplicate,
  onDelete,
  onShiftTime,
  onMoveToDay,
  onAskAi,
  freeWindows = [],
  freeWindowDate,
  ideas = [],
  onPromoteIdeaAt,
  activeEventId = null,
  today,
  nowMs,
  sun = [],
  onUndoSkip,
  proposedAdditions = [],
  editsByItemId,
  deletesByItemId,
  proposalBusy = false,
  isSharedTrip = false,
  recentCurrencies = [],
  defaultCurrency,
  stagedEdits,
  onStageProposalOverride,
  onAskAiProposal,
  onApplyProposalOp,
  onDismissProposalOp,
}: {
  items: PlanItemDTO[];
  numbers: Map<string, { n: number; need: boolean }> | null;
  canEdit: boolean;
  tripZone: string;
  tripDates?: string[];
  menuFor: string | null;
  onMenu: (id: string | null) => void;
  onOpen: (item: PlanItemDTO) => void;
  onEdit: (item: PlanItemDTO) => void;
  onReview: (item: PlanItemDTO) => void;
  onDuplicate: (item: PlanItemDTO) => void;
  onDelete: (item: PlanItemDTO) => void;
  onShiftTime?: (item: PlanItemDTO, deltaMinutes: number) => void;
  onMoveToDay?: (item: PlanItemDTO, targetDate: string | null) => void;
  onAskAi?: (item: PlanItemDTO) => void;
  freeWindows?: DayFreeWindow[];
  freeWindowDate?: string;
  ideas?: TripIdeaDTO[];
  onPromoteIdeaAt?: (idea: TripIdeaDTO, date: string, time: string) => Promise<string | null>;
  activeEventId?: string | null;
  today: string;
  nowMs: number | null;
  sun?: SunMark[];
  onUndoSkip?: (item: PlanItemDTO) => void;
  proposedAdditions?: ProposedAddition[];
  editsByItemId?: ReadonlyMap<string, ProposedEdit>;
  deletesByItemId?: ReadonlyMap<string, ProposedDelete>;
  proposalBusy?: boolean;
  isSharedTrip?: boolean;
  recentCurrencies?: string[];
  defaultCurrency?: string;
  stagedEdits?: Readonly<Record<string, ApplyProposalOverride>>;
  onStageProposalOverride?: (opId: string, override: ApplyProposalOverride | null) => void;
  onAskAiProposal?: (ctx: AiChatContext) => void;
  onApplyProposalOp?: (
    proposalId: string,
    opId: string,
    override?: ApplyProposalOverride,
  ) => Promise<string | null> | void;
  onDismissProposalOp?: (proposalId: string, opId: string) => void;
}) {
  const [openWindowKey, setOpenWindowKey] = useState<string | null>(null);
  const [promoteBusyId, setPromoteBusyId] = useState<string | null>(null);
  const [promoteError, setPromoteError] = useState<string | null>(null);

  const showProposed = canEdit && Boolean(onApplyProposalOp && onDismissProposalOp);
  const entries = mergeTimelineEntries(items, showProposed ? proposedAdditions : [], stagedEdits);
  if (entries.length === 0) return null;

  const windowByAfterId = new Map(freeWindows.map((w) => [w.afterItemId, w]));

  async function placeIdea(idea: TripIdeaDTO, win: DayFreeWindow) {
    if (!freeWindowDate || !onPromoteIdeaAt || promoteBusyId) return;
    setPromoteError(null);
    setPromoteBusyId(idea.id);
    const err = await onPromoteIdeaAt(idea, freeWindowDate, win.startLocalTime);
    setPromoteBusyId(null);
    if (err) return setPromoteError(err);
    setOpenWindowKey(null);
  }

  const marks = sunPlaces(entries, sun, stagedEdits);
  const sunLines = (at: number) =>
    marks.get(at)?.map((mark) => (
      <li key={mark.label} className={styles.sun} data-sun={mark.label.toLowerCase()}>
        {mark.label} {mark.time}
      </li>
    ));

  return (
    <ul className={styles.timeline} data-timeline>
      {entries.map((entry, index) => {
        if (entry.kind === "proposed") {
          return (
            <Fragment key={`proposed-${entry.addition.proposalId}-${entry.addition.op.opId}`}>
              {sunLines(index)}
              <li className={styles.proposedRow}>
                <ProposedCard
                  proposalId={entry.addition.proposalId}
                  op={entry.addition.op}
                  tripZone={tripZone}
                  busy={proposalBusy}
                  isSharedTrip={isSharedTrip}
                  recentCurrencies={recentCurrencies}
                  defaultCurrency={defaultCurrency}
                  stagedOverride={stagedEdits?.[entry.addition.op.opId]}
                  onStageOverride={onStageProposalOverride}
                  onAskAi={onAskAiProposal}
                  onApply={onApplyProposalOp!}
                  onDismiss={onDismissProposalOp!}
                />
              </li>
            </Fragment>
          );
        }

        const win = windowByAfterId.get(entry.item.id);
        const winKey = win ? `${win.afterItemId}:${win.beforeItemId}` : null;
        const popoverOpen = Boolean(winKey && openWindowKey === winKey);
        const canPickIdeas = Boolean(canEdit && freeWindowDate && onPromoteIdeaAt && ideas.length > 0);

        return (
          <Fragment key={entry.item.id}>
            {sunLines(index)}
            <EventRow
              item={entry.item}
              num={numbers?.get(entry.item.id) ?? null}
              canEdit={canEdit}
              tripZone={tripZone}
              tripDates={tripDates}
              menuOpen={menuFor === entry.item.id}
              onMenu={(o) => onMenu(o ? entry.item.id : null)}
              onOpen={() => onOpen(entry.item)}
              onEdit={() => onEdit(entry.item)}
              onReview={() => onReview(entry.item)}
              onDuplicate={() => onDuplicate(entry.item)}
              onDelete={() => onDelete(entry.item)}
              onShiftTime={onShiftTime ? (delta) => onShiftTime(entry.item, delta) : undefined}
              onMoveToDay={onMoveToDay ? (date) => onMoveToDay(entry.item, date) : undefined}
              onAskAi={onAskAi ? () => onAskAi(entry.item) : undefined}
              selected={activeEventId === entry.item.id}
              state={rowState(entry.item, today, nowMs)}
              onUndoSkip={onUndoSkip ? () => onUndoSkip(entry.item) : undefined}
              pendingEdit={editsByItemId?.get(entry.item.id) ?? null}
              pendingDelete={deletesByItemId?.get(entry.item.id) ?? null}
              proposalBusy={proposalBusy}
              isSharedTrip={isSharedTrip}
              recentCurrencies={recentCurrencies}
              defaultCurrency={defaultCurrency}
              stagedEdits={stagedEdits}
              onStageProposalOverride={onStageProposalOverride}
              onAskAiProposal={onAskAiProposal}
              onApplyProposalOp={onApplyProposalOp}
              onDismissProposalOp={onDismissProposalOp}
            />
            {win ? (
              <li
                className={styles.freeWindowRow}
                data-free-window={win.startLocalTime}
                data-print-hide
                aria-label={`${win.label} from ${win.startLocalTime} to ${win.endLocalTime}`}
              >
                <div className={styles.freeWindowBar}>
                  <span className={styles.freeWindowLabel}>
                    {win.label} · {win.startLocalTime}–{win.endLocalTime}
                  </span>
                  {canPickIdeas ? (
                    <Button
                      variant="quiet"
                      className={styles.pickIdeasBtn}
                      aria-expanded={popoverOpen}
                      data-free-window-promote={win.startLocalTime}
                      onClick={() => {
                        setPromoteError(null);
                        setOpenWindowKey(popoverOpen ? null : winKey);
                      }}
                    >
                      {popoverOpen ? null : <PlusIcon />}
                      {popoverOpen ? "Close" : "Pick from Ideas"}
                    </Button>
                  ) : null}
                </div>
                {popoverOpen && canPickIdeas ? (
                  <div
                    className={styles.ideaPopover}
                    role="region"
                    aria-label="Promote a saved idea into this open window"
                    data-free-window-popover
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.preventDefault();
                        setOpenWindowKey(null);
                      }
                    }}
                  >
                    {promoteError ? (
                      <p className={styles.popoverError} role="alert">
                        {promoteError}
                      </p>
                    ) : null}
                    <ul className={styles.ideaList}>
                      {ideas.map((idea) => (
                        <li key={idea.id} className={styles.ideaOption}>
                          <div className={styles.ideaMeta}>
                            <span className={styles.ideaTitle}>{idea.title}</span>
                            <span className={styles.ideaSub}>
                              <Tag tone="soft">{TYPE_LABEL[idea.type]}</Tag>
                              {idea.location ? <span>{idea.location}</span> : null}
                            </span>
                          </div>
                          <Button
                            variant="outline"
                            className={styles.placeHereBtn}
                            disabled={promoteBusyId !== null}
                            data-place-idea={idea.id}
                            onClick={() => void placeIdea(idea, win)}
                          >
                            {promoteBusyId === idea.id ? "Placing…" : "Place here"}
                          </Button>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </li>
            ) : null}
          </Fragment>
        );
      })}
      {sunLines(entries.length)}
    </ul>
  );
}
