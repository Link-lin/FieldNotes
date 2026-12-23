"use client";

import { Fragment, useState } from "react";
import type { ApplyProposalOverride } from "@/shared/ai-chat";
import type { ItemOutcome, PlanItemDTO, TripIdeaDTO } from "@/shared/dto";
import type { DayFreeWindow } from "@/shared/trip-insights";
import { Button } from "@/components/ui/Button/Button";
import { PlusIcon } from "@/components/ui/Icon/icons";
import { Tag } from "@/components/ui/Tag/Tag";
import { TYPE_LABEL } from "@/lib/format";
import { timeInZone } from "@/shared/time";
import type { AiChatContext } from "@/features/trips/AiChatPanel/AiChatPanel";
import { ProposedCard } from "../ProposedCard/ProposedCard";
import { proposedItemTime, type ProposedAddition, type ProposedDelete, type ProposedEdit } from "../proposal-view";
import type { SunMark } from "@/shared/day-sun";
import type { ListedProblem } from "@/shared/opening-hours";
import type { RainKind } from "@/shared/weather";
import { gapLines, type GapLine } from "./gap-lines";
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
  currentId,
  sun = [],
  onOutcome,
  rain,
  listed,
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
  numbers: Map<string, number> | null;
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
  currentId?: string;
  sun?: SunMark[];
  onOutcome?: (item: PlanItemDTO, outcome: ItemOutcome | null) => void;
  /** The events the rain is due to fall on. */
  rain?: ReadonlyMap<string, RainKind>;
  /** PLAN-13: what an event's listed hours have against its time, by event id. */
  listed?: ReadonlyMap<string, ListedProblem>;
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

  async function placeIdea(idea: TripIdeaDTO, win: DayFreeWindow) {
    if (!freeWindowDate || !onPromoteIdeaAt || promoteBusyId) return;
    setPromoteError(null);
    setPromoteBusyId(idea.id);
    const err = await onPromoteIdeaAt(idea, freeWindowDate, win.startLocalTime);
    setPromoteBusyId(null);
    if (err) return setPromoteError(err);
    setOpenWindowKey(null);
  }

  const clockOf = (e: TimelineEntry) =>
    e.kind === "live"
      ? liveTimeKey(e.item)
      : proposedItemTime(stagedEdits?.[e.addition.op.opId]?.item ?? e.addition.op.item);
  const lines = gapLines(
    entries.map((e) => ({ id: e.kind === "live" ? e.item.id : null, clock: clockOf(e) })),
    sun,
    freeWindows,
    freeWindowDate === today && nowMs !== null ? timeInZone(tripZone, nowMs) : null,
  );
  const canPickIdeas = Boolean(canEdit && freeWindowDate && onPromoteIdeaAt && ideas.length > 0);

  function freeLine(win: DayFreeWindow) {
    const winKey = `${win.afterItemId}:${win.beforeItemId}`;
    const popoverOpen = openWindowKey === winKey;
    return (
      <li key={winKey} className={styles.freeWindowRow} data-free-window={win.startLocalTime} data-print-hide>
        <div className={styles.freeWindowBar}>
          <span className={styles.freeWindowLabel}>
            Free {win.startLocalTime} to {win.endLocalTime}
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
            aria-label="Add a saved idea to this free time"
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
    );
  }
  const gap = (at: number) =>
    lines.get(at)?.map((line: GapLine) =>
      line.kind === "free" ? (
        freeLine(line.window)
      ) : (
        <li key={line.mark.label} className={styles.sun} data-sun={line.mark.label.toLowerCase()}>
          {line.mark.label} {line.time}
        </li>
      ),
    );

  return (
    <ul className={styles.timeline} data-timeline>
      {entries.map((entry, index) => {
        if (entry.kind === "proposed") {
          return (
            <Fragment key={`proposed-${entry.addition.proposalId}-${entry.addition.op.opId}`}>
              {gap(index)}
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

        return (
          <Fragment key={entry.item.id}>
            {gap(index)}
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
              state={rowState(entry.item, today, nowMs, currentId)}
              rain={rain?.get(entry.item.id)}
              listed={listed?.get(entry.item.id)?.note}
              onOutcome={onOutcome ? (outcome) => onOutcome(entry.item, outcome) : undefined}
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
          </Fragment>
        );
      })}
      {gap(entries.length)}
    </ul>
  );
}
