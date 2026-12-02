"use client";

import { useRef, useState } from "react";
import type { AddItemOp, AiProposedItem, ApplyProposalOverride, DeleteItemOp, UpdateItemOp } from "@/shared/ai-chat";
import type { PlanItemDTO } from "@/shared/dto";
import { formatMoney } from "@/shared/money";
import { Button } from "@/components/ui/Button/Button";
import { CheckIcon, EditIcon, PinIcon, PlaneIcon, TrashIcon } from "@/components/ui/Icon/icons";
import { Tag } from "@/components/ui/Tag/Tag";
import { cx } from "@/lib/cx";
import { TYPE_LABEL } from "@/lib/format";
import { ProposedItemEditor } from "../../ProposedItemEditor/ProposedItemEditor";
import { buildPatchFromEditedItem, mergeItemWithPatch } from "../../ProposedItemEditor/proposed-edit";
import { titleRestatesRoute } from "../../trip-days";
import styles from "./ProposedCard.module.css";

const FIELD_LABELS: Record<string, string> = {
  title: "Title",
  type: "Type",
  location: "Place",
  notes: "Notes",
  links: "Links",
  plannedPrice: "Estimated price",
  localDate: "Date",
  localTime: "Time",
  timeZone: "Time zone",
  durationMinutes: "Duration",
  bookingStatus: "Booking",
  plannedDepartureDate: "Departure date",
  airline: "Airline",
  flightNumber: "Flight number",
  departure: "Departure",
  arrival: "Arrival",
  flightDetails: "Flight details",
};

function labelForField(field: string): string {
  return FIELD_LABELS[field] ?? field.replace(/([A-Z])/g, " $1").replace(/^./, (s) => s.toUpperCase());
}

function proposedTimeLine(item: AiProposedItem, tripZone: string): string | null {
  if (item.type === "flight") {
    const dep = item.departure;
    if (!dep.localDateTime) return null;
    const clock = dep.localDateTime.slice(11, 16);
    return `${clock}${dep.timeZone && dep.timeZone !== tripZone ? ` (${dep.timeZone})` : ""}`;
  }
  if (!item.localTime) return null;
  const zoneSuffix = item.timeZone && item.timeZone !== tripZone ? ` (${item.timeZone})` : "";
  const durSuffix = item.durationMinutes ? ` · ${item.durationMinutes} min` : "";
  return `${item.localTime}${zoneSuffix}${durSuffix}`;
}

type CardProps = {
  proposalId: string;
  op: AddItemOp;
  tripZone: string;
  busy?: boolean;
  recentCurrencies?: string[];
  defaultCurrency?: string;
  onApply: (proposalId: string, opId: string, override?: ApplyProposalOverride) => Promise<string | null> | void;
  onDismiss: (proposalId: string, opId: string) => void;
};

/**
 * CHAT-4: Distinct proposed ghost card for an `add_item` op rendered directly in-place on its day
 * section (or Undated section), with per-item Apply, inline Edit before accepting, and Dismiss actions.
 */
