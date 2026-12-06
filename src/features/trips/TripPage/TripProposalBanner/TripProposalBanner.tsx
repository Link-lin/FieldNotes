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
import { CheckIcon, EditIcon, ResetIcon, SparkleIcon } from "@/components/ui/Icon/icons";
import { MoneyInput } from "@/components/ui/MoneyInput/MoneyInput";
import { TimeZoneSelect } from "@/components/ui/TimeZoneSelect/TimeZoneSelect";
import type { AiChatContext } from "@/features/trips/AiChatPanel/AiChatPanel";
import { cx } from "@/lib/cx";
import { focusSoon } from "@/lib/dom";
import { fieldError } from "@/lib/form-errors";
import { dateRangeLabel } from "@/lib/format";
import styles from "./TripProposalBanner.module.css";

function tripDetailDiffs(trip: TripDetailDTO["trip"], op: SetTripDetailsOp) {
  const rows: Array<{ label: string; before: string; after: string }> = [];
  if (op.title !== undefined && op.title !== trip.title)
    rows.push({ label: "Title", before: trip.title, after: op.title });
  if (op.destination !== undefined && op.destination !== trip.destination)
    rows.push({ label: "Destination", before: trip.destination, after: op.destination });
  if (op.startDate !== undefined || op.endDate !== undefined) {
    const nextStart = op.startDate ?? trip.startDate;
    const nextEnd = op.endDate ?? trip.endDate;
    if (nextStart !== trip.startDate || nextEnd !== trip.endDate)
      rows.push({
        label: "Dates",
        before: dateRangeLabel(trip),
        after: dateRangeLabel({ startDate: nextStart, endDate: nextEnd }),
      });
  }
  if (op.timeZone !== undefined && op.timeZone !== trip.timeZone)
    rows.push({ label: "Time zone", before: trip.timeZone, after: op.timeZone });
  if (op.budget !== undefined) {
    const fmt = (b: { amount: string; currency: string } | null) =>
      b ? formatMoney(b.amount, b.currency) : "No budget";
    const [before, after] = [fmt(trip.budget), fmt(op.budget)];
    if (before !== after) rows.push({ label: "Budget", before, after });
  }
  return rows;
}

