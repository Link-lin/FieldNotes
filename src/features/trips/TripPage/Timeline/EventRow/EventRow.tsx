"use client";

import { useState } from "react";
import type { ApplyProposalOverride } from "@/shared/ai-chat";
import type { ItemOutcome, PlanItemDTO } from "@/shared/dto";
import { isAiDraft } from "@/shared/drafts";
import { hoursText, type HoursNote } from "@/shared/opening-hours";
import { shiftLocalTime } from "@/shared/quick-add";
import {
  CheckIcon,
  ClockIcon,
  CopyIcon,
  DotsIcon,
  EditIcon,
  ShowIcon,
  SparkleIcon,
  TrashIcon,
} from "@/components/ui/Icon/icons";
import { Menu, MenuItem } from "@/components/ui/Menu/Menu";
import { useCopyFeedback } from "@/lib/clipboard";
import { cx } from "@/lib/cx";
import { useOnline } from "@/lib/connection";
import { NeedsConnection } from "@/components/ui/NeedsConnection/NeedsConnection";
import { fmtDay, rowPriceText } from "@/lib/format";
import { useUnsent, WAITING } from "@/lib/unsent";
import { DayItems, OutcomeItems } from "@/features/trips/EventMenu/EventMenu";
import { canShowCard, ShowCard } from "@/features/trips/ShowCard/ShowCard";
import { StopNumber } from "@/features/trips/StopNumber/StopNumber";
import { durationText } from "@/shared/trip-insights";
import { rainWord, type RainKind } from "@/shared/weather";
import type { AiChatContext } from "@/features/trips/AiChatPanel/AiChatPanel";
import type { ProposedDelete, ProposedEdit } from "../../proposal-view";
import { ProposedDeleteOverlay, ProposedEditOverlay } from "../../ProposedCard/ProposedCard";
import type { RowState } from "./row-state";
import styles from "./EventRow.module.css";