export function ProposedCard({
  proposalId,
  op,
  tripZone,
  busy = false,
  recentCurrencies = [],
  defaultCurrency,
  onApply,
  onDismiss,
}: CardProps) {
  const [editing, setEditing] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const editBtnRef = useRef<HTMLButtonElement | null>(null);

  const { item } = op;
  const timeText = proposedTimeLine(item, tripZone);
  const isFlight = item.type === "flight";
  const carrier = isFlight ? [item.airline, item.flightNumber].filter(Boolean).join(" ") : "";
  const depCode = isFlight ? item.departure.airportCode : null;
  const arrCode = isFlight ? item.arrival.airportCode : null;
  const showFlightTitle = isFlight ? !titleRestatesRoute(item.title, depCode, arrCode) : true;

  function cancelEdit() {
    setEditing(false);
    setServerError(null);
    requestAnimationFrame(() => editBtnRef.current?.focus());
  }

  async function saveAndApply(edited: AiProposedItem) {
    setServerError(null);
    const err = await onApply(proposalId, op.opId, { item: edited });
    if (typeof err === "string" && err) {
      setServerError(err);
    }
  }

  return (
    <article className={styles.card} data-proposed-card={op.opId} aria-label={`Proposed event: ${item.title}`}>
      <div className={styles.topRow}>
        <div className={styles.metaRow}>
          <span className={cx("mono", styles.proposedPill)}>Proposed</span>
          <Tag tone="soft">{TYPE_LABEL[item.type]}</Tag>
          {timeText ? <span className={styles.time}>{timeText}</span> : null}
        </div>
        {!editing ? (
          <div className={styles.cardActions}>
            <Button
              variant="fill"
              className={styles.compactBtn}
              disabled={busy}
              onClick={() => void onApply(proposalId, op.opId)}
              aria-label={`Apply proposed event ${item.title}`}
              data-proposed-apply={op.opId}
            >
              <CheckIcon />
              Apply
            </Button>
            <Button
              ref={editBtnRef}
              variant="quiet"
              className={cx(styles.compactBtn, styles.quietRaised)}
              disabled={busy}
              onClick={() => {
                setServerError(null);
                setEditing(true);
              }}
              aria-label={`Edit proposed event ${item.title}`}
              data-proposed-edit-btn={op.opId}
            >
              <EditIcon />
              Edit
            </Button>
            <Button
              variant="quiet"
              className={cx(styles.compactBtn, styles.quietRaised)}
              disabled={busy}
              onClick={() => onDismiss(proposalId, op.opId)}
              aria-label={`Dismiss proposed event ${item.title}`}
              data-proposed-dismiss={op.opId}
            >
              Dismiss
            </Button>
          </div>
        ) : null}
      </div>

      {editing ? (
        <ProposedItemEditor
          item={item}
          recentCurrencies={recentCurrencies}
          fallbackCurrency={defaultCurrency}
          submitLabel="Save & Apply"
          busy={busy}
          serverError={serverError}
          onSubmit={saveAndApply}
          onCancel={cancelEdit}
        />
      ) : (
        <>
          {isFlight ? (
            <div className={styles.flightBox}>
              <div className={styles.flightRoute}>
                <span className={styles.airport}>{depCode ?? "···"}</span>
                <PlaneIcon />
                <span className={styles.airport}>{arrCode ?? "···"}</span>
                {carrier ? <span className={cx("mono", styles.carrier)}>{carrier}</span> : null}
              </div>
              {item.arrival.localDateTime ? (
                <span className={cx("mono", styles.arrival)}>
                  Arrives {item.arrival.localDateTime.replace("T", " ")}
                  {item.arrival.timeZone && item.arrival.timeZone !== tripZone ? ` (${item.arrival.timeZone})` : ""}
                </span>
              ) : null}
              {showFlightTitle ? <p className={styles.title}>{item.title}</p> : null}
            </div>
          ) : (
            <p className={styles.title}>{item.title}</p>
          )}

          {item.location ? (
            <span className={styles.place}>
              <PinIcon />
              <span className={styles.placeName} title={item.location}>
                {item.location}
              </span>
            </span>
          ) : null}

          {item.plannedPrice || item.bookingStatus === "needs_booking" ? (
            <div className={styles.tags}>
              {item.plannedPrice ? (
                <Tag tone="price">
                  {formatMoney(item.plannedPrice.amount, item.plannedPrice.currency)} · unverified estimate
                </Tag>
              ) : null}
              {item.bookingStatus === "needs_booking" ? <Tag tone="need">Needs booking</Tag> : null}
            </div>
          ) : null}

          {item.notes ? <p className={styles.notes}>{item.notes}</p> : null}
        </>
      )}
    </article>
  );
}

type EditOverlayProps = {
  item: PlanItemDTO;
  proposalId: string;
  op: UpdateItemOp;
  busy?: boolean;
  recentCurrencies?: string[];
  defaultCurrency?: string;
  onApply: (proposalId: string, opId: string, override?: ApplyProposalOverride) => Promise<string | null> | void;
  onDismiss: (proposalId: string, opId: string) => void;
};

/**
 * CHAT-4: Compact inline diff overlay inside an existing EventRow for a pending `update_item` op.
 * Keeps the parent row manually editable while letting the user apply, edit before applying, or dismiss.
 */
