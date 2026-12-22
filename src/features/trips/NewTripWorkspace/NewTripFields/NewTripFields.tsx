"use client";

import { useState } from "react";
import type { FieldError, PlaceDTO } from "@/shared/dto";
import { Button } from "@/components/ui/Button/Button";
import { DateRangeField, type DateRange } from "@/components/ui/DateRangeField/DateRangeField";
import { DestinationInput } from "@/components/ui/DestinationInput/DestinationInput";
import { Field } from "@/components/ui/Field/Field";
import { MoneyInput } from "@/components/ui/MoneyInput/MoneyInput";
import { TimeZoneSelect } from "@/components/ui/TimeZoneSelect/TimeZoneSelect";
import { zoneLabel, zonePlaces } from "@/components/ui/TimeZoneSelect/zones";
import { browserZone, useClientValue } from "@/lib/client-value";
import { fieldAria, fieldError } from "@/lib/form-errors";
import styles from "./NewTripFields.module.css";

const isClient = () => true;

type Props = DateRange & {
  title: string;
  destination: string;
  place: PlaceDTO | null;
  timeZone: string;
  zoneTouched: boolean;
  budgetAmount: string;
  budgetCurrency: string;
  recentCurrencies: string[];
  errors: FieldError[];
  onTitle: (title: string) => void;
  onDestination: (destination: string) => void;
  onPlace: (place: PlaceDTO) => void;
  onDates: (patch: Partial<DateRange>) => void;
  onZone: (zone: string) => void;
  onBudgetAmount: (amount: string) => void;
  onBudgetCurrency: (currency: string) => void;
};

/** DASH-3: what people know first (where, when), then the name; the rest only when asked for. */
export function NewTripFields(props: Props) {
  const { title, destination, place, timeZone, zoneTouched, budgetAmount, errors } = props;
  const [changingZone, setChangingZone] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const hydrated = useClientValue(isClient, false);
  const err = (path: string) => fieldError(errors, path);
  const aria = (id: string) => fieldAria(errors, "ntw-", id);
  const severalZones = (place?.timeZones.length ?? 0) > 1;
  const showZoneSelect = changingZone || severalZones || !!err("timeZone");
  const deviceZone = useClientValue(browserZone, "UTC");
  const zoneFrom = zoneTouched
    ? ""
    : place?.timeZones.includes(timeZone)
      ? ` (from ${place.label})`
      : timeZone === deviceZone
        ? " (this device’s)"
        : "";

  return (
    <>
      <Field
        label="Where to?"
        htmlFor="ntw-destination"
        error={err("destination")}
        errorId="ntw-destination-err"
        hint="Pick a suggestion to pin the trip on the globe, or type any name for a multi-stop trip."
        hintId="ntw-destination-hint"
      >
        <DestinationInput
          id="ntw-destination"
          value={destination}
          onChange={props.onDestination}
          onPick={props.onPlace}
          invalid={!!err("destination")}
          describedBy={err("destination") ? "ntw-destination-err" : "ntw-destination-hint"}
        />
      </Field>
      <DateRangeField
        label="When?"
        idPrefix="ntw-"
        value={props}
        onChange={props.onDates}
        startError={err("startDate")}
        endError={err("endDate")}
      />
      <Field label="Trip name" htmlFor="ntw-title" error={err("title")} errorId="ntw-title-err">
        <input
          id="ntw-title"
          value={title}
          onChange={(e) => props.onTitle(e.target.value)}
          maxLength={120}
          {...aria("title")}
        />
      </Field>
      {showZoneSelect ? (
        <TimeZoneSelect
          id="ntw-timeZone"
          label={severalZones ? "Which time zone?" : "Time zone"}
          value={timeZone}
          onChange={props.onZone}
          place={place}
          currentZone={null}
          fromPlace={!zoneTouched && place !== null}
          error={err("timeZone")}
          errorId="ntw-timeZone-err"
        />
      ) : (
        <p className={styles.zone} data-zone-line>
          <span>
            Time zone: {hydrated ? zoneLabel(timeZone) : zonePlaces(timeZone)}
            {zoneFrom}
          </span>
          <Button variant="link" className={styles.link} onClick={() => setChangingZone(true)}>
            Change
          </Button>
        </p>
      )}
      {moreOpen || budgetAmount || err("budget") ? (
        <Field
          label={
            <>
              Budget <span className="muted">(optional)</span>
            </>
          }
          htmlFor="ntw-budget"
          error={err("budget")}
          errorId="ntw-budget-err"
        >
          <MoneyInput
            amountId="ntw-budget"
            currencyId="ntw-budgetCurrency"
            amount={budgetAmount}
            currency={props.budgetCurrency}
            onAmount={props.onBudgetAmount}
            onCurrency={props.onBudgetCurrency}
            recent={props.recentCurrencies}
            currencyLabel="Budget currency"
            placeholder="3500"
            invalid={!!err("budget")}
            describedBy={err("budget") ? "ntw-budget-err" : undefined}
          />
        </Field>
      ) : (
        <Button variant="link" className={styles.more} onClick={() => setMoreOpen(true)} data-more-options>
          More options
        </Button>
      )}
    </>
  );
}
