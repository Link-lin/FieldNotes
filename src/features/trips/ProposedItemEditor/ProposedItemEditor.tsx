"use client";

import { useEffect, useId, useRef, useState } from "react";
import { aiProposedItemSchema, type AiProposedItem, type EmailVerifiedBooking } from "@/shared/ai-chat";
import { flightReadyToBook } from "@/shared/booking";
import type { FieldError } from "@/shared/dto";
import { formatMoney, trimAmount } from "@/shared/money";
import { toFieldErrors } from "@/shared/schemas";
import { Banner } from "@/components/ui/Banner/Banner";
import { Button } from "@/components/ui/Button/Button";
import { defaultCurrency } from "@/components/ui/CurrencyOptions/CurrencyOptions";
import { Field } from "@/components/ui/Field/Field";
import { CheckIcon, TrashIcon } from "@/components/ui/Icon/icons";
import { MoneyInput } from "@/components/ui/MoneyInput/MoneyInput";
import { TimeZoneSelect } from "@/components/ui/TimeZoneSelect/TimeZoneSelect";
import { providerLabel } from "@/shared/map-links";
import { cx } from "@/lib/cx";
import { focusById } from "@/lib/dom";
import { fieldError } from "@/lib/form-errors";
import { TYPE_LABEL } from "@/lib/format";
import styles from "./ProposedItemEditor.module.css";

const NON_FLIGHT_TYPES = ["activity", "meal", "lodging", "transport", "other"] as const;
type NonFlightType = (typeof NON_FLIGHT_TYPES)[number];

type Props = {
  item: AiProposedItem;
  isBookedLocked?: boolean;
  lockType?: boolean;
  emailVerified?: boolean;
  verifiedSource?: "email" | "upload";
  initialEmailVerifiedBooking?: EmailVerifiedBooking;
  canRecordPaid?: boolean;
  initialRecordPaid?: boolean;
  recentCurrencies?: string[];
  fallbackCurrency?: string;
  submitLabel: string;
  secondarySubmitLabel?: string;
  busy?: boolean;
  serverError?: string | null;
  onSubmit: (
    edited: AiProposedItem,
    emailVerifiedBooking?: EmailVerifiedBooking,
    recordPaid?: boolean,
  ) => void | Promise<void>;
  onSaveDraft?: (
    edited: AiProposedItem,
    emailVerifiedBooking?: EmailVerifiedBooking,
    recordPaid?: boolean,
  ) => void | Promise<void>;
  onCancel: () => void;
};

function initForm(
  item: AiProposedItem,
  emailVerified: boolean,
  recentCurrencies: string[],
  fallbackCurrency?: string,
  initialBooking?: EmailVerifiedBooking,
  initialRecordPaid = false,
) {
  const isFlight = item.type === "flight";
  return {
    title: item.title,
    nonFlightType: (isFlight ? "activity" : item.type) as NonFlightType,
    localDate: isFlight ? "" : (item.localDate ?? ""),
    localTime: isFlight ? "" : (item.localTime ?? ""),
    durationMinutes: isFlight || item.durationMinutes === null ? "" : String(item.durationMinutes),
    location: item.location ?? "",
    bookingStatus: (emailVerified && initialBooking?.bookingStatus === "booked"
      ? "booked"
      : isFlight
        ? "needs_booking"
        : item.bookingStatus) as "needs_booking" | "not_required" | "booked",
    priceAmount: item.plannedPrice ? trimAmount(item.plannedPrice.amount) : "",
    priceCurrency: item.plannedPrice?.currency ?? fallbackCurrency ?? defaultCurrency(recentCurrencies),
    priceLabel: (emailVerified && initialBooking?.priceLabel === "quote" ? "quote" : "estimate") as
      "estimate" | "quote",
    recordPaid: initialRecordPaid,
    confirmationRef: emailVerified ? (initialBooking?.confirmationRef ?? "") : "",
    notes: item.notes ?? "",
    airline: isFlight ? (item.airline ?? "") : "",
    flightNumber: isFlight ? (item.flightNumber ?? "") : "",
    plannedDepartureDate: isFlight ? (item.plannedDepartureDate ?? "") : "",
    depAirport: isFlight ? (item.departure.airportCode ?? "") : "",
    depDateTime: isFlight ? (item.departure.localDateTime ?? "") : "",
    depZone: isFlight ? (item.departure.timeZone ?? "") : "",
    arrAirport: isFlight ? (item.arrival.airportCode ?? "") : "",
    arrDateTime: isFlight ? (item.arrival.localDateTime ?? "") : "",
    arrZone: isFlight ? (item.arrival.timeZone ?? "") : "",
  };
}

