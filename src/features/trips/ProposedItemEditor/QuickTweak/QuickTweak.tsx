"use client";

import { useEffect, useId, useRef, useState } from "react";
import { aiProposedItemSchema, type AiProposedItem } from "@/shared/ai-chat";
import type { FieldError } from "@/shared/dto";
import { trimAmount } from "@/shared/money";
import { shiftLocalTime } from "@/shared/quick-add";
import { toFieldErrors } from "@/shared/schemas";
import { Button } from "@/components/ui/Button/Button";
import { defaultCurrency } from "@/components/ui/CurrencyOptions/CurrencyOptions";
import { Field } from "@/components/ui/Field/Field";
import { CheckIcon } from "@/components/ui/Icon/icons";
import { MoneyInput } from "@/components/ui/MoneyInput/MoneyInput";
import { fieldError } from "@/lib/form-errors";
import styles from "./QuickTweak.module.css";

/** Fast inline pre-apply tweak strip for title, date/time (±30m), and planned price. */
export function QuickTweak({
  opId,
  item,
  recentCurrencies = [],
  fallbackCurrency,
  busy = false,
  serverError,
  onSave,
  onFullEdit,
  onCancel,
}: {
  opId: string;
  item: AiProposedItem;
  recentCurrencies?: string[];
  fallbackCurrency?: string;
  busy?: boolean;
  serverError?: string | null;
  onSave: (edited: AiProposedItem) => void;
  onFullEdit: (draftSoFar: AiProposedItem) => void;
  onCancel: () => void;
}) {
  const idPrefix = useId();
  const titleRef = useRef<HTMLInputElement | null>(null);
  const isFlight = item.type === "flight";

  const [title, setTitle] = useState(item.title);
  const [localDate, setLocalDate] = useState(isFlight ? (item.plannedDepartureDate ?? "") : (item.localDate ?? ""));
  const [localTime, setLocalTime] = useState(
    isFlight
      ? item.departure.localDateTime
        ? item.departure.localDateTime.slice(11, 16)
        : ""
      : (item.localTime ?? ""),
  );
  const [flightDepDate, setFlightDepDate] = useState(
    isFlight && item.departure.localDateTime ? item.departure.localDateTime.slice(0, 10) : "",
  );
  const [priceAmount, setPriceAmount] = useState(item.plannedPrice ? trimAmount(item.plannedPrice.amount) : "");
  const [priceCurrency, setPriceCurrency] = useState(
    item.plannedPrice?.currency ?? fallbackCurrency ?? defaultCurrency(recentCurrencies),
  );
  const [errors, setErrors] = useState<FieldError[]>([]);

  useEffect(() => {
    titleRef.current?.focus();
  }, []);

  const err = (path: string) => fieldError(errors, path);
  const fid = (name: string) => `${idPrefix}-${name}`;

  const canShift = (delta: number) => Boolean(localTime && shiftLocalTime(localTime, delta));
  const nudgeTime = (delta: number) => {
    if (!localTime) return;
    const next = shiftLocalTime(localTime, delta);
    if (next) setLocalTime(next);
  };

  function buildCandidate(): unknown {
    const trimmedPrice = priceAmount.trim();
    const plannedPrice = trimmedPrice ? { amount: trimmedPrice, currency: priceCurrency } : null;
    if (isFlight) {
      if (item.departure.localDateTime) {
        const depDate = flightDepDate.trim();
        const depTime = localTime.trim();
        if (depDate && depTime) {
          return {
            ...item,
            title,
            plannedPrice,
            plannedDepartureDate: null,
            departure: {
              ...item.departure,
              localDateTime: `${depDate}T${depTime}`,
            },
          };
        }
        return {
          ...item,
          title,
          plannedPrice,
          plannedDepartureDate: depDate || null,
          departure: {
            ...item.departure,
            localDateTime: null,
          },
        };
      }
      return {
        ...item,
        title,
        plannedPrice,
        plannedDepartureDate: localDate.trim() || null,
      };
    }
    return {
      ...item,
      title,
      localDate: localDate.trim() || null,
      localTime: localTime.trim() || null,
      plannedPrice,
    };
  }

  function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setErrors([]);
    const parsed = aiProposedItemSchema.safeParse(buildCandidate());
    if (!parsed.success) {
      setErrors(toFieldErrors(parsed.error));
      return;
    }
    onSave(parsed.data);
  }

  const hasExactFlightDep = isFlight && Boolean(item.departure.localDateTime);

  return (
    <form
      className={styles.strip}
      data-quick-tweak={opId}
      noValidate
      onSubmit={handleSave}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          e.preventDefault();
          onCancel();
        }
      }}
    >
      <Field label="Title" htmlFor={fid("title")} error={err("title")}>
        <input
          ref={titleRef}
          id={fid("title")}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={200}
          data-quick-tweak-title={opId}
        />
      </Field>

      {hasExactFlightDep ? (
        <div className={styles.whenRow}>
          <Field label="Departure date" htmlFor={fid("depDate")} error={err("departure.localDateTime")}>
            <input
              id={fid("depDate")}
              type="date"
              value={flightDepDate}
              onChange={(e) => setFlightDepDate(e.target.value)}
            />
          </Field>
          <Field label="Departure time" htmlFor={fid("depTime")}>
            <div className={styles.timeWrap}>
              <input
                id={fid("depTime")}
                type="time"
                value={localTime}
                onChange={(e) => setLocalTime(e.target.value)}
                data-quick-tweak-time={opId}
              />
              <div className={styles.nudgeGroup}>
                <Button
                  type="button"
                  variant="outline"
                  className={styles.nudgeBtn}
                  disabled={busy || !canShift(-30)}
                  onClick={() => nudgeTime(-30)}
                  aria-label="Move 30 minutes earlier"
                  data-quick-tweak-minus={opId}
                >
                  −30m
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className={styles.nudgeBtn}
                  disabled={busy || !canShift(30)}
                  onClick={() => nudgeTime(30)}
                  aria-label="Move 30 minutes later"
                  data-quick-tweak-plus={opId}
                >
                  +30m
                </Button>
              </div>
            </div>
          </Field>
        </div>
      ) : isFlight ? (
        <Field label="Planned date" htmlFor={fid("plannedDate")} error={err("plannedDepartureDate")}>
          <input id={fid("plannedDate")} type="date" value={localDate} onChange={(e) => setLocalDate(e.target.value)} />
        </Field>
      ) : (
        <div className={styles.whenRow}>
          <Field label="Date" htmlFor={fid("date")} error={err("localDate")}>
            <input
              id={fid("date")}
              type="date"
              value={localDate}
              onChange={(e) => setLocalDate(e.target.value)}
              data-quick-tweak-date={opId}
            />
          </Field>
          <Field label="Start time" htmlFor={fid("time")} error={err("localTime")}>
            <div className={styles.timeWrap}>
              <input
                id={fid("time")}
                type="time"
                value={localTime}
                onChange={(e) => setLocalTime(e.target.value)}
                data-quick-tweak-time={opId}
              />
              <div className={styles.nudgeGroup}>
                <Button
                  type="button"
                  variant="outline"
                  className={styles.nudgeBtn}
                  disabled={busy || !canShift(-30)}
                  onClick={() => nudgeTime(-30)}
                  aria-label="Move 30 minutes earlier"
                  data-quick-tweak-minus={opId}
                >
                  −30m
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className={styles.nudgeBtn}
                  disabled={busy || !canShift(30)}
                  onClick={() => nudgeTime(30)}
                  aria-label="Move 30 minutes later"
                  data-quick-tweak-plus={opId}
                >
                  +30m
                </Button>
              </div>
            </div>
          </Field>
        </div>
      )}

      <Field label="Planned price" htmlFor={fid("price")} error={err("plannedPrice")}>
        <MoneyInput
          amountId={fid("price")}
          currencyId={fid("currency")}
          amount={priceAmount}
          currency={priceCurrency}
          onAmount={setPriceAmount}
          onCurrency={setPriceCurrency}
          recent={recentCurrencies}
          currencyLabel="Planned price currency"
          placeholder="0"
          invalid={!!err("plannedPrice")}
        />
      </Field>

      {serverError ? (
        <p className={styles.error} role="alert" data-quick-tweak-error={opId}>
          {serverError}
        </p>
      ) : null}

      <div className={styles.actions}>
        <Button
          type="button"
          variant="quiet"
          className={styles.fullEditBtn}
          disabled={busy}
          onClick={() => {
            const parsed = aiProposedItemSchema.safeParse(buildCandidate());
            onFullEdit(parsed.success ? parsed.data : item);
          }}
          data-quick-tweak-full={opId}
        >
          Full edit
        </Button>
        <Button type="button" variant="quiet" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="fill" disabled={busy} data-proposed-save-tweak={opId}>
          <CheckIcon />
          Save tweak
        </Button>
      </div>
    </form>
  );
}
