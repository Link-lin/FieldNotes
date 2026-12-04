"use client";

import { useContext, useState } from "react";
import type { ItemType, PlanItemDTO, TripMemberSummaryDTO } from "@/shared/dto";
import { flightReadyToBook } from "@/shared/booking";
import { itemInputOf } from "@/shared/fields";
import { formatMoney, PAID_AMOUNT_PATTERN, trimAmount } from "@/shared/money";
import { Button } from "@/components/ui/Button/Button";
import { Field } from "@/components/ui/Field/Field";
import { CheckIcon, CopyIcon } from "@/components/ui/Icon/icons";
import { InlineEdit } from "@/components/ui/InlineEdit/InlineEdit";
import { defaultPaidByUser } from "@/components/ui/PaidByOptions/PaidByOptions";
import { useCopyFeedback } from "@/lib/clipboard";
import { dueText, fmtFullDate, priceText, TYPE_LABEL } from "@/lib/format";
import { PanelEdits, useInlineField, type FieldSaveResult } from "@/lib/use-inline-field";
import {
  bookingDraftOf,
  bookingFields,
  confirmationRefFields,
  errorId,
  fieldId,
  paidDraftOf,
  paidFields,
  priceDraftOf,
  priceFields,
  saveEventFields,
  saveFailure,
  type BookingDraft,
  type PaidDraft,
} from "../event-edit";
import { BookingFields } from "../BookingFields/BookingFields";
import { PaidFields } from "../PaidFields/PaidFields";
import { PriceFields } from "../PriceFields/PriceFields";
import styles from "./EventProperties.module.css";

type Props = {
  tripId: string;
  today: string;
  item: PlanItemDTO;
  canEdit: boolean;
  defaultCurrency: string;
  recentCurrencies: string[];
  members?: readonly TripMemberSummaryDTO[];
  currentUserId?: string;
  onSaved: (item: PlanItemDTO) => void;
  onTypeAcross: (type: ItemType) => void;
};

const STATUS_TEXT = { not_required: "Nothing to book", needs_booking: "Needs booking", booked: "Booked" } as const;

function paidText(paid: NonNullable<PlanItemDTO["paidPrice"]>, members: readonly TripMemberSummaryDTO[] = []): string {
  const base = `Paid ${formatMoney(paid.amount, paid.currency)} · ${fmtFullDate(paid.paidDate)}`;
  if (!paid.paidByUserId) return base;
  return `${base} · Paid by ${members.find((m) => m.id === paid.paidByUserId)?.name ?? "Former member"}`;
}

