"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  setTripDetailsOverrideSchema,
  type ApplyProposalOverride,
  type SetTripDetailsOp,
  type SetTripDetailsOverride,
} from "@/shared/ai-chat";
import type { FieldError, TripDetailDTO } from "@/shared/dto";
import { formatMoney, trimAmount } from "@/shared/money";
import { toFieldErrors } from "@/shared/schemas";
import { Banner } from "@/components/ui/Banner/Banner";
import { Button } from "@/components/ui/Button/Button";
import { defaultCurrency } from "@/components/ui/CurrencyOptions/CurrencyOptions";
import { Field } from "@/components/ui/Field/Field";
import { CheckIcon, EditIcon } from "@/components/ui/Icon/icons";
import { MoneyInput } from "@/components/ui/MoneyInput/MoneyInput";
import { TimeZoneSelect } from "@/components/ui/TimeZoneSelect/TimeZoneSelect";
import { cx } from "@/lib/cx";
import { dateRangeLabel } from "@/lib/format";
import styles from "./TripProposalBanner.module.css";

type Props = {
  trip: TripDetailDTO["trip"];
  proposalId: string;
  op: SetTripDetailsOp;
  busy: boolean;
  recentCurrencies?: string[];
  onApply: (proposalId: string, opId: string, override?: ApplyProposalOverride) => Promise<string | null> | void;
  onDismiss: (proposalId: string, opId: string) => void;
};

type DiffRow = {
  label: string;
  before: string;
  after: string;
};

function tripDetailDiffs(trip: TripDetailDTO["trip"], op: SetTripDetailsOp): DiffRow[] {
  const rows: DiffRow[] = [];
  if (op.title !== undefined && op.title !== trip.title) {
    rows.push({ label: "Title", before: trip.title, after: op.title });
  }
  if (op.destination !== undefined && op.destination !== trip.destination) {
    rows.push({ label: "Destination", before: trip.destination, after: op.destination });
  }
  if (op.startDate !== undefined || op.endDate !== undefined) {
    const nextStart = op.startDate ?? trip.startDate;
    const nextEnd = op.endDate ?? trip.endDate;
    if (nextStart !== trip.startDate || nextEnd !== trip.endDate) {
      rows.push({
        label: "Dates",
        before: dateRangeLabel(trip),
        after: dateRangeLabel({ startDate: nextStart, endDate: nextEnd }),
      });
    }
  }
  if (op.timeZone !== undefined && op.timeZone !== trip.timeZone) {
    rows.push({ label: "Time zone", before: trip.timeZone, after: op.timeZone });
  }
  if (op.budget !== undefined) {
    const before = trip.budget ? formatMoney(trip.budget.amount, trip.budget.currency) : "No budget";
    const after = op.budget ? formatMoney(op.budget.amount, op.budget.currency) : "No budget";
    if (before !== after) {
      rows.push({ label: "Budget", before, after });
    }
  }
  return rows;
}

/**
 * CHAT-4: Inline banner in the trip header area for a pending `set_trip_details` proposal (owners only).
 * Shows explicit before → after values for title, destination, dates, time zone, or budget.
 */
