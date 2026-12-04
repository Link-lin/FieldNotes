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
import { TYPE_LABEL } from "@/lib/format";
import styles from "./ProposedItemEditor.module.css";

const NON_FLIGHT_TYPES = ["activity", "meal", "lodging", "transport", "other"] as const;
type NonFlightType = (typeof NON_FLIGHT_TYPES)[number];

type Props = {
  item: AiProposedItem;
  /** True when editing an update_item whose live item is marked Booked (CHAT-5 forbids AI changing Booked). */
  isBookedLocked?: boolean;
  /** Prevents changing the event type (e.g., flights or locked updates). */
  lockType?: boolean;
  /** GMAIL-4, BOOK-7: true when the underlying proposal op carries verified emailEvidence or uploadEvidence, allowing Booked and quote. */
  emailVerified?: boolean;
  verifiedSource?: "email" | "upload";
  initialEmailVerifiedBooking?: EmailVerifiedBooking;
  /** GMAIL-8: allows checking "Also record as paid" for verified quote proposals on an existing trip. */
  canRecordPaid?: boolean;
  initialRecordPaid?: boolean;
  recentCurrencies?: string[];
  fallbackCurrency?: string;
  submitLabel: string;
  busy?: boolean;
  serverError?: string | null;
  onSubmit: (
    edited: AiProposedItem,
    emailVerifiedBooking?: EmailVerifiedBooking,
    recordPaid?: boolean,
  ) => void | Promise<void>;
  onCancel: () => void;
};

