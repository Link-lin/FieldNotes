"use client";

import { useRef, useState } from "react";
import type {
  AddItemOp,
  AiProposedItem,
  ApplyProposalOverride,
  DeleteItemOp,
  EmailEvidence,
  UpdateItemOp,
  UploadEvidence,
} from "@/shared/ai-chat";
import type { MoneyDTO, PlanItemDTO } from "@/shared/dto";
import { providerLabel } from "@/shared/map-links";
import { formatMoney } from "@/shared/money";
import { durationText } from "@/shared/trip-insights";
import { Button, ButtonLink } from "@/components/ui/Button/Button";
import {
  CheckIcon,
  EditIcon,
  MailIcon,
  NoteIcon,
  PinIcon,
  PlaneIcon,
  TrashIcon,
  WarnIcon,
} from "@/components/ui/Icon/icons";
import { Tag } from "@/components/ui/Tag/Tag";
import { cx } from "@/lib/cx";
import { focusSoon } from "@/lib/dom";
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
  confirmationRef: "Confirmation #",
  plannedDepartureDate: "Departure date",
  airline: "Airline",
  flightNumber: "Flight number",
  departure: "Departure",
  arrival: "Arrival",
  flightDetails: "Flight details",
};

const labelForField = (field: string) =>
  FIELD_LABELS[field] ?? field.replace(/([A-Z])/g, " $1").replace(/^./, (s) => s.toUpperCase());

function proposedTimeLine(item: AiProposedItem, tripZone: string): string | null {
  if (item.type === "flight") {
    const dep = item.departure;
    return dep.localDateTime
      ? `${dep.localDateTime.slice(11, 16)}${dep.timeZone && dep.timeZone !== tripZone ? ` (${dep.timeZone})` : ""}`
      : null;
  }
  if (!item.localTime) return null;
  const zoneSuffix = item.timeZone && item.timeZone !== tripZone ? ` (${item.timeZone})` : "";
  const length = durationText(item.type, item.durationMinutes ?? null);
  return `${item.localTime}${zoneSuffix}${length ? ` · ${length}` : ""}`;
}

function shortEmailDate(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed)
    ? trimmed.slice(0, 24)
    : new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(
        new Date(parsed),
      );
}

function EvidenceBlock({ email, upload }: { email?: EmailEvidence; upload?: UploadEvidence }) {
  if (email) {
    const sender =
      email.sender
        .trim()
        .match(/^"?([^"<]+?)"?\s*<[^>]+>$/)?.[1]
        ?.trim() ||
      email.sender.trim() ||
      "Gmail";
    const date = shortEmailDate(email.date);
    const pdfs = email.pdfFilenames ?? [];
    return (
      <div className={styles.emailBlock}>
        <div
          className={styles.emailSource}
          data-email-source
          title={[email.subject, email.sender, email.date].filter(Boolean).join(" · ") || undefined}
        >
          <MailIcon />
          <span className={styles.emailSourceText}>
            From email · {sender}
            {date ? ` · ${date}` : ""}
          </span>
        </div>
        {pdfs.length > 0 ? (
          <p className={styles.pdfHint} data-email-pdfs>
            PDF in email: {pdfs.join(", ")}
          </p>
        ) : null}
      </div>
    );
  }
  if (!upload) return null;
  return (
    <div className={styles.emailBlock}>
      <div className={styles.emailSource} data-upload-source title={upload.label}>
        <NoteIcon />
        <span className={styles.emailSourceText}>
          {upload.kind === "pdf" ? `From uploaded PDF · ${upload.label}` : "From pasted confirmation"}
        </span>
      </div>
    </div>
  );
}

function ProposedLinks({ links }: { links?: AddItemOp["item"]["links"] }) {
  if (!links?.length) return null;
  return (
    <div className={styles.proposedLinks}>
      {links.map((l, idx) => (
        <ButtonLink key={idx} variant="quiet" external href={l.url} className={styles.proposedLinkBtn}>
          {l.label} · {providerLabel(l.url)} ↗
        </ButtonLink>
      ))}
    </div>
  );
}