/** CHAT-4: Inline banner in trip header for a pending `set_trip_details` proposal (owners only). */
export function TripProposalBanner({
  trip,
  proposalId,
  op,
  busy,
  recentCurrencies = [],
  stagedOverride,
  onStageOverride,
  onAskAi,
  onApply,
  onDismiss,
}: {
  trip: TripDetailDTO["trip"];
  proposalId: string;
  op: SetTripDetailsOp;
  busy: boolean;
  recentCurrencies?: string[];
  stagedOverride?: ApplyProposalOverride;
  onStageOverride?: (opId: string, override: ApplyProposalOverride | null) => void;
  onAskAi?: (ctx: AiChatContext) => void;
  onApply: (proposalId: string, opId: string, override?: ApplyProposalOverride) => Promise<string | null> | void;
  onDismiss: (proposalId: string, opId: string) => void;
}) {
  const idPrefix = useId();
  const [editing, setEditing] = useState(false);
  const effOp: SetTripDetailsOp = stagedOverride?.tripDetails
    ? { opId: op.opId, kind: op.kind, status: op.status, ...stagedOverride.tripDetails }
    : op;
  const hasStagedEdit = Boolean(stagedOverride?.tripDetails);
  const initDraft = () => {
    const b = effOp.budget !== undefined ? effOp.budget : trip.budget;
    return {
      title: effOp.title ?? trip.title,
      destination: effOp.destination ?? trip.destination,
      startDate: effOp.startDate ?? trip.startDate,
      endDate: effOp.endDate ?? trip.endDate,
      timeZone: effOp.timeZone ?? trip.timeZone,
      budgetAmount: b ? trimAmount(b.amount) : "",
      budgetCurrency: b?.currency ?? defaultCurrency(recentCurrencies),
    };
  };
  const [draft, setDraft] = useState(initDraft);
  const [errors, setErrors] = useState<FieldError[]>([]);
  const [serverError, setServerError] = useState<string | null>(null);
  const editBtnRef = useRef<HTMLButtonElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (editing) titleInputRef.current?.focus();
  }, [editing]);

  const diffs = tripDetailDiffs(trip, effOp);
  if (diffs.length === 0 && !editing) return null;

  const err = (path: string) => fieldError(errors, path);
  const fieldId = (name: string) => `${idPrefix}-${name}`;
  const setField = <K extends keyof typeof draft>(k: K, v: (typeof draft)[K]) => setDraft((d) => ({ ...d, [k]: v }));

  function cancelEditing() {
    setEditing(false);
    setErrors([]);
    setServerError(null);
    focusSoon(() => editBtnRef.current);
  }

  function validateCandidate(): SetTripDetailsOverride | null {
    setErrors([]);
    setServerError(null);

    const trimmedBudget = draft.budgetAmount.trim();
    const nextBudget = trimmedBudget ? { amount: trimmedBudget, currency: draft.budgetCurrency } : null;
    const candidate: SetTripDetailsOverride = {};
    if (draft.title.trim() !== trip.title) candidate.title = draft.title.trim();
    if (draft.destination.trim() !== trip.destination) candidate.destination = draft.destination.trim();
    if (draft.startDate !== trip.startDate || draft.endDate !== trip.endDate) {
      candidate.startDate = draft.startDate;
      candidate.endDate = draft.endDate;
    }
    if (draft.timeZone !== trip.timeZone) candidate.timeZone = draft.timeZone;
    const keyOf = (b: { amount: string; currency: string } | null) =>
      b ? `${trimAmount(b.amount)}:${b.currency}` : "";
    if (keyOf(trip.budget) !== keyOf(nextBudget)) candidate.budget = nextBudget;

    const parsed = setTripDetailsOverrideSchema.safeParse(candidate);
    if (!parsed.success) {
      const fieldErrors = toFieldErrors(parsed.error);
      setErrors(fieldErrors);
      if (!fieldErrors.some((f) => f.path)) {
        setServerError(fieldErrors[0]?.message ?? "Change at least one trip detail, or click Cancel.");
      }
      return null;
    }
    return parsed.data;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const validated = validateCandidate();
    if (!validated) return;
    const errMsg = await onApply(proposalId, op.opId, { tripDetails: validated });
    if (typeof errMsg === "string" && errMsg) setServerError(errMsg);
  }

  function handleSaveDraft() {
    if (busy || !onStageOverride) return;
    const validated = validateCandidate();
    if (!validated) return;
    onStageOverride(op.opId, { tripDetails: validated });
    cancelEditing();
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
          {hasStagedEdit ? (
            <span className={cx("mono", styles.editedPill)} data-proposed-edited={op.opId}>
              Edited
            </span>
          ) : null}
          <strong className={styles.heading}>Trip detail updates</strong>
        </div>
        {!editing ? (
          <div className={styles.actions}>
            <Button
              variant="fill"
              disabled={busy}
              onClick={() => void onApply(proposalId, op.opId, stagedOverride)}
              aria-label="Apply proposed trip details"
              data-proposed-apply={op.opId}
            >
              <CheckIcon />
              {busy ? "Applying…" : "Apply"}
            </Button>
            <Button
              ref={editBtnRef}
              variant="quiet"
              className={styles.quietRaised}
              disabled={busy}
              onClick={() => {
                setDraft(initDraft());
                setErrors([]);
                setServerError(null);
                setEditing(true);
              }}
              aria-label="Edit proposed trip details"
              data-trip-proposal-edit
            >
              <EditIcon />
              Edit
            </Button>
            {onAskAi ? (
              <Button
                variant="quiet"
                className={styles.quietRaised}
                disabled={busy}
                onClick={() =>
                  onAskAi({
                    kind: "proposal",
                    proposalId,
                    opId: op.opId,
                    label: "Trip detail updates",
                  })
                }
                aria-label="Ask AI about proposed trip details"
                data-proposed-ask-ai={op.opId}
              >
                <SparkleIcon />
                Ask AI
              </Button>
            ) : null}
            {hasStagedEdit && onStageOverride ? (
              <Button
                variant="quiet"
                className={styles.quietRaised}
                disabled={busy}
                onClick={() => onStageOverride(op.opId, null)}
                aria-label="Reset edits to proposed trip details"
                data-proposed-reset={op.opId}
              >
                <ResetIcon />
                Reset
              </Button>
            ) : null}
            <Button
              variant="quiet"
              className={styles.quietRaised}
              disabled={busy}
              onClick={() => onDismiss(proposalId, op.opId)}
              aria-label="Dismiss proposed trip details"
              data-proposed-dismiss={op.opId}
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
                value={draft.title}
                onChange={(e) => setField("title", e.target.value)}
                maxLength={120}
              />
            </Field>
            <Field label="Destination" htmlFor={fieldId("destination")} error={err("destination")}>
              <input
                id={fieldId("destination")}
                value={draft.destination}
                onChange={(e) => setField("destination", e.target.value)}
                maxLength={160}
              />
            </Field>
            <Field label="Start date" htmlFor={fieldId("startDate")} error={err("startDate")}>
              <input
                id={fieldId("startDate")}
                type="date"
                value={draft.startDate}
                onChange={(e) => setField("startDate", e.target.value)}
              />
            </Field>
            <Field label="End date" htmlFor={fieldId("endDate")} error={err("endDate")}>
              <input
                id={fieldId("endDate")}
                type="date"
                value={draft.endDate}
                min={draft.startDate || undefined}
                onChange={(e) => setField("endDate", e.target.value)}
              />
            </Field>
          </div>
          <TimeZoneSelect
            id={fieldId("timeZone")}
            label="Time zone"
            value={draft.timeZone}
            onChange={(v) => setField("timeZone", v)}
            place={null}
            currentZone={trip.timeZone}
            fromPlace={false}
            error={err("timeZone")}
          />
          <Field label="Budget" htmlFor={fieldId("budget")} error={err("budget")}>
            <MoneyInput
              amountId={fieldId("budget")}
              currencyId={fieldId("budgetCurrency")}
              amount={draft.budgetAmount}
              currency={draft.budgetCurrency}
              onAmount={(v) => setField("budgetAmount", v)}
              onCurrency={(v) => setField("budgetCurrency", v)}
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
            {onStageOverride ? (
              <Button
                type="button"
                variant="outline"
                className={styles.quietRaised}
                disabled={busy}
                onClick={handleSaveDraft}
                data-trip-proposal-save-draft
              >
                Save draft
              </Button>
            ) : null}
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
