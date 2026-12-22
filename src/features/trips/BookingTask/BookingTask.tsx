"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import type { BookingTaskDTO, PlanItemDTO, TripMemberSummaryDTO } from "@/shared/dto";
import { AMOUNT_PATTERN, formatMoney, PAID_AMOUNT_PATTERN, trimAmount } from "@/shared/money";
import { Button } from "@/components/ui/Button/Button";
import { defaultCurrency } from "@/components/ui/CurrencyOptions/CurrencyOptions";
import { CheckField, Field, FieldGrid } from "@/components/ui/Field/Field";
import { CalendarIcon, EditIcon } from "@/components/ui/Icon/icons";
import { KebabMenu } from "@/components/ui/Menu/Menu";
import { MoneyInput } from "@/components/ui/MoneyInput/MoneyInput";
import { defaultPaidByUser, PaidByOptions } from "@/components/ui/PaidByOptions/PaidByOptions";
import { useToast } from "@/components/ui/Toast/Toast";
import { viewStyles } from "@/features/trips/TripPage/ViewParts/ViewParts";
import { api } from "@/lib/api";
import { cx } from "@/lib/cx";
import { focusById, focusSoon } from "@/lib/dom";
import { dueText, fmtShort } from "@/lib/format";
import styles from "./BookingTask.module.css";

export type BookingRow = BookingTaskDTO & {
  itemVersion: number;
  canMarkBooked: boolean;
  itemType?: PlanItemDTO["type"];
  plannedPrice?: PlanItemDTO["plannedPrice"];
  confirmationRef?: string | null;
  hasPaidPrice?: boolean;
  paidPrice?: PlanItemDTO["paidPrice"];
  defaultCurrency?: string;
  recentCurrencies?: string[];
  members?: readonly TripMemberSummaryDTO[];
  currentUserId?: string;
};

type Saved = { version: number; dueDate: string | null; state: BookingTaskDTO["state"]; booked: boolean };

function pollFocus(selector: string, tries = 40) {
  const el = document.querySelector<HTMLElement>(selector);
  if (el) el.focus();
  else if (tries > 0) setTimeout(() => pollFocus(selector, tries - 1), 50);
}