function RecordPaidNote({
  opId,
  price,
  checked,
  onChange,
  busy,
  showCaution,
}: {
  opId: string;
  price: MoneyDTO | null;
  checked: boolean;
  onChange: (checked: boolean) => void;
  busy: boolean;
  showCaution: boolean;
}) {
  if (!price && !showCaution) return null;
  return (
    <>
      {price ? (
        <label className={styles.recordPaidRow}>
          <input
            type="checkbox"
            checked={checked}
            disabled={busy}
            onChange={(e) => onChange(e.target.checked)}
            data-proposed-record-paid={opId}
          />
          <span>Also record {formatMoney(price.amount, price.currency)} as paid</span>
        </label>
      ) : null}
      {showCaution ? (
        <p className={styles.sharedNote} data-card-shared-caution>
          <WarnIcon />
          <span>Shared trip — confirmation codes, notes, and links are visible to everyone invited.</span>
        </p>
      ) : null}
    </>
  );
}

type OpApply = (proposalId: string, opId: string, override?: ApplyProposalOverride) => Promise<string | null> | void;

/** Shared shell state + action header + inline editor for both ProposedCard and ProposedEditOverlay. */
function useProposalEditorState(
  proposalId: string,
  op: AddItemOp | UpdateItemOp,
  busy: boolean,
  onApply: OpApply,
  onDismiss: (proposalId: string, opId: string) => void,
) {
  const [editing, setEditing] = useState(false);
  const [recordPaid, setRecordPaid] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const editBtnRef = useRef<HTMLButtonElement | null>(null);
  const hasVerifiedSource = Boolean(op.emailEvidence || op.uploadEvidence);
  const ev = op.emailVerifiedBooking;

  const actions = (applyText: string, verb: string, label: string, className?: string) =>
    editing ? null : (
      <div className={className}>
        <Button
          variant="fill"
          className={styles.compactBtn}
          disabled={busy}
          onClick={() => void onApply(proposalId, op.opId, recordPaid ? { recordPaid: true } : undefined)}
          aria-label={`Apply proposed ${verb} ${label}`}
          data-proposed-apply={op.opId}
        >
          <CheckIcon />
          {applyText}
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
          aria-label={`Edit ${verb === "event" ? "proposed event" : "proposed changes for"} ${label}`}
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
          aria-label={`Dismiss proposed ${verb} ${label}`}
          data-proposed-dismiss={op.opId}
        >
          Dismiss
        </Button>
      </div>
    );

  const cancelEdit = () => {
    setEditing(false);
    setServerError(null);
    focusSoon(() => editBtnRef.current);
  };

  return {
    editing,
    recordPaid,
    setRecordPaid,
    serverError,
    setServerError,
    hasVerifiedSource,
    isBookedFromVerified: Boolean(hasVerifiedSource && ev?.bookingStatus === "booked"),
    isConfirmedQuote: Boolean(hasVerifiedSource && ev?.priceLabel === "quote"),
    verifiedRef: hasVerifiedSource ? (ev?.confirmationRef ?? null) : null,
    actions,
    cancelEdit,
  };
}