/**
 * Compact inline editor for AI-proposed items (CHAT-4, CHAT-5, GMAIL-4), shared by `/trips/[tripId]`
 * (`ProposedCard`, `ProposedEditOverlay`) and `/trips/new` (`ProposedItinerary`).
 */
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
  busy = false,
  serverError = null,
  onSubmit,
  onCancel,
}: Props) {
  const idPrefix = useId();
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const isFlight = item.type === "flight";

  const [title, setTitle] = useState(item.title);
  const [nonFlightType, setNonFlightType] = useState<NonFlightType>(isFlight ? "activity" : item.type);
  const [localDate, setLocalDate] = useState(isFlight ? "" : (item.localDate ?? ""));
  const [localTime, setLocalTime] = useState(isFlight ? "" : (item.localTime ?? ""));
  const [durationMinutes, setDurationMinutes] = useState(
    isFlight || item.durationMinutes === null ? "" : String(item.durationMinutes),
  );
  const [location, setLocation] = useState(item.location ?? "");
  const [bookingStatus, setBookingStatus] = useState<"needs_booking" | "not_required" | "booked">(
    emailVerified && initialEmailVerifiedBooking?.bookingStatus === "booked"
      ? "booked"
      : isFlight
        ? "needs_booking"
        : item.bookingStatus,
  );
  const [priceAmount, setPriceAmount] = useState(item.plannedPrice ? trimAmount(item.plannedPrice.amount) : "");
  const [priceCurrency, setPriceCurrency] = useState(
    item.plannedPrice?.currency ?? fallbackCurrency ?? defaultCurrency(recentCurrencies),
  );
  const [priceLabel, setPriceLabel] = useState<"estimate" | "quote">(
    emailVerified && initialEmailVerifiedBooking?.priceLabel === "quote" ? "quote" : "estimate",
  );
  const [recordPaid, setRecordPaid] = useState(initialRecordPaid);
  const [confirmationRef, setConfirmationRef] = useState(
    emailVerified ? (initialEmailVerifiedBooking?.confirmationRef ?? "") : "",
  );
  const [links, setLinks] = useState(item.links);
  const [notes, setNotes] = useState(item.notes ?? "");

  // Flight-specific fields
  const [airline, setAirline] = useState(isFlight ? (item.airline ?? "") : "");
  const [flightNumber, setFlightNumber] = useState(isFlight ? (item.flightNumber ?? "") : "");
  const [plannedDepartureDate, setPlannedDepartureDate] = useState(isFlight ? (item.plannedDepartureDate ?? "") : "");
  const [depAirport, setDepAirport] = useState(isFlight ? (item.departure.airportCode ?? "") : "");
  const [depDateTime, setDepDateTime] = useState(isFlight ? (item.departure.localDateTime ?? "") : "");
  const [depZone, setDepZone] = useState(isFlight ? (item.departure.timeZone ?? "") : "");
  const [arrAirport, setArrAirport] = useState(isFlight ? (item.arrival.airportCode ?? "") : "");
  const [arrDateTime, setArrDateTime] = useState(isFlight ? (item.arrival.localDateTime ?? "") : "");
  const [arrZone, setArrZone] = useState(isFlight ? (item.arrival.timeZone ?? "") : "");

  const [errors, setErrors] = useState<FieldError[]>([]);

  useEffect(() => {
    titleInputRef.current?.focus();
  }, []);

  const err = (path: string) => errors.find((e) => e.path === path || e.path.startsWith(`${path}.`))?.message;
  const fieldId = (name: string) => `${idPrefix}-${name}`;

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setErrors([]);

    const trimmedPrice = priceAmount.trim();
    const plannedPrice = trimmedPrice ? { amount: trimmedPrice, currency: priceCurrency } : null;

    let candidate: unknown;
    if (isFlight) {
      const cleanDt = (v: string) => {
        const trimmed = v.trim();
        return trimmed ? trimmed.slice(0, 16) : null;
      };
      candidate = {
        type: "flight",
        title,
        bookingStatus: "needs_booking",
        plannedDepartureDate: plannedDepartureDate.trim() || null,
        airline: airline.trim() || null,
        flightNumber: flightNumber.trim() || null,
        departure: {
          airportCode: depAirport.trim() ? depAirport.trim().toUpperCase() : null,
          localDateTime: cleanDt(depDateTime),
          timeZone: depZone.trim() || null,
        },
        arrival: {
          airportCode: arrAirport.trim() ? arrAirport.trim().toUpperCase() : null,
          localDateTime: cleanDt(arrDateTime),
          timeZone: arrZone.trim() || null,
        },
        location: location.trim() || null,
        notes: notes.trim() || null,
        links,
        plannedPrice,
      };
    } else {
      const trimmedDur = durationMinutes.trim();
      let parsedDur: number | null = null;
      if (trimmedDur) {
        const num = Number(trimmedDur);
        if (!Number.isInteger(num) || num < 1 || num > 20160) {
          setErrors([{ path: "durationMinutes", code: "invalid", message: "Use whole minutes between 1 and 20160." }]);
          return;
        }
        parsedDur = num;
      }
      candidate = {
        type: nonFlightType,
        title,
        bookingStatus: bookingStatus === "booked" ? "needs_booking" : bookingStatus,
        localDate: localDate.trim() || null,
        localTime: localTime.trim() || null,
        timeZone: item.timeZone,
        durationMinutes: parsedDur,
        location: location.trim() || null,
        notes: notes.trim() || null,
        links,
        plannedPrice,
      };
    }

    const parsed = aiProposedItemSchema.safeParse(candidate);
    if (!parsed.success) {
      const fieldErrors = toFieldErrors(parsed.error);
      setErrors(fieldErrors);
      const firstPath = fieldErrors[0]?.path;
      if (firstPath) {
        requestAnimationFrame(() => document.getElementById(fieldId(firstPath.replace(/\./g, "-")))?.focus());
      }
      return;
    }

    if (
      emailVerified &&
      bookingStatus === "booked" &&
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
      requestAnimationFrame(() => document.getElementById(fieldId("bookingStatus"))?.focus());
      return;
    }

    const trimmedRef = confirmationRef.trim();
    const nextVerified: EmailVerifiedBooking | undefined = emailVerified
      ? {
          ...(bookingStatus === "booked" && !isBookedLocked ? { bookingStatus: "booked" as const } : {}),
          ...(parsed.data.plannedPrice ? { priceLabel } : {}),
          ...(trimmedRef ? { confirmationRef: trimmedRef } : {}),
        }
      : undefined;

    const effectiveRecordPaid = Boolean(
      emailVerified && canRecordPaid && priceLabel === "quote" && parsed.data.plannedPrice && recordPaid,
    );

    void onSubmit(parsed.data, nextVerified, effectiveRecordPaid);
  }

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
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={200}
            aria-invalid={!!err("title") || undefined}
            aria-describedby={err("title") ? fieldId("title-err") : undefined}
          />
        </Field>

        {!isFlight && !lockType ? (
          <Field label="Type" htmlFor={fieldId("type")} error={err("type")} errorId={fieldId("type-err")}>
            <select
              id={fieldId("type")}
              value={nonFlightType}
              onChange={(e) => setNonFlightType(e.target.value as NonFlightType)}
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
            <Field label="Airline" htmlFor={fieldId("airline")} error={err("airline")}>
              <input
                id={fieldId("airline")}
                value={airline}
                onChange={(e) => setAirline(e.target.value)}
                maxLength={120}
                placeholder="JAL"
              />
            </Field>
            <Field label="Flight number" htmlFor={fieldId("flightNumber")} error={err("flightNumber")}>
              <input
                id={fieldId("flightNumber")}
                value={flightNumber}
                onChange={(e) => setFlightNumber(e.target.value)}
                maxLength={24}
                placeholder="JL1"
              />
            </Field>
            <Field
              label="Planned date"
              htmlFor={fieldId("plannedDepartureDate")}
              error={err("plannedDepartureDate")}
              hint="Or enter exact departure below."
            >
              <input
                id={fieldId("plannedDepartureDate")}
                type="date"
                value={plannedDepartureDate}
                onChange={(e) => {
                  setPlannedDepartureDate(e.target.value);
                  if (e.target.value) setDepDateTime("");
                }}
              />
            </Field>
          </div>

          <div className={styles.endpointGroup}>
            <p className={cx("mono", styles.endpointHeading)}>Departure</p>
            <div className={styles.grid}>
              <Field
                label="Airport code"
                htmlFor={fieldId("departure-airportCode")}
                error={err("departure.airportCode")}
              >
                <input
                  id={fieldId("departure-airportCode")}
                  value={depAirport}
                  onChange={(e) => setDepAirport(e.target.value.toUpperCase())}
                  maxLength={4}
                  placeholder="SFO"
                />
              </Field>
              <Field
                label="Local date & time"
                htmlFor={fieldId("departure-localDateTime")}
                error={err("departure.localDateTime")}
              >
                <input
                  id={fieldId("departure-localDateTime")}
                  type="datetime-local"
                  value={depDateTime}
                  onChange={(e) => {
                    setDepDateTime(e.target.value);
                    if (e.target.value) setPlannedDepartureDate("");
                  }}
                />
              </Field>
            </div>
            <TimeZoneSelect
              id={fieldId("departure-timeZone")}
              label="Departure time zone"
              empty="No time zone"
              value={depZone}
              onChange={setDepZone}
              place={null}
              currentZone={depZone || null}
              fromPlace={false}
              error={err("departure.timeZone")}
            />
          </div>

          <div className={styles.endpointGroup}>
            <p className={cx("mono", styles.endpointHeading)}>Arrival</p>
            <div className={styles.grid}>
              <Field label="Airport code" htmlFor={fieldId("arrival-airportCode")} error={err("arrival.airportCode")}>
                <input
                  id={fieldId("arrival-airportCode")}
                  value={arrAirport}
                  onChange={(e) => setArrAirport(e.target.value.toUpperCase())}
                  maxLength={4}
                  placeholder="KIX"
                />
              </Field>
              <Field
                label="Local date & time"
                htmlFor={fieldId("arrival-localDateTime")}
                error={err("arrival.localDateTime")}
              >
                <input
                  id={fieldId("arrival-localDateTime")}
                  type="datetime-local"
                  value={arrDateTime}
                  onChange={(e) => setArrDateTime(e.target.value)}
                />
              </Field>
            </div>
            <TimeZoneSelect
              id={fieldId("arrival-timeZone")}
              label="Arrival time zone"
              empty="No time zone"
              value={arrZone}
              onChange={setArrZone}
              place={null}
              currentZone={arrZone || null}
              fromPlace={false}
              error={err("arrival.timeZone")}
            />
          </div>

          {emailVerified ? (
            <Field label="Booking" htmlFor={fieldId("bookingStatus")} error={err("bookingStatus")}>
              {isBookedLocked ? (
                <p className={styles.lockedNote}>Booked — change manually on the event.</p>
              ) : (
                <select
                  id={fieldId("bookingStatus")}
                  value={bookingStatus}
                  onChange={(e) => setBookingStatus(e.target.value as "needs_booking" | "booked")}
                >
                  <option value="needs_booking">Needs booking</option>
                  <option value="booked">
                    {verifiedSource === "upload" ? "Booked (from booking)" : "Booked (from email)"}
                  </option>
                </select>
              )}
            </Field>
          ) : null}
        </>
      ) : (
        <>
          <div className={styles.gridThree}>
            <Field label="Date" htmlFor={fieldId("localDate")} error={err("localDate")} errorId={fieldId("date-err")}>
              <input
                id={fieldId("localDate")}
                type="date"
                value={localDate}
                onChange={(e) => setLocalDate(e.target.value)}
                aria-invalid={!!err("localDate") || undefined}
              />
            </Field>
            <Field label="Time" htmlFor={fieldId("localTime")} error={err("localTime")} errorId={fieldId("time-err")}>
              <input
                id={fieldId("localTime")}
                type="time"
                value={localTime}
                onChange={(e) => setLocalTime(e.target.value)}
                aria-invalid={!!err("localTime") || undefined}
              />
            </Field>
            <Field
              label="Duration (min)"
              htmlFor={fieldId("durationMinutes")}
              error={err("durationMinutes")}
              errorId={fieldId("dur-err")}
            >
              <input
                id={fieldId("durationMinutes")}
                type="number"
                min={1}
                max={20160}
                step={5}
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(e.target.value)}
                placeholder="90"
                aria-invalid={!!err("durationMinutes") || undefined}
              />
            </Field>
          </div>

          <div className={styles.grid}>
            <Field label="Place" htmlFor={fieldId("location")} error={err("location")}>
              <input
                id={fieldId("location")}
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                maxLength={500}
                placeholder="Neighborhood or address"
              />
            </Field>
            <Field label="Booking" htmlFor={fieldId("bookingStatus")} error={err("bookingStatus")}>
              {isBookedLocked ? (
                <p className={styles.lockedNote}>Booked — change manually on the event.</p>
              ) : (
                <select
                  id={fieldId("bookingStatus")}
                  value={bookingStatus}
                  onChange={(e) => setBookingStatus(e.target.value as "needs_booking" | "not_required" | "booked")}
                >
                  <option value="not_required">Not required</option>
                  <option value="needs_booking">Needs booking</option>
                  {emailVerified ? (
                    <option value="booked">
                      {verifiedSource === "upload" ? "Booked (from booking)" : "Booked (from email)"}
                    </option>
                  ) : null}
                </select>
              )}
            </Field>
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
            amount={priceAmount}
            currency={priceCurrency}
            onAmount={setPriceAmount}
            onCurrency={setPriceCurrency}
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
              value={priceLabel}
              disabled={!priceAmount.trim()}
              onChange={(e) => setPriceLabel(e.target.value as "estimate" | "quote")}
            >
              <option value="quote">Confirmed quote</option>
              <option value="estimate">Unverified estimate</option>
            </select>
          </Field>
        ) : null}
      </div>

      {emailVerified && canRecordPaid && priceLabel === "quote" && priceAmount.trim().length > 0 ? (
        <label className={styles.recordPaidRow}>
          <input
            type="checkbox"
            checked={recordPaid}
            disabled={busy}
            onChange={(e) => setRecordPaid(e.target.checked)}
            data-editor-record-paid
          />
          <span>
            Also record{" "}
            {/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(trimAmount(priceAmount))
              ? formatMoney(trimAmount(priceAmount), priceCurrency)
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
            value={confirmationRef}
            onChange={(e) => setConfirmationRef(e.target.value)}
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
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Optional details or reminders"
        />
      </Field>

      <div className={styles.actions}>
        <Button type="button" variant="quiet" className={styles.cancelBtn} disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="fill" disabled={busy}>
          <CheckIcon />
          {busy ? "Saving…" : submitLabel}
        </Button>
      </div>
    </form>
  );
}