/** "Hawaiian Airlines HA 294, arrives 15:50", with the day when it lands on another one. */
function flightLine(f: NonNullable<PlanItemDTO["flightDetails"]>): string {
  const carrier = [f.airline, f.flightNumber].filter(Boolean).join(" ");
  const [leaves, lands] = [f.departure.localDateTime, f.arrival.localDateTime];
  const day = lands && leaves && lands.slice(0, 10) !== leaves.slice(0, 10) ? `${fmtDay(lands.slice(0, 10))} ` : "";
  const arrives = lands ? `arrives ${day}${lands.slice(11, 16)}` : "";
  return [carrier, arrives].filter(Boolean).join(", ");
}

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
  onOutcome,
  rain,
  listed,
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
  num: number | null;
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
  onOutcome?: (outcome: ItemOutcome | null) => void;
  /** Due to fall on this event. */
  rain?: RainKind;
  /** Its place is not listed as open then. */
  listed?: HoursNote;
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
  const [showing, setShowing] = useState(false);
  const [prevMenuOpen, setPrevMenuOpen] = useState(menuOpen);
  if (menuOpen !== prevMenuOpen) {
    setPrevMenuOpen(menuOpen);
    if (!menuOpen && pickingDay) setPickingDay(false);
  }
  const { status: copyStatus, copy } = useCopyFeedback();

  const f = item.flightDetails;
  const unsent = useUnsent();
  const online = useOnline();
  // Editing and deleting need the server to have the event.
  const local = unsent.ids.has(item.id);
  const draft = isAiDraft(item);
  const showOverlays =
    canEdit && Boolean(onApplyProposalOp && onDismissProposalOp) && Boolean(pendingEdit || pendingDelete);
  const clock = f ? (f.departure.localDateTime?.slice(11) ?? null) : item.localTime;
  const zone = f ? f.departure.timeZone : item.timeZone;
  /* A time in another zone says which, by its city. */
  const otherZone = clock && zone && zone !== tripZone ? zone : null;
  const length = !f && item.localTime ? durationText(item.type, item.durationMinutes) : null;
  const [dep, arr] = [f?.departure.airportCode, f?.arrival.airportCode];
  const title = dep && arr ? `${dep} → ${arr}` : item.title;
  const place = state === "skipped" ? "Skipped" : f ? flightLine(f) : item.location;
  const unpinned = !num && !f && item.localDate && state !== "skipped";
  const showMoveToDay =
    !f && Boolean(onMoveToDay) && (tripDates.some((d) => d !== item.localDate) || item.localDate !== null);
  const moveToDay = (target: string | null) => {
    setPickingDay(false);
    onMenu(false);
    onMoveToDay?.(target);
  };

  const refBadge =
    item.bookingStatus === "booked" && item.confirmationRef ? (
      <button
        type="button"
        className={cx("line-target", styles.refBadge)}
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
          {copyStatus === "copied" ? "Copied" : copyStatus === "error" ? "Couldn’t copy" : item.confirmationRef}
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
        aria-haspopup="dialog"
        aria-current={selected ? "true" : undefined}
        aria-label={`Details for ${item.title}`}
        onClick={onOpen}
      />
      {canEdit ? (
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
              <DayItems item={item} tripDates={tripDates} onBack={() => setPickingDay(false)} onMove={moveToDay} />
            ) : (
              <>
                {onOutcome ? (
                  <OutcomeItems
                    item={item}
                    canMove={showMoveToDay}
                    onOutcome={(outcome) => {
                      onMenu(false);
                      onOutcome(outcome);
                    }}
                    onPickDay={() => setPickingDay(true)}
                  />
                ) : null}
                {!f && item.localTime && onShiftTime
                  ? ([-30, 30] as const).map((delta) => (
                      <MenuItem
                        key={delta}
                        icon={<ClockIcon />}
                        disabled={!shiftLocalTime(item.localTime!, delta)}
                        data-shift-time={delta > 0 ? "+30" : "-30"}
                        onClick={() => {
                          onMenu(false);
                          onShiftTime(delta);
                        }}
                      >
                        {delta > 0 ? "+30 min" : "−30 min"}
                      </MenuItem>
                    ))
                  : null}
                {canShowCard(item) ? (
                  <MenuItem
                    icon={<ShowIcon />}
                    data-show-to-driver
                    onClick={() => {
                      onMenu(false);
                      setShowing(true);
                    }}
                  >
                    Show to a driver
                  </MenuItem>
                ) : null}
                <MenuItem icon={<EditIcon />} disabled={local || !online} onClick={onEdit}>
                  Edit event{online ? null : <NeedsConnection />}
                </MenuItem>
                {onAskAi ? (
                  <MenuItem icon={<SparkleIcon />} disabled={local || !online} onClick={onAskAi}>
                    Ask AI
                    {online ? null : <NeedsConnection />}
                  </MenuItem>
                ) : null}
                {draft ? (
                  <MenuItem icon={<CheckIcon />} disabled={local || !online} onClick={onReview}>
                    Mark as reviewed
                  </MenuItem>
                ) : null}
                <MenuItem icon={<CopyIcon />} disabled={local || !online} onClick={onDuplicate}>
                  Duplicate
                </MenuItem>
                <MenuItem icon={<TrashIcon />} danger disabled={local || !online} onClick={onDelete}>
                  Delete event
                </MenuItem>
              </>
            )}
          </Menu>
        </div>
      ) : null}
      {showing ? (
        <ShowCard item={item} triggerSelector={`[data-menu="${item.id}"]`} onClose={() => setShowing(false)} />
      ) : null}
      <div className={styles.when}>
        {clock ? <span className={styles.time}>{clock}</span> : null}
        {length ? <span className={styles.length}>{length}</span> : null}
      </div>
      <div className={styles.what}>
        <span className={styles.title}>{title}</span>
        {place || num ? (
          <span className={styles.sub}>
            {num && state !== "skipped" ? <StopNumber n={num} className={styles.num} /> : null}
            {place}
          </span>
        ) : null}
        {listed ? (
          <span className={styles.caution} data-listed data-print-hide>
            {hoursText(listed)}
          </span>
        ) : null}
        {rain ? (
          <span className={styles.caution} data-rain data-print-hide>
            {rainWord(rain)} likely
          </span>
        ) : null}
        {otherZone ? (
          <span className={styles.nopin} title={otherZone}>
            {otherZone.split("/").at(-1)!.replaceAll("_", " ")} time
          </span>
        ) : null}
        {unpinned ? <span className={styles.nopin}>Not on the map yet</span> : null}
        {unsent.held.has(item.id) ? (
          <span className={styles.nopin} data-waiting>
            {WAITING}
          </span>
        ) : null}
      </div>
      <div className={styles.side}>
        {state === "skipped" ? (
          canEdit && onOutcome ? (
            <button
              type="button"
              className={cx("line-target", styles.undo)}
              data-undo-skip={item.id}
              data-print-hide
              onClick={() => onOutcome(null)}
            >
              Undo skip
            </button>
          ) : null
        ) : (
          <>
            {state === "done" ? <span>Done</span> : null}
            {item.bookingStatus === "needs_booking" && !state ? (
              <span className={styles.need} data-tag>
                Needs booking
              </span>
            ) : null}
            {item.bookingStatus === "booked" ? (
              <span className={styles.booked} data-tag>
                Booked
              </span>
            ) : null}
            {item.plannedPrice ? <span>{rowPriceText(item.plannedPrice)}</span> : null}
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