/** The event's properties under its title (TRIP-10, BUDGET-8), each edited and saved in place. */
export function EventProperties({
  tripId,
  today,
  item,
  canEdit,
  defaultCurrency,
  recentCurrencies,
  members = [],
  currentUserId,
  onSaved,
  onTypeAcross,
}: Props) {
  const isFlight = item.type === "flight";
  const edits = useContext(PanelEdits);
  const { status: copyStatus, copy } = useCopyFeedback(2000);
  const [quickPaying, setQuickPaying] = useState(false);
  const [copiedRef, copyError] = [copyStatus === "copied", copyStatus === "error"];

  const save = async (
    next: Record<string, unknown>,
    start: Record<string, unknown>,
    opts?: { confirmPrice?: boolean },
  ): Promise<FieldSaveResult & { item?: PlanItemDTO }> => {
    const r = await saveEventFields(tripId, item.id, next, start, opts);
    if (!r.ok) return saveFailure(r);
    onSaved(r.item);
    return { ok: true, item: r.item };
  };

  const trackSave = async (
    next: Record<string, unknown>,
    start: Record<string, unknown>,
    opts?: { confirmPrice?: boolean },
  ) => {
    const pending = save(next, start, opts);
    edits?.track(pending);
    await pending;
  };

  const type = useInlineField<ItemType>({
    read: () => item.type,
    save: (next, start) => save({ type: next }, { type: start }),
  });

  const booking = useInlineField<BookingDraft>({
    read: () => bookingDraftOf(item),
    save: async (next, start) => {
      const r = await save(bookingFields(next), bookingFields(start));
      if (!r.ok || next.status === start.status) return r;
      return {
        ok: true,
        note: next.status === "booked" ? "Marked booked." : "Saved",
        undo: () => save(bookingFields(start), bookingFields(next)),
      };
    },
  });

  const price = useInlineField({
    read: () => priceDraftOf(item, defaultCurrency),
    save: (next, start) => save(priceFields(next), priceFields(start)),
  });

  const defaultPaidBy = defaultPaidByUser(members, currentUserId);

  const paid = useInlineField<PaidDraft>({
    read: () => paidDraftOf(item, defaultCurrency, today, defaultPaidBy),
    save: async (next, start) => {
      const r = await save(paidFields(next), paidFields(start));
      if (!r.ok || next.amount.trim() || !start.amount.trim()) return r;
      return { ok: true, note: "Paid record cleared.", undo: () => save(paidFields(start), paidFields(next)) };
    },
  });

  const confRef = useInlineField<string>({
    read: () => item.confirmationRef ?? "",
    save: (next, start) => save(confirmationRefFields(next), confirmationRefFields(start)),
  });

  const f = item.flightDetails;
  const flightReady = !!f && flightReadyToBook({ departure: f.departure, arrival: f.arrival });
  const p = item.plannedPrice;
  const paidPrice = item.paidPrice;
  const refValue = item.confirmationRef;

  async function markPaidSameAsPlanned() {
    if (!p || quickPaying) return;
    const trimmed = trimAmount(p.amount);
    const base = { currency: p.currency, paidDate: today, ...(defaultPaidBy ? { paidByUserId: defaultPaidBy } : {}) };
    if (!PAID_AMOUNT_PATTERN.test(trimmed)) {
      paid.open();
      paid.setDraft({ amount: Number(trimmed).toFixed(2), ...base });
      return;
    }
    setQuickPaying(true);
    await trackSave({ paidPrice: { amount: trimmed, ...base } }, { paidPrice: itemInputOf(item).paidPrice });
    setQuickPaying(false);
  }

  return (
    <dl className={styles.props}>
      <dt>Type</dt>
      <dd>
        <InlineEdit
          label="Type"
          canEdit={canEdit}
          editing={type.editing}
          onEdit={type.open}
          onCommit={() => void type.commit()}
          onCancel={type.cancel}
          status={type.status}
          controls={({ describedBy }) => (
            <Field label="Type" htmlFor={fieldId("type")}>
              <select
                id={fieldId("type")}
                value={type.draft}
                aria-describedby={describedBy}
                onChange={(e) => {
                  const next = e.target.value as ItemType;
                  if ((next === "flight") !== isFlight) {
                    type.cancel();
                    onTypeAcross(next);
                  } else void type.commit(next);
                }}
              >
                {(Object.keys(TYPE_LABEL) as ItemType[]).map((k) => (
                  <option key={k} value={k}>
                    {TYPE_LABEL[k]}
                  </option>
                ))}
              </select>
            </Field>
          )}
        >
          {TYPE_LABEL[item.type]}
        </InlineEdit>
      </dd>

      <dt>Booking</dt>
      <dd>
        <InlineEdit
          label="Booking"
          valueText={STATUS_TEXT[item.bookingStatus]}
          canEdit={canEdit}
          editing={booking.editing}
          onEdit={booking.open}
          onCommit={() => void booking.commit()}
          onCancel={booking.cancel}
          status={booking.status}
          onUndo={() => void booking.undo()}
          controls={({ describedBy }) => (
            <BookingFields
              value={booking.draft}
              onChange={(patch) => booking.setDraft((d) => ({ ...d, ...patch }))}
              error={booking.error}
              isFlight={isFlight}
              flightReady={flightReady}
              describedBy={describedBy}
            />
          )}
        >
          <span className={styles.booking} data-state={item.bookingStatus} data-due={item.bookingDueState ?? undefined}>
            {STATUS_TEXT[item.bookingStatus]}
            {item.bookingStatus === "needs_booking" ? (
              <span className={styles.due}> · {dueText(item.bookingDueDate, item.bookingDueState ?? "upcoming")}</span>
            ) : null}
          </span>
        </InlineEdit>
      </dd>

      {canEdit || p ? (
        <>
          <dt>Planned price</dt>
          <dd>
            <InlineEdit
              label="Planned price"
              valueText={p ? priceText(p) : undefined}
              placeholder="Add a price"
              empty={!p}
              canEdit={canEdit}
              editing={price.editing}
              onEdit={price.open}
              onCommit={() => void price.commit()}
              onCancel={price.cancel}
              status={price.status}
              controls={({ describedBy }) => (
                <PriceFields
                  value={price.draft}
                  onChange={(patch) => price.setDraft((d) => ({ ...d, ...patch }))}
                  error={price.error}
                  recentCurrencies={recentCurrencies}
                  describedBy={describedBy}
                />
              )}
            >
              {p ? priceText(p) : ""}
            </InlineEdit>
            {canEdit && p?.source === "ai" && !price.editing ? (
              <p className={styles.aiPrice}>
                <span className="note">An AI estimate until you check it.</span>
                <Button
                  variant="quiet"
                  onClick={() =>
                    void trackSave(
                      { plannedPrice: itemInputOf(item).plannedPrice },
                      { plannedPrice: itemInputOf(item).plannedPrice },
                      { confirmPrice: true },
                    )
                  }
                >
                  I checked this price
                </Button>
              </p>
            ) : null}
          </dd>
        </>
      ) : null}

      {canEdit || paidPrice ? (
        <>
          <dt>Paid</dt>
          <dd>
            <InlineEdit
              label="Paid"
              valueText={paidPrice ? paidText(paidPrice, members) : undefined}
              placeholder="Not recorded"
              empty={!paidPrice}
              canEdit={canEdit}
              editing={paid.editing}
              onEdit={paid.open}
              onCommit={() => void paid.commit()}
              onCancel={paid.cancel}
              status={paid.status}
              onUndo={() => void paid.undo()}
              controls={({ describedBy }) => (
                <PaidFields
                  value={paid.draft}
                  onChange={(patch) => paid.setDraft((d) => ({ ...d, ...patch }))}
                  onClear={
                    paid.draft.amount.trim()
                      ? () =>
                          void paid.commit({
                            amount: "",
                            currency: paid.draft.currency,
                            paidDate: today,
                            paidByUserId: "",
                          })
                      : undefined
                  }
                  error={paid.error}
                  recentCurrencies={recentCurrencies}
                  members={members}
                  hasFormerPaidBy={Boolean(item.paidPrice?.paidByUserId)}
                  describedBy={describedBy}
                />
              )}
            >
              {paidPrice ? <span className={styles.paidValue}>{paidText(paidPrice, members)}</span> : ""}
            </InlineEdit>
            {canEdit && p && !paidPrice && !paid.editing ? (
              <div className={styles.quickRow}>
                <Button
                  variant="quiet"
                  disabled={quickPaying}
                  onClick={() => void markPaidSameAsPlanned()}
                  data-mark-paid-planned
                >
                  <CheckIcon />
                  {quickPaying ? "Saving…" : "Mark paid (same as planned)"}
                </Button>
              </div>
            ) : null}
          </dd>
        </>
      ) : null}

      {canEdit || refValue ? (
        <>
          <dt>Confirmation #</dt>
          <dd>
            <div className={styles.refRow}>
              <InlineEdit
                label="Confirmation #"
                valueText={refValue ?? undefined}
                placeholder="Add confirmation code"
                empty={!refValue}
                canEdit={canEdit}
                editing={confRef.editing}
                onEdit={confRef.open}
                onCommit={() => void confRef.commit()}
                onCancel={confRef.cancel}
                status={confRef.status}
                controls={({ describedBy }) => (
                  <Field
                    label="Confirmation #"
                    htmlFor={fieldId("confirmationRef")}
                    error={confRef.error("confirmationRef")}
                    errorId={errorId("confirmationRef")}
                  >
                    <input
                      id={fieldId("confirmationRef")}
                      className={styles.codeInput}
                      value={confRef.draft}
                      onChange={(e) => confRef.setDraft(e.target.value)}
                      maxLength={80}
                      placeholder="PNR or reservation code"
                      aria-invalid={!!confRef.error("confirmationRef") || undefined}
                      aria-describedby={
                        [confRef.error("confirmationRef") ? errorId("confirmationRef") : null, describedBy]
                          .filter(Boolean)
                          .join(" ") || undefined
                      }
                    />
                  </Field>
                )}
              >
                {refValue ? (
                  <code className={styles.refCode} data-confirmation-ref>
                    {refValue}
                  </code>
                ) : (
                  ""
                )}
              </InlineEdit>
              {refValue && !confRef.editing ? (
                <Button
                  type="button"
                  variant="quiet"
                  className={styles.copyBtn}
                  onClick={() => void copy(refValue)}
                  aria-label={copiedRef ? "Confirmation number copied" : `Copy confirmation number ${refValue}`}
                  data-copy-confirmation-ref
                >
                  {copiedRef ? <CheckIcon /> : <CopyIcon />}
                  {copiedRef ? "Copied" : "Copy"}
                </Button>
              ) : null}
            </div>
            <span className="visually-hidden" role="status" aria-live="polite">
              {copiedRef ? "Confirmation number copied." : copyError ? "Could not copy confirmation number." : ""}
            </span>
          </dd>
        </>
      ) : null}

      {item.source === "ai" && item.reviewedAt ? (
        <>
          <dt>Origin</dt>
          <dd>AI suggestion, reviewed</dd>
        </>
      ) : null}
    </dl>
  );
}