export function TripProposalBanner({ trip, proposalId, op, busy, recentCurrencies = [], onApply, onDismiss }: Props) {
  const idPrefix = useId();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(op.title ?? trip.title);
  const [destination, setDestination] = useState(op.destination ?? trip.destination);
  const [startDate, setStartDate] = useState(op.startDate ?? trip.startDate);
  const [endDate, setEndDate] = useState(op.endDate ?? trip.endDate);
  const [timeZone, setTimeZone] = useState(op.timeZone ?? trip.timeZone);
  const initialBudget = op.budget !== undefined ? op.budget : trip.budget;
  const [budgetAmount, setBudgetAmount] = useState(initialBudget ? trimAmount(initialBudget.amount) : "");
  const [budgetCurrency, setBudgetCurrency] = useState(initialBudget?.currency ?? defaultCurrency(recentCurrencies));
  const [errors, setErrors] = useState<FieldError[]>([]);
  const [serverError, setServerError] = useState<string | null>(null);
  const editBtnRef = useRef<HTMLButtonElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (editing) titleInputRef.current?.focus();
  }, [editing]);

  const diffs = tripDetailDiffs(trip, op);
  if (diffs.length === 0 && !editing) return null;

  const err = (path: string) => errors.find((e) => e.path === path || e.path.startsWith(`${path}.`))?.message;
  const fieldId = (name: string) => `${idPrefix}-${name}`;

  function startEditing() {
    setTitle(op.title ?? trip.title);
    setDestination(op.destination ?? trip.destination);
    setStartDate(op.startDate ?? trip.startDate);
    setEndDate(op.endDate ?? trip.endDate);
    setTimeZone(op.timeZone ?? trip.timeZone);
    const b = op.budget !== undefined ? op.budget : trip.budget;
    setBudgetAmount(b ? trimAmount(b.amount) : "");
    setBudgetCurrency(b?.currency ?? defaultCurrency(recentCurrencies));
    setErrors([]);
    setServerError(null);
    setEditing(true);
  }

  function cancelEditing() {
    setEditing(false);
    setErrors([]);
    setServerError(null);
    requestAnimationFrame(() => editBtnRef.current?.focus());
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setErrors([]);
    setServerError(null);

    const trimmedBudget = budgetAmount.trim();
    const nextBudget = trimmedBudget ? { amount: trimmedBudget, currency: budgetCurrency } : null;
    const candidate: SetTripDetailsOverride = {};
    if (title.trim() !== trip.title) candidate.title = title.trim();
    if (destination.trim() !== trip.destination) candidate.destination = destination.trim();
    if (startDate !== trip.startDate) candidate.startDate = startDate;
    if (endDate !== trip.endDate) candidate.endDate = endDate;
    if (timeZone !== trip.timeZone) candidate.timeZone = timeZone;
    const prevBudgetKey = trip.budget ? `${trimAmount(trip.budget.amount)}:${trip.budget.currency}` : "";
    const nextBudgetKey = nextBudget ? `${trimAmount(nextBudget.amount)}:${nextBudget.currency}` : "";
    if (prevBudgetKey !== nextBudgetKey) candidate.budget = nextBudget;

    // Validate date pair together even if only one changed against current trip dates.
    if (candidate.startDate || candidate.endDate) {
      candidate.startDate = startDate;
      candidate.endDate = endDate;
    }

    const parsed = setTripDetailsOverrideSchema.safeParse(candidate);
    if (!parsed.success) {
      const fieldErrors = toFieldErrors(parsed.error);
      setErrors(fieldErrors);
      if (!fieldErrors.some((f) => f.path)) {
        setServerError(fieldErrors[0]?.message ?? "Change at least one trip detail, or click Cancel.");
      }
      return;
    }

    const errMsg = await onApply(proposalId, op.opId, { tripDetails: parsed.data });
    if (typeof errMsg === "string" && errMsg) {
      setServerError(errMsg);
    }
  }

  return (
    <section
      className={styles.banner}
      role="region"
      aria-label="Proposed trip details"
      data-trip-proposal-banner={op.opId}
    >
      <div className={styles.head}>
        <div className={styles.titleRow}>
          <span className={cx("mono", styles.pill)}>Proposed</span>
          <strong className={styles.heading}>Trip detail updates</strong>
        </div>
        {!editing ? (
          <div className={styles.actions}>
            <Button
              variant="fill"
              disabled={busy}
              onClick={() => void onApply(proposalId, op.opId)}
              aria-label="Apply proposed trip details"
            >
              <CheckIcon />
              {busy ? "Applying…" : "Apply"}
            </Button>
            <Button
              ref={editBtnRef}
              variant="quiet"
              className={styles.quietRaised}
              disabled={busy}
              onClick={startEditing}
              aria-label="Edit proposed trip details"
              data-trip-proposal-edit
            >
              <EditIcon />
              Edit
            </Button>
            <Button
              variant="quiet"
              className={styles.quietRaised}
              disabled={busy}
              onClick={() => onDismiss(proposalId, op.opId)}
              aria-label="Dismiss proposed trip details"
            >
              Dismiss
            </Button>
          </div>
        ) : null}
      </div>

      {editing ? (
        <form
          className={styles.editForm}
          noValidate
          onSubmit={(e) => void handleSubmit(e)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              e.preventDefault();
              cancelEditing();
            }
          }}
        >
          {serverError ? (
            <Banner tone="danger" role="alert">
              {serverError}
            </Banner>
          ) : null}
          <div className={styles.editGrid}>
            <Field label="Title" htmlFor={fieldId("title")} error={err("title")}>
              <input
                ref={titleInputRef}
                id={fieldId("title")}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={120}
              />
            </Field>
            <Field label="Destination" htmlFor={fieldId("destination")} error={err("destination")}>
              <input
                id={fieldId("destination")}
                value={destination}
                onChange={(e) => setDestination(e.target.value)}
                maxLength={160}
              />
            </Field>
            <Field label="Start date" htmlFor={fieldId("startDate")} error={err("startDate")}>
              <input
                id={fieldId("startDate")}
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
              />
            </Field>
            <Field label="End date" htmlFor={fieldId("endDate")} error={err("endDate")}>
              <input
                id={fieldId("endDate")}
                type="date"
                value={endDate}
                min={startDate || undefined}
                onChange={(e) => setEndDate(e.target.value)}
              />
            </Field>
          </div>
          <TimeZoneSelect
            id={fieldId("timeZone")}
            label="Time zone"
            value={timeZone}
            onChange={setTimeZone}
            place={null}
            currentZone={trip.timeZone}
            fromPlace={false}
            error={err("timeZone")}
          />
          <Field label="Budget" htmlFor={fieldId("budget")} error={err("budget")}>
            <MoneyInput
              amountId={fieldId("budget")}
              currencyId={fieldId("budgetCurrency")}
              amount={budgetAmount}
              currency={budgetCurrency}
              onAmount={setBudgetAmount}
              onCurrency={setBudgetCurrency}
              recent={recentCurrencies}
              currencyLabel="Budget currency"
              placeholder="No budget"
            />
          </Field>
          <div className={styles.editActions}>
            <Button
              type="button"
              variant="quiet"
              className={styles.quietRaised}
              disabled={busy}
              onClick={cancelEditing}
            >
              Cancel
            </Button>
            <Button type="submit" variant="fill" disabled={busy}>
              <CheckIcon />
              {busy ? "Saving…" : "Save & Apply"}
            </Button>
          </div>
        </form>
      ) : (
        <dl className={styles.diffs}>
          {diffs.map((row) => (
            <div key={row.label} className={styles.diffRow}>
              <dt className={cx("mono", styles.fieldLabel)}>{row.label}</dt>
              <dd className={styles.values}>
                <span className={styles.before}>{row.before}</span>
                <span className={styles.arrow} aria-hidden="true">
                  →
                </span>
                <span className={styles.after}>{row.after}</span>
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
