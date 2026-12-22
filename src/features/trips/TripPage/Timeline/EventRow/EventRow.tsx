"use client";

import { useState } from "react";
import type { ApplyProposalOverride } from "@/shared/ai-chat";
import type { PlanItemDTO } from "@/shared/dto";
import { isAiDraft } from "@/shared/drafts";
import { shiftLocalTime } from "@/shared/quick-add";
import {
  CalendarIcon,
  CheckIcon,
  ClockIcon,
  CopyIcon,
  DotsIcon,
  EditIcon,
  SparkleIcon,
  TrashIcon,
} from "@/components/ui/Icon/icons";
import { Menu, MenuItem } from "@/components/ui/Menu/Menu";
import { useCopyFeedback } from "@/lib/clipboard";
import { fmtDay, priceText } from "@/lib/format";
import { StopNumber } from "@/features/trips/StopNumber/StopNumber";
import { durationText } from "@/shared/trip-insights";
import { FlightCard } from "@/features/trips/FlightCard/FlightCard";
import type { AiChatContext } from "@/features/trips/AiChatPanel/AiChatPanel";
import type { ProposedDelete, ProposedEdit } from "../../proposal-view";
import { ProposedDeleteOverlay, ProposedEditOverlay } from "../../ProposedCard/ProposedCard";
import type { RowState } from "./row-state";
import styles from "./EventRow.module.css";

