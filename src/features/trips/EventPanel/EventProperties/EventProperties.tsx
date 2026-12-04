"use client";

import { useContext, useEffect, useRef, useState } from "react";
import type { ItemType, PlanItemDTO, TripMemberSummaryDTO } from "@/shared/dto";
import { flightReadyToBook } from "@/shared/booking";
import { itemInputOf } from "@/shared/fields";
import { formatMoney, PAID_AMOUNT_PATTERN, trimAmount } from "@/shared/money";
import { Button } from "@/components/ui/Button/Button";
import { Field } from "@/components/ui/Field/Field";
import { CheckIcon, CopyIcon } from "@/components/ui/Icon/icons";
import { InlineEdit } from "@/components/ui/InlineEdit/InlineEdit";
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
  /** A change to or from a flight clears the schedule, so the panel asks first (TRIP-9). */
  onTypeAcross: (type: ItemType) => void;
};

const STATUS_TEXT = { not_required: "Nothing to book", needs_booking: "Needs booking", booked: "Booked" } as const;

function paidText(paid: NonNullable<PlanItemDTO["paidPrice"]>, members: readonly TripMemberSummaryDTO[] = []): string {
  const base = `Paid ${formatMoney(paid.amount, paid.currency)} · ${fmtFullDate(paid.paidDate)}`;
  if (!paid.paidByUserId) return base;
  const payer = members.find((m) => m.id === paid.paidByUserId)?.name ?? "Former member";
  return `${base} · Paid by ${payer}`;
}

/**
 * The event's properties under its title (TRIP-10, BUDGET-8): type, booking, planned price, paid spend,
 * confirmation #, and AI origin — each edited where it is shown and saved on its own.
 */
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
  const [copiedRef, setCopiedRef] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const [quickPaying, setQuickPaying] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    };
  }, []);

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

  const defaultPaidBy =
    members.length > 1 && currentUserId && members.some((m) => m.id === currentUserId) ? currentUserId : "";

  const paid = useInlineField<PaidDraft>({
    read: () => paidDraftOf(item, defaultCurrency, today, defaultPaidBy),
    save: async (next, start) => {
      const r = await save(paidFields(next), paidFields(start));
      if (!r.ok) return r;
      const cleared = !next.amount.trim() && Boolean(start.amount.trim());
      if (!cleared) return r;
      return {
        ok: true,
        note: "Paid record cleared.",
        undo: () => save(paidFields(start), paidFields(next)),
      };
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

  // Saved straight from the view, so the panel waits for it like any other save before it closes.
  async function confirmAiPrice() {
    const start = itemInputOf(item).plannedPrice;
    const pending = save({ plannedPrice: start }, { plannedPrice: start }, { confirmPrice: true });
    edits?.track(pending);
    await pending;
  }

  async function markPaidSameAsPlanned() {
    if (!p || quickPaying) return;
    const trimmed = trimAmount(p.amount);
    if (!PAID_AMOUNT_PATTERN.test(trimmed)) {
      // Planned amount has >2 decimals: open the paid editor prefilled rounded to 2 decimals so user confirms.
      const rounded = Number(trimmed).toFixed(2);
      paid.open();
      paid.setDraft({
        amount: rounded,
        currency: p.currency,
        paidDate: today,
        ...(defaultPaidBy ? { paidByUserId: defaultPaidBy } : {}),
      });
      return;
    }
    setQuickPaying(true);
    const nextPaid = {
      amount: trimmed,
      currency: p.currency,
      paidDate: today,
      ...(defaultPaidBy ? { paidByUserId: defaultPaidBy } : {}),
    };
    const startPaid = itemInputOf(item).paidPrice;
    const pending = save({ paidPrice: nextPaid }, { paidPrice: startPaid });
    edits?.track(pending);
    await pending;
    setQuickPaying(false);
  }

  async function copyConfirmationRef() {
    if (!refValue) return;
    setCopyError(false);
    try {
      await navigator.clipboard.writeText(refValue);
      setCopiedRef(true);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopiedRef(false), 2000);
    } catch {
      setCopyError(true);
    }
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
                  // Becoming a flight, or no longer one, clears the schedule: the panel asks first.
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
                <Button variant="quiet" onClick={() => void confirmAiPrice()}>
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
                  onClick={() => void copyConfirmationRef()}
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
