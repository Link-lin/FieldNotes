"use client";

import { useEffect, useState } from "react";
import type { ApplyProposalOverride } from "@/shared/ai-chat";
import type { PlanItemDTO } from "@/shared/dto";
import { isAiDraft } from "@/shared/drafts";
import { googleSearchUrl } from "@/shared/map-links";
import { shiftLocalTime } from "@/shared/quick-add";
import { ButtonLink } from "@/components/ui/Button/Button";
import {
  CalendarIcon,
  CheckIcon,
  ClockIcon,
  CopyIcon,
  DotsIcon,
  EditIcon,
  PinIcon,
  SparkleIcon,
  TrashIcon,
} from "@/components/ui/Icon/icons";
import { Menu, MenuItem } from "@/components/ui/Menu/Menu";
import { Tag } from "@/components/ui/Tag/Tag";
import { copyToClipboard } from "@/lib/clipboard";
import { fmtDay, priceText } from "@/lib/format";
import { StopNumber } from "@/features/trips/StopNumber/StopNumber";
import { eventTimeText, hasTime } from "@/features/trips/trip-days";
import { FlightCard } from "@/features/trips/FlightCard/FlightCard";
import type { ProposedDelete, ProposedEdit } from "../../proposal-view";
import { ProposedDeleteOverlay, ProposedEditOverlay } from "../../ProposedCard/ProposedCard";
import styles from "./EventRow.module.css";