/** One timeline row: time and length, title and place, booking state and price, and the event menu. */
export function EventRow({
  item,
  num,
  canEdit,
  tripZone,
  tripDates = [],
  menuOpen,
  onMenu,
  onOpen,
  onEdit,
  onReview,
  onDuplicate,
  onDelete,
  onShiftTime,
  onMoveToDay,
  onAskAi,
  selected = false,
  state = null,
  onUndoSkip,
  pendingEdit = null,
  pendingDelete = null,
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
  item: PlanItemDTO;
  num: { n: number; need: boolean } | null;
  canEdit: boolean;
  tripZone: string;
  tripDates?: string[];
  menuOpen: boolean;
  onMenu: (open: boolean) => void;
  onOpen: () => void;
  onEdit: () => void;
  onReview: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onShiftTime?: (deltaMinutes: number) => void;
  onMoveToDay?: (targetDate: string | null) => void;
  onAskAi?: () => void;
  selected?: boolean;
  state?: RowState;
  onUndoSkip?: () => void;
  pendingEdit?: ProposedEdit | null;
  pendingDelete?: ProposedDelete | null;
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
  const [pickingDay, setPickingDay] = useState(false);
  const [prevMenuOpen, setPrevMenuOpen] = useState(menuOpen);
  if (menuOpen !== prevMenuOpen) {
    setPrevMenuOpen(menuOpen);
    if (!menuOpen && pickingDay) setPickingDay(false);
  }
  const { status: copyStatus, copy } = useCopyFeedback();

  const f = item.flightDetails;
  const isPendingOptimistic = item.id.startsWith("optimistic-");
  const draft = isAiDraft(item);
  const showOverlays =
    canEdit && Boolean(onApplyProposalOp && onDismissProposalOp) && Boolean(pendingEdit || pendingDelete);
  const clock = f ? (f.departure.localDateTime?.slice(11) ?? null) : item.localTime;
  const zone = f ? f.departure.timeZone : item.timeZone;
  /* A time in another zone says which, by its city. */
  const otherZone = clock && zone && zone !== tripZone ? zone : null;
  const length = !f && item.localTime ? durationText(item.type, item.durationMinutes) : null;
  const moveDays = !f ? tripDates.filter((d) => d !== item.localDate) : [];
  const showMoveToDay = !f && Boolean(onMoveToDay) && (moveDays.length > 0 || item.localDate !== null);
  const moveToDay = (target: string | null) => {
    setPickingDay(false);
    onMenu(false);
    onMoveToDay?.(target);
  };

  const refBadge =
    item.bookingStatus === "booked" && item.confirmationRef ? (
      <button
        type="button"
        className={styles.refBadge}
        data-copy-ref={item.id}
        data-print-hide
        aria-label={`Copy confirmation reference ${item.confirmationRef}`}
        onClick={(e) => {
          e.stopPropagation();
          void copy(item.confirmationRef!);
        }}
      >
        <CopyIcon />
        <span>
          {copyStatus === "copied"
            ? "Copied"
            : copyStatus === "error"
              ? "Couldn’t copy"
              : `Ref: ${item.confirmationRef}`}
        </span>
      </button>
    ) : null;

  return (
    <li
      className={styles.event}
      data-hl={item.id}
      data-numbered={!!num}
      data-editable={canEdit}
      data-menu-open={menuOpen}
      data-selected={selected ? "true" : undefined}
      data-proposed-edit={pendingEdit ? "true" : undefined}
      data-proposed-delete={pendingDelete ? "true" : undefined}
      data-state={state ?? undefined}
    >
      <button
        type="button"
        className={styles.open}
        data-details={item.id}
        disabled={isPendingOptimistic}
        aria-haspopup="dialog"
        aria-current={selected ? "true" : undefined}
        aria-label={`Details for ${item.title}`}
        onClick={isPendingOptimistic ? undefined : onOpen}
      />
      {canEdit && !isPendingOptimistic ? (
        <div className={styles.menu} data-print-hide>
          <Menu
            popupClassName={styles.popup}
            open={menuOpen}
            onOpenChange={onMenu}
            trigger={(props) => (
              <button
                className={styles.kebab}
                type="button"
                data-menu={item.id}
                aria-label={`Actions for ${item.title}`}
                {...props}
              >
                <DotsIcon />
              </button>
            )}
          >
            {pickingDay && showMoveToDay ? (
              <>
                <MenuItem
                  onClick={(e) => {
                    e.stopPropagation();
                    setPickingDay(false);
                  }}
                >
                  ← Back
                </MenuItem>
                {moveDays.map((d) => (
                  <MenuItem key={d} data-move-day={d} onClick={() => moveToDay(d)}>
                    Day {tripDates.indexOf(d) + 1} · {fmtDay(d)}
                  </MenuItem>
                ))}
                {item.localDate !== null ? (
                  <MenuItem data-move-day="undated" onClick={() => moveToDay(null)}>
                    Undated
                  </MenuItem>
                ) : null}
              </>
            ) : (
              <>
                <MenuItem icon={<EditIcon />} onClick={onEdit}>
                  Edit event
                </MenuItem>
                {!f && item.localTime && onShiftTime
                  ? ([-30, 30] as const).map((delta) => (
                      <MenuItem
                        key={delta}
                        icon={<ClockIcon />}
                        disabled={!shiftLocalTime(item.localTime!, delta)}
                        data-shift-time={delta > 0 ? "+30" : "-30"}
                        onClick={() => onShiftTime(delta)}
                      >
                        {delta > 0 ? "+30 min" : "−30 min"}
                      </MenuItem>
                    ))
                  : null}
                {showMoveToDay ? (
                  <MenuItem
                    icon={<CalendarIcon />}
                    data-move-day-open
                    onClick={(e) => {
                      e.stopPropagation();
                      setPickingDay(true);
                    }}
                  >
                    Move to day…
                  </MenuItem>
                ) : null}
                {onAskAi ? (
                  <MenuItem icon={<SparkleIcon />} onClick={onAskAi}>
                    Ask AI
                  </MenuItem>
                ) : null}
                {draft ? (
                  <MenuItem icon={<CheckIcon />} onClick={onReview}>
                    Mark as reviewed
                  </MenuItem>
                ) : null}
                <MenuItem icon={<CopyIcon />} onClick={onDuplicate}>
                  Duplicate
                </MenuItem>
                <MenuItem icon={<TrashIcon />} danger onClick={onDelete}>
                  Delete event
                </MenuItem>
              </>
            )}
          </Menu>
        </div>
      ) : null}
      <div className={styles.when}>
        {clock ? <span className={styles.time}>{clock}</span> : null}
        {otherZone ? (
          <span className={styles.length} title={otherZone}>
            {otherZone.split("/").at(-1)!.replaceAll("_", " ")} time
          </span>
        ) : null}
        {length ? <span className={styles.length}>{length}</span> : null}
        {num ? <StopNumber n={num.n} need={num.need} className={styles.num} /> : null}
      </div>
      <div className={styles.what}>
        {f ? <FlightCard item={item} className={styles.flight} /> : <span className={styles.title}>{item.title}</span>}
        {state === "skipped" ? (
          <span className={styles.sub}>Skipped</span>
        ) : item.location ? (
          <span className={styles.sub}>{item.location}</span>
        ) : null}
        {!num && !f && item.localDate && state !== "skipped" ? (
          <span className={styles.nopin}>Not on the map yet</span>
        ) : null}
      </div>
      <div className={styles.side}>
        {state === "skipped" ? (
          canEdit && onUndoSkip ? (
            <button type="button" className={styles.undo} data-undo-skip={item.id} data-print-hide onClick={onUndoSkip}>
              Undo skip
            </button>
          ) : null
        ) : (
          <>
            {state === "done" ? <span>Done</span> : null}
            {!f && item.bookingStatus === "needs_booking" && !state ? (
              <span className={styles.need} data-tag>
                Needs booking
              </span>
            ) : null}
            {!f && item.bookingStatus === "booked" ? (
              <span className={styles.booked} data-tag>
                Booked
              </span>
            ) : null}
            {!f && item.plannedPrice ? <span>{priceText(item.plannedPrice)}</span> : null}
            {draft ? (
              <span className={styles.draft} data-tag title="Added by AI and not checked yet">
                AI draft, unverified
              </span>
            ) : null}
            {refBadge}
          </>
        )}
      </div>
      {copyStatus !== "idle" ? (
        <span className="visually-hidden" role="status">
          {copyStatus === "copied" ? "Confirmation reference copied." : "Couldn’t copy confirmation reference."}
        </span>
      ) : null}
      {item.confirmationRef ? (
        <span className={styles.printRef} data-print-ref>
          Ref: <code>{item.confirmationRef}</code>
        </span>
      ) : null}
      {item.notes ? <p className={styles.printNotes}>{item.notes}</p> : null}
      {showOverlays ? (
        <div className={styles.proposalSlot}>
          {pendingEdit && onApplyProposalOp && onDismissProposalOp ? (
            <ProposedEditOverlay
              item={item}
              proposalId={pendingEdit.proposalId}
              op={pendingEdit.op}
              busy={proposalBusy}
              isSharedTrip={isSharedTrip}
              recentCurrencies={recentCurrencies}
              defaultCurrency={defaultCurrency}
              stagedOverride={stagedEdits?.[pendingEdit.op.opId]}
              onStageOverride={onStageProposalOverride}
              onAskAi={onAskAiProposal}
              onApply={onApplyProposalOp}
              onDismiss={onDismissProposalOp}
            />
          ) : null}
          {pendingDelete && onApplyProposalOp && onDismissProposalOp ? (
            <ProposedDeleteOverlay
              proposalId={pendingDelete.proposalId}
              op={pendingDelete.op}
              busy={proposalBusy}
              onAskAi={onAskAiProposal}
              onConfirmDelete={onApplyProposalOp}
              onKeep={onDismissProposalOp}
            />
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