/** CHAT-4, GMAIL-4: Proposed ghost card for an `add_item` op rendered directly in-place on its day. */
export function ProposedCard({
  proposalId,
  op,
  tripZone,
  busy = false,
  isSharedTrip = false,
  recentCurrencies = [],
  defaultCurrency,
  onApply,
  onDismiss,
}: {
  proposalId: string;
  op: AddItemOp;
  tripZone: string;
  busy?: boolean;
  isSharedTrip?: boolean;
  recentCurrencies?: string[];
  defaultCurrency?: string;
  onApply: OpApply;
  onDismiss: (proposalId: string, opId: string) => void;
}) {
  const st = useProposalEditorState(proposalId, op, busy, onApply, onDismiss);
  const { item, emailEvidence, uploadEvidence, emailVerifiedBooking } = op;
  const timeText = proposedTimeLine(item, tripZone);
  const isFlight = item.type === "flight";
  const carrier = isFlight ? [item.airline, item.flightNumber].filter(Boolean).join(" ") : "";

  return (
    <article className={styles.card} data-proposed-card={op.opId} aria-label={`Proposed event: ${item.title}`}>
      <div className={styles.topRow}>
        <div className={styles.metaRow}>
          <span className={cx("mono", styles.proposedPill)}>Proposed</span>
          <Tag tone="soft">{TYPE_LABEL[item.type]}</Tag>
          {timeText ? <span className={styles.time}>{timeText}</span> : null}
        </div>
        {st.actions("Apply", "event", item.title, styles.cardActions)}
      </div>

      <EvidenceBlock email={emailEvidence} upload={uploadEvidence} />

      {st.editing ? (
        <ProposedItemEditor
          item={item}
          emailVerified={st.hasVerifiedSource}
          verifiedSource={uploadEvidence ? "upload" : "email"}
          initialEmailVerifiedBooking={emailVerifiedBooking}
          canRecordPaid
          initialRecordPaid={st.recordPaid}
          recentCurrencies={recentCurrencies}
          fallbackCurrency={defaultCurrency}
          submitLabel="Save & Apply"
          busy={busy}
          serverError={st.serverError}
          onSubmit={async (edited, nextVerified, nextRecordPaid) => {
            st.setServerError(null);
            const err = await onApply(proposalId, op.opId, {
              item: edited,
              ...(st.hasVerifiedSource && nextVerified !== undefined ? { emailVerifiedBooking: nextVerified } : {}),
              ...(st.hasVerifiedSource && nextRecordPaid ? { recordPaid: true } : {}),
            });
            if (typeof err === "string" && err) st.setServerError(err);
          }}
          onCancel={st.cancelEdit}
        />
      ) : (
        <>
          {isFlight ? (
            <div className={styles.flightBox}>
              <div className={styles.flightRoute}>
                <span className={styles.airport}>{item.departure.airportCode ?? "···"}</span>
                <PlaneIcon />
                <span className={styles.airport}>{item.arrival.airportCode ?? "···"}</span>
                {carrier ? <span className={cx("mono", styles.carrier)}>{carrier}</span> : null}
              </div>
              {item.arrival.localDateTime ? (
                <span className={cx("mono", styles.arrival)}>
                  Arrives {item.arrival.localDateTime.replace("T", " ")}
                  {item.arrival.timeZone && item.arrival.timeZone !== tripZone ? ` (${item.arrival.timeZone})` : ""}
                </span>
              ) : null}
              {!titleRestatesRoute(item.title, item.departure.airportCode, item.arrival.airportCode) ? (
                <p className={styles.title}>{item.title}</p>
              ) : null}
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
          {item.plannedPrice || st.isBookedFromVerified || item.bookingStatus === "needs_booking" || st.verifiedRef ? (
            <div className={styles.tags}>
              {item.plannedPrice ? (
                <Tag tone="price">
                  {formatMoney(item.plannedPrice.amount, item.plannedPrice.currency)} ·{" "}
                  {st.isConfirmedQuote ? "confirmed quote" : "unverified estimate"}
                </Tag>
              ) : null}
              {st.isBookedFromVerified ? (
                <Tag tone="booked">Booked</Tag>
              ) : item.bookingStatus === "needs_booking" ? (
                <Tag tone="need">Needs booking</Tag>
              ) : null}
              {st.verifiedRef ? (
                <Tag tone="soft" data-proposed-ref>
                  Ref: <code className={styles.refCode}>{st.verifiedRef}</code>
                </Tag>
              ) : null}
            </div>
          ) : null}
          <ProposedLinks links={item.links} />
          {item.notes ? <p className={styles.notes}>{item.notes}</p> : null}
          <RecordPaidNote
            opId={op.opId}
            price={st.isConfirmedQuote ? item.plannedPrice : null}
            checked={st.recordPaid}
            onChange={st.setRecordPaid}
            busy={busy}
            showCaution={isSharedTrip && st.hasVerifiedSource}
          />
        </>
      )}
    </article>
  );
}

/** CHAT-4, GMAIL-4: Inline diff overlay inside an existing EventRow for a pending `update_item` op. */
export function ProposedEditOverlay({
  item,
  proposalId,
  op,
  busy = false,
  isSharedTrip = false,
  recentCurrencies = [],
  defaultCurrency,
  onApply,
  onDismiss,
}: {
  item: PlanItemDTO;
  proposalId: string;
  op: UpdateItemOp;
  busy?: boolean;
  isSharedTrip?: boolean;
  recentCurrencies?: string[];
  defaultCurrency?: string;
  onApply: OpApply;
  onDismiss: (proposalId: string, opId: string) => void;
}) {
  const st = useProposalEditorState(proposalId, op, busy, onApply, onDismiss);
  const { emailEvidence, uploadEvidence, emailVerifiedBooking } = op;
  const changes =
    op.changes.length > 0
      ? op.changes
      : Object.keys(op.patch).map((field) => ({ field, before: null, after: "Updated" }));

  return (
    <div
      className={styles.editOverlay}
      role="region"
      aria-label={`Proposed edit for ${op.itemTitle}`}
      data-proposed-edit-overlay={op.opId}
    >
      <div className={styles.overlayHead}>
        <span className={cx("mono", styles.proposedPill)}>Proposed edit</span>
        {st.actions("Apply edit", "edit to", op.itemTitle, styles.overlayActions)}
      </div>

      <EvidenceBlock email={emailEvidence} upload={uploadEvidence} />

      {st.editing ? (
        <ProposedItemEditor
          item={mergeItemWithPatch(item, op.patch)}
          isBookedLocked={item.bookingStatus === "booked"}
          lockType={item.type === "flight"}
          emailVerified={st.hasVerifiedSource}
          verifiedSource={uploadEvidence ? "upload" : "email"}
          initialEmailVerifiedBooking={emailVerifiedBooking}
          canRecordPaid={item.paidPrice === null}
          initialRecordPaid={st.recordPaid}
          recentCurrencies={recentCurrencies}
          fallbackCurrency={defaultCurrency}
          submitLabel="Save & Apply"
          busy={busy}
          serverError={st.serverError}
          onSubmit={async (edited, nextVerified, nextRecordPaid) => {
            st.setServerError(null);
            const patch = buildPatchFromEditedItem(item, edited);
            const hasVerified = Boolean(
              st.hasVerifiedSource &&
              nextVerified &&
              (nextVerified.bookingStatus !== undefined ||
                nextVerified.priceLabel !== undefined ||
                nextVerified.confirmationRef !== undefined),
            );
            if (Object.keys(patch).length === 0 && !hasVerified && !nextRecordPaid) {
              return st.setServerError("Change at least one field, or click Cancel.");
            }
            const err = await onApply(proposalId, op.opId, {
              ...(Object.keys(patch).length > 0 || hasVerified ? { patch } : {}),
              ...(st.hasVerifiedSource && nextVerified !== undefined ? { emailVerifiedBooking: nextVerified } : {}),
              ...(st.hasVerifiedSource && nextRecordPaid ? { recordPaid: true } : {}),
            });
            if (typeof err === "string" && err) st.setServerError(err);
          }}
          onCancel={st.cancelEdit}
        />
      ) : (
        <>
          {st.isBookedFromVerified || st.isConfirmedQuote || st.verifiedRef ? (
            <div className={styles.tags}>
              {st.isBookedFromVerified ? <Tag tone="booked">Booked</Tag> : null}
              {st.isConfirmedQuote ? <Tag tone="price">Confirmed quote</Tag> : null}
              {st.verifiedRef ? (
                <Tag tone="soft" data-proposed-ref>
                  Ref: <code className={styles.refCode}>{st.verifiedRef}</code>
                </Tag>
              ) : null}
            </div>
          ) : null}
          <ProposedLinks links={op.patch.links} />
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
          <RecordPaidNote
            opId={op.opId}
            price={
              st.isConfirmedQuote &&
              op.patch.plannedPrice !== null &&
              op.patch.plannedPrice !== undefined &&
              item.paidPrice === null
                ? op.patch.plannedPrice
                : null
            }
            checked={st.recordPaid}
            onChange={st.setRecordPaid}
            busy={busy}
            showCaution={isSharedTrip && st.hasVerifiedSource}
          />
        </>
      )}
    </div>
  );
}

/** CHAT-4: Inline danger-dashed banner inside an existing EventRow for a pending `delete_item` op. */
export function ProposedDeleteOverlay({
  proposalId,
  op,
  busy = false,
  onConfirmDelete,
  onKeep,
}: {
  proposalId: string;
  op: DeleteItemOp;
  busy?: boolean;
  onConfirmDelete: (proposalId: string, opId: string) => void;
  onKeep: (proposalId: string, opId: string) => void;
}) {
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