type Props = {
  item: PlanItemDTO;
  num: { n: number; need: boolean } | null;
  canEdit: boolean;
  tripZone: string;
  tripDates?: string[];
  menuOpen: boolean;
  onMenu: (open: boolean) => void;
  /** Opens the event's side panel (TRIP-10). */
  onOpen: () => void;
  onEdit: () => void;
  /** Marks an AI draft reviewed (IMPORT-7); offered only while the event is one. */
  onReview: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  /** PLAN-10: ±30m time nudges and day move for non-flight events. */
  onShiftTime?: (deltaMinutes: number) => void;
  onMoveToDay?: (targetDate: string | null) => void;
  /** Opens AI Planner with this event attached as composer context (owners/editors when AI is configured). */
  onAskAi?: () => void;
  /** Currently open in the docked EventPanel (highlights the row cleanly). */
  selected?: boolean;
  /** Pending AI edit proposal targeting this row (CHAT-4). */
  pendingEdit?: ProposedEdit | null;
  /** Pending AI deletion proposal targeting this row (CHAT-4). */
  pendingDelete?: ProposedDelete | null;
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

/**
 * One timeline summary: number, time, title (or flight card), place, map link, status, and the
 * three-dot menu for people who can edit (TRIP-8). data-hl links it with its pin and stop-list line. The whole
 * row opens the event's side panel (TRIP-10) through one stretched button; links and the menu
 * sit above it and keep working.
 */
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
  pendingEdit = null,
  pendingDelete = null,
  proposalBusy = false,
  isSharedTrip = false,
  recentCurrencies = [],
  defaultCurrency,
  onApplyProposalOp,
  onDismissProposalOp,
}: Props) {
  const [pickingDay, setPickingDay] = useState(false);
  const [prevMenuOpen, setPrevMenuOpen] = useState(menuOpen);
  if (menuOpen !== prevMenuOpen) {
    setPrevMenuOpen(menuOpen);
    if (!menuOpen && pickingDay) setPickingDay(false);
  }
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "error">("idle");

  useEffect(() => {
    if (copyStatus === "idle") return;
    const t = setTimeout(() => setCopyStatus("idle"), 2200);
    return () => clearTimeout(t);
  }, [copyStatus]);

  const f = item.flightDetails;
  const isPendingOptimistic = item.id.startsWith("optimistic-");
  const draft = isAiDraft(item);
  const showOverlays =
    canEdit && Boolean(onApplyProposalOp && onDismissProposalOp) && Boolean(pendingEdit || pendingDelete);
  const minus30 = !f && item.localTime ? shiftLocalTime(item.localTime, -30) : null;
  const plus30 = !f && item.localTime ? shiftLocalTime(item.localTime, 30) : null;
  const moveDays = !f ? tripDates.filter((d) => d !== item.localDate) : [];
  const canMoveToUndated = !f && item.localDate !== null;
  const showMoveToDay = !f && Boolean(onMoveToDay) && (moveDays.length > 0 || canMoveToUndated);

  async function copyRef(e: React.MouseEvent) {
    e.stopPropagation();
    if (!item.confirmationRef) return;
    const ok = await copyToClipboard(item.confirmationRef);
    setCopyStatus(ok ? "copied" : "error");
  }

  const refButtonLabel =
    copyStatus === "copied" ? "Copied" : copyStatus === "error" ? "Couldn’t copy" : `Ref: ${item.confirmationRef}`;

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
    >
      {num ? <StopNumber n={num.n} need={num.need} className={styles.num} /> : null}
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
        <div data-print-hide>
          <Menu
            className={styles.menu}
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
                {moveDays.map((d) => {
                  const idx = tripDates.indexOf(d);
                  return (
                    <MenuItem
                      key={d}
                      data-move-day={d}
                      onClick={() => {
                        setPickingDay(false);
                        onMenu(false);
                        onMoveToDay?.(d);
                      }}
                    >
                      Day {idx + 1} · {fmtDay(d)}
                    </MenuItem>
                  );
                })}
                {canMoveToUndated ? (
                  <MenuItem
                    data-move-day="undated"
                    onClick={() => {
                      setPickingDay(false);
                      onMenu(false);
                      onMoveToDay?.(null);
                    }}
                  >
                    Undated
                  </MenuItem>
                ) : null}
              </>
            ) : (
              <>
                <MenuItem icon={<EditIcon />} onClick={onEdit}>
                  Edit event
                </MenuItem>
                {!f && item.localTime && onShiftTime ? (
                  <>
                    <MenuItem
                      icon={<ClockIcon />}
                      disabled={!minus30}
                      data-shift-time="-30"
                      onClick={() => onShiftTime(-30)}
                    >
                      −30 min
                    </MenuItem>
                    <MenuItem
                      icon={<ClockIcon />}
                      disabled={!plus30}
                      data-shift-time="+30"
                      onClick={() => onShiftTime(30)}
                    >
                      +30 min
                    </MenuItem>
                  </>
                ) : null}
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
      {/* Untimed rows sit under Unscheduled or Undated, which already say there is no time. */}
      {hasTime(item) ? <span className={styles.time}>{eventTimeText(item, tripZone)}</span> : null}
      {f ? <FlightCard item={item} className={styles.flight} /> : <span className={styles.title}>{item.title}</span>}
      {item.location || item.mapUrl ? (
        <span className={styles.links}>
          {item.location ? (
            <span className={styles.place}>
              <PinIcon />
              <span className={styles.placeName} title={item.location}>
                {item.location}
              </span>
            </span>
          ) : null}
          {item.mapUrl ? (
            <ButtonLink variant="quiet" external href={item.mapUrl} data-print-hide>
              Open in {item.mapProvider ?? "map"} ↗
            </ButtonLink>
          ) : item.location ? (
            <ButtonLink variant="quiet" external href={googleSearchUrl(item.location)} data-print-hide>
              Open in Google Maps ↗
            </ButtonLink>
          ) : null}
        </span>
      ) : null}
      {!num && !f && item.localDate ? <span className={styles.nopin}>Not on the map yet</span> : null}
      {!f && (item.plannedPrice || item.bookingStatus !== "not_required" || draft) ? (
        <span className={styles.tags}>
          {item.plannedPrice ? <Tag tone="price">{priceText(item.plannedPrice)}</Tag> : null}
          {item.bookingStatus === "needs_booking" ? <Tag tone="need">Needs booking</Tag> : null}
          {item.bookingStatus === "booked" ? <Tag tone="booked">Booked</Tag> : null}
          {item.bookingStatus === "booked" && item.confirmationRef ? (
            <button
              type="button"
              className={styles.refBadge}
              data-copy-ref={item.id}
              data-print-hide
              aria-label={`Copy confirmation reference ${item.confirmationRef}`}
              onClick={(e) => void copyRef(e)}
            >
              <CopyIcon />
              <span>{refButtonLabel}</span>
            </button>
          ) : null}
          {draft ? <Tag tone="soft">AI draft, unverified</Tag> : null}
        </span>
      ) : null}
      {f && item.bookingStatus === "booked" && item.confirmationRef ? (
        <span className={styles.tags}>
          <button
            type="button"
            className={styles.refBadge}
            data-copy-ref={item.id}
            data-print-hide
            aria-label={`Copy confirmation reference ${item.confirmationRef}`}
            onClick={(e) => void copyRef(e)}
          >
            <CopyIcon />
            <span>{refButtonLabel}</span>
          </button>
        </span>
      ) : null}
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
              onApply={onApplyProposalOp}
              onDismiss={onDismissProposalOp}
            />
          ) : null}
          {pendingDelete && onApplyProposalOp && onDismissProposalOp ? (
            <ProposedDeleteOverlay
              proposalId={pendingDelete.proposalId}
              op={pendingDelete.op}
              busy={proposalBusy}
              onConfirmDelete={onApplyProposalOp}
              onKeep={onDismissProposalOp}
            />
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