type FormState = ReturnType<typeof initForm>;

/** Compact inline editor for AI-proposed items (CHAT-4, CHAT-5, GMAIL-4). */
export function ProposedItemEditor({
  item,
  isBookedLocked = false,
  lockType = false,
  emailVerified = false,
  verifiedSource = "email",
  initialEmailVerifiedBooking,
  canRecordPaid = false,
  initialRecordPaid = false,
  recentCurrencies = [],
  fallbackCurrency,
  submitLabel,
  secondarySubmitLabel,
  busy = false,
  serverError = null,
  onSubmit,
  onSaveDraft,
  onCancel,
}: Props) {
  const idPrefix = useId();
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const isFlight = item.type === "flight";

  const [form, setForm] = useState<FormState>(() =>
    initForm(item, emailVerified, recentCurrencies, fallbackCurrency, initialEmailVerifiedBooking, initialRecordPaid),
  );
  const [links, setLinks] = useState(item.links);
  const [errors, setErrors] = useState<FieldError[]>([]);

  useEffect(() => {
    titleInputRef.current?.focus();
  }, []);

  const setField = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }));
  const err = (path: string) => fieldError(errors, path);
  const fieldId = (name: string) => `${idPrefix}-${name}`;

  function validateAndCollect(): {
    edited: AiProposedItem;
    nextVerified?: EmailVerifiedBooking;
    recordPaid: boolean;
  } | null {
    setErrors([]);

    const trimmedPrice = form.priceAmount.trim();
    const plannedPrice = trimmedPrice ? { amount: trimmedPrice, currency: form.priceCurrency } : null;
    const clean = (s: string) => s.trim() || null;

    let candidate: unknown;
    if (isFlight) {
      const cleanDt = (v: string) => (v.trim() ? v.trim().slice(0, 16) : null);
      const endpoint = (air: string, dt: string, zone: string) => ({
        airportCode: air.trim() ? air.trim().toUpperCase() : null,
        localDateTime: cleanDt(dt),
        timeZone: clean(zone),
      });
      candidate = {
        type: "flight",
        title: form.title,
        bookingStatus: "needs_booking",
        plannedDepartureDate: clean(form.plannedDepartureDate),
        airline: clean(form.airline),
        flightNumber: clean(form.flightNumber),
        departure: endpoint(form.depAirport, form.depDateTime, form.depZone),
        arrival: endpoint(form.arrAirport, form.arrDateTime, form.arrZone),
        location: clean(form.location),
        notes: clean(form.notes),
        links,
        plannedPrice,
      };
    } else {
      const trimmedDur = form.durationMinutes.trim();
      let durationMinutes: number | null = null;
      if (trimmedDur) {
        const num = Number(trimmedDur);
        if (!Number.isInteger(num) || num < 1 || num > 20160) {
          setErrors([{ path: "durationMinutes", code: "invalid", message: "Use whole minutes between 1 and 20160." }]);
          return null;
        }
        durationMinutes = num;
      }
      candidate = {
        type: form.nonFlightType,
        title: form.title,
        bookingStatus: form.bookingStatus === "booked" ? "needs_booking" : form.bookingStatus,
        localDate: clean(form.localDate),
        localTime: clean(form.localTime),
        timeZone: item.timeZone,
        durationMinutes,
        location: clean(form.location),
        notes: clean(form.notes),
        links,
        plannedPrice,
      };
    }

    const parsed = aiProposedItemSchema.safeParse(candidate);
    if (!parsed.success) {
      const fieldErrors = toFieldErrors(parsed.error);
      setErrors(fieldErrors);
      if (fieldErrors[0]?.path) focusById(fieldId(fieldErrors[0].path.replace(/\./g, "-")));
      return null;
    }

    if (
      emailVerified &&
      form.bookingStatus === "booked" &&
      parsed.data.type === "flight" &&
      !flightReadyToBook(parsed.data)
    ) {
      setErrors([
        {
          path: "bookingStatus",
          code: "flight_incomplete",
          message: "Add departure and arrival airports, local times, and time zones before marking a flight Booked.",
        },
      ]);
      focusById(fieldId("bookingStatus"));
      return null;
    }

    const trimmedRef = form.confirmationRef.trim();
    const nextVerified: EmailVerifiedBooking | undefined = emailVerified
      ? {
          ...(form.bookingStatus === "booked" && !isBookedLocked ? { bookingStatus: "booked" as const } : {}),
          ...(parsed.data.plannedPrice ? { priceLabel: form.priceLabel } : {}),
          ...(trimmedRef ? { confirmationRef: trimmedRef } : {}),
        }
      : undefined;

    return {
      edited: parsed.data,
      nextVerified,
      recordPaid: Boolean(
        emailVerified && canRecordPaid && form.priceLabel === "quote" && parsed.data.plannedPrice && form.recordPaid,
      ),
    };
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const collected = validateAndCollect();
    if (!collected) return;
    void onSubmit(collected.edited, collected.nextVerified, collected.recordPaid);
  }

  function handleSaveDraft() {
    if (busy || !onSaveDraft) return;
    const collected = validateAndCollect();
    if (!collected) return;
    void onSaveDraft(collected.edited, collected.nextVerified, collected.recordPaid);
  }

  const bookingField = (
    <Field label="Booking" htmlFor={fieldId("bookingStatus")} error={err("bookingStatus")}>
      {isBookedLocked ? (
        <p className={styles.lockedNote}>Booked — change manually on the event.</p>
      ) : (
        <select
          id={fieldId("bookingStatus")}
          value={form.bookingStatus}
          onChange={(e) => setField("bookingStatus", e.target.value as FormState["bookingStatus"])}
        >
          {!isFlight ? <option value="not_required">Not required</option> : null}
          <option value="needs_booking">Needs booking</option>
          {emailVerified ? (
            <option value="booked">
              {verifiedSource === "upload" ? "Booked (from booking)" : "Booked (from email)"}
            </option>
          ) : null}
        </select>
      )}
    </Field>
  );

  return (
    <form
      className={styles.form}
      data-proposed-editor
      noValidate
      onSubmit={handleSubmit}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          e.preventDefault();
          onCancel();
        }
      }}
    >
      {serverError ? (
        <Banner tone="danger" role="alert">
          {serverError}
        </Banner>
      ) : null}

      <div className={styles.grid}>
        <Field
          label="Title"
          htmlFor={fieldId("title")}
          className={isFlight || lockType ? styles.spanFull : undefined}
          error={err("title")}
          errorId={fieldId("title-err")}
        >
          <input
            ref={titleInputRef}
            id={fieldId("title")}
            value={form.title}
            onChange={(e) => setField("title", e.target.value)}
            maxLength={200}
            aria-invalid={!!err("title") || undefined}
            aria-describedby={err("title") ? fieldId("title-err") : undefined}
          />
        </Field>
        {!isFlight && !lockType ? (
          <Field label="Type" htmlFor={fieldId("type")} error={err("type")} errorId={fieldId("type-err")}>
            <select
              id={fieldId("type")}
              value={form.nonFlightType}
              onChange={(e) => setField("nonFlightType", e.target.value as NonFlightType)}
            >
              {NON_FLIGHT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {TYPE_LABEL[t]}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
      </div>

      {isFlight ? (
        <>
          <div className={styles.gridThree}>
            {(
              [
                ["airline", "Airline", "text", 120, "JAL"],
                ["flightNumber", "Flight number", "text", 24, "JL1"],
              ] as const
            ).map(([k, lbl, type, max, ph]) => (
              <Field key={k} label={lbl} htmlFor={fieldId(k)} error={err(k)}>
                <input
                  id={fieldId(k)}
                  type={type}
                  value={form[k]}
                  onChange={(e) => setField(k, e.target.value)}
                  maxLength={max}
                  placeholder={ph}
                />
              </Field>
            ))}
            <Field
              label="Planned date"
              htmlFor={fieldId("plannedDepartureDate")}
              error={err("plannedDepartureDate")}
              hint="Or enter exact departure below."
            >
              <input
                id={fieldId("plannedDepartureDate")}
                type="date"
                value={form.plannedDepartureDate}
                onChange={(e) =>
                  setForm((p) => ({
                    ...p,
                    plannedDepartureDate: e.target.value,
                    depDateTime: e.target.value ? "" : p.depDateTime,
                  }))
                }
              />
            </Field>
          </div>

          {(
            [
              ["departure", "Departure", "SFO", "depAirport", "depDateTime", "depZone"],
              ["arrival", "Arrival", "KIX", "arrAirport", "arrDateTime", "arrZone"],
            ] as const
          ).map(([kind, heading, placeholder, airKey, dtKey, zoneKey]) => (
            <div key={kind} className={styles.endpointGroup}>
              <p className={cx("mono", styles.endpointHeading)}>{heading}</p>
              <div className={styles.grid}>
                <Field label="Airport code" htmlFor={fieldId(`${kind}-airportCode`)} error={err(`${kind}.airportCode`)}>
                  <input
                    id={fieldId(`${kind}-airportCode`)}
                    value={form[airKey]}
                    onChange={(e) => setField(airKey, e.target.value.toUpperCase())}
                    maxLength={4}
                    placeholder={placeholder}
                  />
                </Field>
                <Field
                  label="Local date & time"
                  htmlFor={fieldId(`${kind}-localDateTime`)}
                  error={err(`${kind}.localDateTime`)}
                >
                  <input
                    id={fieldId(`${kind}-localDateTime`)}
                    type="datetime-local"
                    value={form[dtKey]}
                    onChange={(e) =>
                      setForm((p) => ({
                        ...p,
                        [dtKey]: e.target.value,
                        ...(kind === "departure" && e.target.value ? { plannedDepartureDate: "" } : {}),
                      }))
                    }
                  />
                </Field>
              </div>
              <TimeZoneSelect
                id={fieldId(`${kind}-timeZone`)}
                label={`${heading} time zone`}
                empty="No time zone"
                value={form[zoneKey]}
                onChange={(val) => setField(zoneKey, val)}
                place={null}
                currentZone={form[zoneKey] || null}
                fromPlace={false}
                error={err(`${kind}.timeZone`)}
              />
            </div>
          ))}
          {emailVerified ? bookingField : null}
        </>
      ) : (
        <>
          <div className={styles.gridThree}>
            {(
              [
                ["localDate", "Date", "date", "date-err", undefined],
                ["localTime", "Time", "time", "time-err", undefined],
                ["durationMinutes", "Duration (min)", "number", "dur-err", "90"],
              ] as const
            ).map(([k, lbl, type, eid, ph]) => (
              <Field key={k} label={lbl} htmlFor={fieldId(k)} error={err(k)} errorId={fieldId(eid)}>
                <input
                  id={fieldId(k)}
                  type={type}
                  min={type === "number" ? 1 : undefined}
                  max={type === "number" ? 20160 : undefined}
                  step={type === "number" ? 5 : undefined}
                  value={form[k]}
                  onChange={(e) => setField(k, e.target.value)}
                  placeholder={ph}
                  aria-invalid={!!err(k) || undefined}
                />
              </Field>
            ))}
          </div>
          <div className={styles.grid}>
            <Field label="Place" htmlFor={fieldId("location")} error={err("location")}>
              <input
                id={fieldId("location")}
                value={form.location}
                onChange={(e) => setField("location", e.target.value)}
                maxLength={500}
                placeholder="Neighborhood or address"
              />
            </Field>
            {bookingField}
          </div>
        </>
      )}

      <div className={emailVerified ? styles.grid : undefined}>
        <Field
          label={emailVerified ? "Planned price" : "Estimated price"}
          htmlFor={fieldId("plannedPrice")}
          error={err("plannedPrice")}
          errorId={fieldId("price-err")}
        >
          <MoneyInput
            amountId={fieldId("plannedPrice")}
            currencyId={fieldId("plannedPriceCurrency")}
            amount={form.priceAmount}
            currency={form.priceCurrency}
            onAmount={(val) => setField("priceAmount", val)}
            onCurrency={(val) => setField("priceCurrency", val)}
            recent={recentCurrencies}
            currencyLabel={emailVerified ? "Planned price currency" : "Estimated price currency"}
            placeholder="0"
            invalid={!!err("plannedPrice")}
            describedBy={err("plannedPrice") ? fieldId("price-err") : undefined}
          />
        </Field>
        {emailVerified ? (
          <Field label="Price type" htmlFor={fieldId("priceLabel")}>
            <select
              id={fieldId("priceLabel")}
              value={form.priceLabel}
              disabled={!form.priceAmount.trim()}
              onChange={(e) => setField("priceLabel", e.target.value as "estimate" | "quote")}
            >
              <option value="quote">Confirmed quote</option>
              <option value="estimate">Unverified estimate</option>
            </select>
          </Field>
        ) : null}
      </div>

      {emailVerified && canRecordPaid && form.priceLabel === "quote" && form.priceAmount.trim().length > 0 ? (
        <label className="record-paid-row">
          <input
            type="checkbox"
            checked={form.recordPaid}
            disabled={busy}
            onChange={(e) => setField("recordPaid", e.target.checked)}
            data-editor-record-paid
          />
          <span>
            Also record{" "}
            {/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(trimAmount(form.priceAmount))
              ? formatMoney(trimAmount(form.priceAmount), form.priceCurrency)
              : "quote"}{" "}
            as paid
          </span>
        </label>
      ) : null}

      {emailVerified ? (
        <Field
          label="Confirmation #"
          htmlFor={fieldId("confirmationRef")}
          hint="Clear to omit from this event before applying."
        >
          <input
            id={fieldId("confirmationRef")}
            className={styles.codeInput}
            value={form.confirmationRef}
            onChange={(e) => setField("confirmationRef", e.target.value)}
            maxLength={80}
            placeholder="Optional booking code"
          />
        </Field>
      ) : null}

      {links.length > 0 ? (
        <div className={styles.linksField}>
          <span className={cx("mono", styles.linksLabel)}>Links ({links.length})</span>
          <ul className={styles.linksList}>
            {links.map((l, idx) => (
              <li key={`${l.url}-${idx}`} className={styles.linkRow}>
                <a href={l.url} target="_blank" rel="noopener noreferrer" className={styles.linkAnchor}>
                  {l.label} · {providerLabel(l.url)} ↗
                </a>
                <Button
                  type="button"
                  variant="quiet"
                  className={styles.removeLinkBtn}
                  disabled={busy}
                  aria-label={`Remove link ${l.label}`}
                  onClick={() => setLinks((prev) => prev.filter((_, i) => i !== idx))}
                >
                  <TrashIcon />
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <Field label="Notes" htmlFor={fieldId("notes")} error={err("notes")}>
        <textarea
          id={fieldId("notes")}
          className={styles.notes}
          rows={2}
          maxLength={5000}
          value={form.notes}
          onChange={(e) => setField("notes", e.target.value)}
          placeholder="Optional details or reminders"
        />
      </Field>

      <div className={styles.actions}>
        <Button type="button" variant="quiet" className={styles.cancelBtn} disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        {onSaveDraft ? (
          <Button type="button" variant="outline" disabled={busy} onClick={handleSaveDraft} data-proposed-save-draft>
            {secondarySubmitLabel ?? "Save draft"}
          </Button>
        ) : null}
        <Button type="submit" variant="fill" disabled={busy}>
          <CheckIcon />
          {busy ? "Saving…" : submitLabel}
        </Button>
      </div>
    </form>
  );
}