export function ProposedEditOverlay({
  item,
  proposalId,
  op,
  busy = false,
  recentCurrencies = [],
  defaultCurrency,
  onApply,
  onDismiss,
}: EditOverlayProps) {
  const [editing, setEditing] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const editBtnRef = useRef<HTMLButtonElement | null>(null);

  const changes =
    op.changes.length > 0
      ? op.changes
      : Object.keys(op.patch).map((field) => ({ field, before: null, after: "Updated" }));

  function cancelEdit() {
    setEditing(false);
    setServerError(null);
    requestAnimationFrame(() => editBtnRef.current?.focus());
  }

  async function saveAndApply(edited: AiProposedItem) {
    setServerError(null);
    const patch = buildPatchFromEditedItem(item, edited);
    if (Object.keys(patch).length === 0) {
      setServerError("Change at least one field, or click Cancel.");
      return;
    }
    const err = await onApply(proposalId, op.opId, { patch });
    if (typeof err === "string" && err) {
      setServerError(err);
    }
  }

  return (
    <div
      className={styles.editOverlay}
      role="region"
      aria-label={`Proposed edit for ${op.itemTitle}`}
      data-proposed-edit-overlay={op.opId}
    >
      <div className={styles.overlayHead}>
        <span className={cx("mono", styles.proposedPill)}>Proposed edit</span>
        {!editing ? (
          <div className={styles.overlayActions}>
            <Button
              variant="fill"
              className={styles.compactBtn}
              disabled={busy}
              onClick={() => void onApply(proposalId, op.opId)}
              aria-label={`Apply proposed edit to ${op.itemTitle}`}
              data-proposed-apply={op.opId}
            >
              <CheckIcon />
              Apply edit
            </Button>
            <Button
              ref={editBtnRef}
              variant="quiet"
              className={cx(styles.compactBtn, styles.quietRaised)}
              disabled={busy}
              onClick={() => {
                setServerError(null);
                setEditing(true);
              }}
              aria-label={`Edit proposed changes for ${op.itemTitle}`}
              data-proposed-edit-btn={op.opId}
            >
              <EditIcon />
              Edit
            </Button>
            <Button
              variant="quiet"
              className={cx(styles.compactBtn, styles.quietRaised)}
              disabled={busy}
              onClick={() => onDismiss(proposalId, op.opId)}
              aria-label={`Dismiss proposed edit for ${op.itemTitle}`}
              data-proposed-dismiss={op.opId}
            >
              Dismiss
            </Button>
          </div>
        ) : null}
      </div>

      {editing ? (
        <ProposedItemEditor
          item={mergeItemWithPatch(item, op.patch)}
          isBookedLocked={item.bookingStatus === "booked"}
          lockType={item.type === "flight"}
          recentCurrencies={recentCurrencies}
          fallbackCurrency={defaultCurrency}
          submitLabel="Save & Apply"
          busy={busy}
          serverError={serverError}
          onSubmit={saveAndApply}
          onCancel={cancelEdit}
        />
      ) : (
        <ul className={styles.changeList}>
          {changes.map((c, idx) => (
            <li key={`${c.field}-${idx}`} className={styles.changeItem}>
              <span className={cx("mono", styles.changeField)}>{labelForField(c.field)}:</span>
              <span className={styles.before}>{c.before ?? "None"}</span>
              <span className={styles.arrow} aria-hidden="true">
                →
              </span>
              <span className={styles.after}>{c.after ?? "Cleared"}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type DeleteOverlayProps = {
  proposalId: string;
  op: DeleteItemOp;
  busy?: boolean;
  onConfirmDelete: (proposalId: string, opId: string) => void;
  onKeep: (proposalId: string, opId: string) => void;
};

/**
 * CHAT-4: Compact inline danger-dashed banner inside an existing EventRow for a pending `delete_item` op.
 */
export function ProposedDeleteOverlay({ proposalId, op, busy = false, onConfirmDelete, onKeep }: DeleteOverlayProps) {
  return (
    <div
      className={styles.deleteOverlay}
      role="region"
      aria-label={`Proposed removal for ${op.itemTitle}`}
      data-proposed-delete-overlay={op.opId}
    >
      <div className={styles.overlayHead}>
        <div className={styles.deleteLead}>
          <span className={cx("mono", styles.deletePill)}>Proposed removal</span>
          <p className={styles.deleteReason}>{op.reason ?? "AI suggested removing this event."}</p>
        </div>
        <div className={styles.overlayActions}>
          <Button
            variant="dangerFill"
            className={styles.compactBtn}
            disabled={busy}
            onClick={() => onConfirmDelete(proposalId, op.opId)}
            aria-label={`Confirm deleting ${op.itemTitle}`}
            data-proposed-apply={op.opId}
          >
            <TrashIcon />
            Confirm delete
          </Button>
          <Button
            variant="quiet"
            className={styles.compactBtn}
            disabled={busy}
            onClick={() => onKeep(proposalId, op.opId)}
            aria-label={`Keep ${op.itemTitle}`}
            data-proposed-dismiss={op.opId}
          >
            Keep
          </Button>
        </div>
      </div>
    </div>
  );
}