/** BOOK-3, BOOK-4: one task in a booking list with inline confirm-booked and due-date editing. */
export function BookingTask({
  task,
  canEdit,
  onOpen,
  onDateSaved,
  onItemUpdated,
  emptyFocus,
}: {
  task: BookingRow;
  canEdit: boolean;
  onOpen: () => void;
  onDateSaved: (itemId: string, version: number) => void;
  onItemUpdated?: (item: PlanItemDTO) => void;
  emptyFocus: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const id = useId();
  const defaultCurr =
    task.plannedPrice?.currency ?? task.defaultCurrency ?? defaultCurrency(task.recentCurrencies ?? []);
  const defaultPaidBy = defaultPaidByUser(task.members ?? [], task.currentUserId);

  const [saved, setSaved] = useState<Saved | null>(null);
  const [mode, setMode] = useState<"idle" | "date" | "confirm">("idle");
  const [draft, setDraft] = useState("");
  const [confirmRef, setConfirmRef] = useState("");
  const [confirmAmount, setConfirmAmount] = useState("");
  const [confirmCurrency, setConfirmCurrency] = useState(defaultCurr);
  const [confirmPaid, setConfirmPaid] = useState(false);
  const [confirmPaidBy, setConfirmPaidBy] = useState(defaultPaidBy);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const current =
    saved && saved.version > task.itemVersion
      ? saved
      : { version: task.itemVersion, dueDate: task.dueDate, state: task.state, booked: false };
  const url = `/api/trips/${task.tripId}/items/${task.itemId}/booking`;

  async function send(
    bookingStatus: "needs_booking" | "booked",
    bookingDueDate: string | null,
    extra: Record<string, unknown> = {},
  ) {
    setBusy(true);
    setError(null);
    const r = await api<PlanItemDTO>("PATCH", url, {
      bookingStatus,
      bookingDueDate,
      expectedVersion: current.version,
      ...extra,
    });
    setBusy(false);
    if (!r.ok) {
      setError(r.message);
      if (r.status === 409) router.refresh();
      return null;
    }
    setSaved({
      version: r.data.version,
      dueDate: r.data.bookingDueDate,
      state: r.data.bookingDueState ?? "no_due_date",
      booked: r.data.bookingStatus === "booked",
    });
    return r.data;
  }

  function focusAfterBooking(): string {
    const row = document.querySelector(`[data-task="${task.itemId}"]`);
    const next = [row?.nextElementSibling, row?.previousElementSibling].find(
      (el): el is HTMLElement => el instanceof HTMLElement && el.dataset.task !== undefined,
    );
    return next ? `[data-task-open="${next.dataset.task}"]` : emptyFocus;
  }

  const closeMode = (focusSel: string) => {
    setMode("idle");
    setError(null);
    focusSoon(focusSel);
  };

  async function confirmBooked() {
    if (busy) return;
    const trimmedAmt = confirmAmount.trim();
    if (trimmedAmt && !AMOUNT_PATTERN.test(trimmedAmt)) {
      setError("Use zero or more, with up to 4 decimals.");
      return document.getElementById(`${id}-price`)?.focus();
    }
    const recordPaid = Boolean(confirmPaid && trimmedAmt && !task.hasPaidPrice);
    if (recordPaid && !PAID_AMOUNT_PATTERN.test(trimAmount(trimmedAmt))) {
      setError("Paid amount must have at most 12 integer digits and 2 decimal places.");
      return document.getElementById(`${id}-price`)?.focus();
    }

    const after = focusAfterBooking();
    const dueBefore = current.dueDate;
    const beforeSnapshot = {
      confirmationRef: task.confirmationRef ?? null,
      plannedPrice: task.plannedPrice
        ? { amount: task.plannedPrice.amount, currency: task.plannedPrice.currency, label: task.plannedPrice.label }
        : null,
      priceSource: task.plannedPrice?.source ?? null,
      paidPrice: task.paidPrice ?? null,
    };
    const trimmedRef = confirmRef.trim();
    const extra: Record<string, unknown> = {
      ...(trimmedRef ? { confirmationRef: trimmedRef } : task.confirmationRef ? { confirmationRef: null } : {}),
      ...(trimmedAmt
        ? { plannedPrice: { amount: trimmedAmt, currency: confirmCurrency, label: "quote" } }
        : task.plannedPrice
          ? { plannedPrice: null }
          : {}),
      ...(recordPaid
        ? { recordPaid: true, ...((task.members?.length ?? 0) > 1 ? { paidByUserId: confirmPaidBy || null } : {}) }
        : {}),
    };

    const booked = await send("booked", null, extra);
    if (!booked) return;
    setMode("idle");
    if (onItemUpdated) onItemUpdated(booked);
    else router.refresh();
    toast({
      message: `Marked "${task.itemTitle}" booked.`,
      actionLabel: "Undo",
      afterFocus: after,
      onAction: async () => {
        const back = await api<PlanItemDTO>("PATCH", url, {
          bookingStatus: "needs_booking",
          bookingDueDate: dueBefore,
          expectedVersion: booked.version,
          restoreSnapshot: beforeSnapshot,
        });
        if (!back.ok) return toast({ message: back.message });
        if (onItemUpdated) onItemUpdated(back.data);
        else router.refresh();
        toast({ message: `"${task.itemTitle}" is back on the booking list.` });
        pollFocus(`[data-book="${task.itemId}"]`);
      },
    });
  }

  async function saveDate(due: string | null) {
    if (busy) return;
    const done = await send("needs_booking", due);
    if (!done) return;
    setMode("idle");
    onDateSaved(task.itemId, done.version);
    if (onItemUpdated) onItemUpdated(done);
    else router.refresh();
    toast({
      message: due
        ? `"${task.itemTitle}": book by ${fmtShort(due)}.`
        : `Book-by date removed from "${task.itemTitle}".`,
    });
  }

  const startDate = () => {
    setDraft(current.dueDate ?? "");
    setError(null);
    setMode("date");
    focusById(`${id}-due`);
  };

  if (current.booked) return null;
  return (
    <li className={viewStyles.row} data-task={task.itemId}>
      <div className={viewStyles.main}>
        <p className={viewStyles.title}>
          <button type="button" className={styles.open} data-task-open={task.itemId} onClick={onOpen}>
            {task.itemTitle}
          </button>
        </p>
        <p className={viewStyles.sub} data-overdue={current.state === "overdue" || undefined}>
          {dueText(current.dueDate, current.state)}
        </p>
        {canEdit && !task.canMarkBooked ? (
          <p className={viewStyles.sub}>Add both airports and times to mark it booked.</p>
        ) : null}
      </div>
      {canEdit && mode === "idle" ? (
        <div className={viewStyles.side}>
          {task.canMarkBooked ? (
            <Button
              data-book={task.itemId}
              onClick={() => {
                setConfirmRef(task.confirmationRef ?? "");
                setConfirmAmount(task.plannedPrice ? trimAmount(task.plannedPrice.amount) : "");
                setConfirmCurrency(defaultCurr);
                setConfirmPaid(false);
                setConfirmPaidBy(defaultPaidBy);
                setError(null);
                setMode("confirm");
                focusById(`${id}-ref`);
              }}
              aria-label={`Mark ${task.itemTitle} booked`}
            >
              {busy ? "Saving…" : "Mark booked"}
            </Button>
          ) : null}
          <KebabMenu
            label={`More for ${task.itemTitle}`}
            data-due-edit={task.itemId}
            actions={[
              {
                label: current.dueDate ? "Change book-by date" : "Set book-by date",
                icon: <CalendarIcon />,
                onClick: startDate,
              },
              { label: "Open event", icon: <EditIcon />, onClick: onOpen },
            ]}
          />
        </div>
      ) : null}

      {mode === "date" ? (
        <form
          className={cx(viewStyles.full, viewStyles.form)}
          onSubmit={(e) => {
            e.preventDefault();
            if (draft) void saveDate(draft);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              closeMode(`[data-due-edit="${task.itemId}"]`);
            }
          }}
        >
          <Field label="Book by" htmlFor={`${id}-due`}>
            <input
              id={`${id}-due`}
              type="date"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${id}-error` : undefined}
            />
          </Field>
          <div className={viewStyles.actions}>
            {current.dueDate ? (
              <Button variant="quiet" onClick={() => void saveDate(null)}>
                Remove date
              </Button>
            ) : null}
            <Button variant="quiet" onClick={() => closeMode(`[data-due-edit="${task.itemId}"]`)}>
              Cancel
            </Button>
            <Button type="submit" variant="fill" disabled={!draft}>
              {busy ? "Saving…" : "Save"}
            </Button>
          </div>
        </form>
      ) : null}

      {canEdit && mode === "confirm" ? (
        <form
          className={cx(viewStyles.full, viewStyles.form)}
          data-book-quick-confirm={task.itemId}
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void confirmBooked();
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              closeMode(`[data-book="${task.itemId}"]`);
            }
          }}
        >
          <FieldGrid>
            <Field label="Confirmation # (optional)" htmlFor={`${id}-ref`}>
              <input
                id={`${id}-ref`}
                className={styles.codeInput}
                value={confirmRef}
                onChange={(e) => setConfirmRef(e.target.value)}
                maxLength={80}
              />
            </Field>
            <Field label="Confirmed price" htmlFor={`${id}-price`}>
              <MoneyInput
                amountId={`${id}-price`}
                currencyId={`${id}-curr`}
                amount={confirmAmount}
                currency={confirmCurrency}
                onAmount={setConfirmAmount}
                onCurrency={setConfirmCurrency}
                recent={task.recentCurrencies ?? []}
                currencyLabel="Confirmed price currency"
                placeholder="0"
              />
            </Field>
          </FieldGrid>
          {!task.hasPaidPrice && confirmAmount.trim().length > 0 ? (
            <CheckField
              checked={confirmPaid}
              disabled={busy}
              onChange={(e) => setConfirmPaid(e.target.checked)}
              data-book-record-paid={task.itemId}
              label={
                PAID_AMOUNT_PATTERN.test(trimAmount(confirmAmount.trim()))
                  ? `Also record ${formatMoney(trimAmount(confirmAmount.trim()), confirmCurrency)} as paid`
                  : "Also record as paid"
              }
            />
          ) : null}
          {!task.hasPaidPrice && confirmPaid && confirmAmount.trim() && (task.members?.length ?? 0) > 1 ? (
            <Field label="Paid by" htmlFor={`${id}-paid-by`}>
              <select
                id={`${id}-paid-by`}
                value={confirmPaidBy}
                disabled={busy}
                onChange={(e) => setConfirmPaidBy(e.target.value)}
                data-book-paid-by={task.itemId}
              >
                <PaidByOptions members={task.members!} />
              </select>
            </Field>
          ) : null}
          <div className={viewStyles.actions}>
            <Button variant="quiet" disabled={busy} onClick={() => closeMode(`[data-book="${task.itemId}"]`)}>
              Cancel
            </Button>
            <Button type="submit" variant="fill" disabled={busy} data-book-confirm={task.itemId}>
              {busy ? "Saving…" : "Confirm booked"}
            </Button>
          </div>
        </form>
      ) : null}
      {error ? (
        <p className={cx(viewStyles.full, styles.error)} id={`${id}-error`} role="alert">
          {error}
        </p>
      ) : null}
    </li>
  );
}
