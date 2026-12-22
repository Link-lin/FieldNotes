"use client";

import { useEffect, useState } from "react";
import type { FieldError, ItemType, LatLon, PlanItemDTO, TripDetailDTO } from "@/shared/dto";
import { Field, FieldGrid, FormError } from "@/components/ui/Field/Field";
import { SectionFrame } from "@/components/ui/EditSection/EditSection";
import { newDeviceId } from "@/lib/device-id";
import { outbox } from "@/lib/outbox-client";
import { itemFromInput } from "@/lib/outbox-view";
import { itemInputSchema } from "@/shared/schemas";
import { focusSoon } from "@/lib/dom";
import { fieldError } from "@/lib/form-errors";
import { fmtDay, TYPE_LABEL } from "@/lib/format";
import { sameValue } from "@/shared/fields";
import { dayTag } from "../../trip-days";
import {
  bookingDraftOf,
  bookingFields,
  bookingForType,
  errorId,
  fieldId,
  flightDraftOf,
  flightFields,
  placeFields,
  priceDraftOf,
  priceFields,
  whenDraftOf,
  whenFields,
  type BookingDraft,
  type FlightDraft,
  type PlaceDraft,
  type PriceDraft,
  type WhenDraft,
} from "../event-edit";
import { BookingFields } from "../BookingFields/BookingFields";
import { FlightFields } from "../FlightFields/FlightFields";
import { PlaceFields } from "../PlaceFields/PlaceFields";
import { PriceFields } from "../PriceFields/PriceFields";
import { WhenFields } from "../WhenFields/WhenFields";
import type { QuickAddPrefill } from "../../TripPage/DaySection/QuickAddRow/QuickAddRow";
import styles from "./NewEvent.module.css";

type Draft = {
  title: string;
  type: ItemType;
  when: WhenDraft;
  flight: FlightDraft;
  place: PlaceDraft;
  booking: BookingDraft;
  price: PriceDraft;
  notes: string;
};

/** Add to itinerary (TRIP-9) in the event view's layout. */
export function NewEvent({
  trip,
  defaultDate,
  prefill = null,
  defaultCurrency,
  recentCurrencies,
  placeLookup,
  fallbackCenter = null,
  vectorTileUrl,
  vectorGlyphsUrl,
  formId,
  onCreated,
  onDirty,
  onBusy,
}: {
  trip: TripDetailDTO["trip"];
  defaultDate: string;
  prefill?: QuickAddPrefill | null;
  defaultCurrency: string;
  recentCurrencies: string[];
  placeLookup: boolean;
  fallbackCenter?: LatLon | null;
  vectorTileUrl?: string;
  vectorGlyphsUrl?: string;
  formId: string;
  onCreated: (item: PlanItemDTO) => void;
  onDirty: (dirty: boolean) => void;
  onBusy: (busy: boolean) => void;
}) {
  const [initial] = useState<Draft>(() => ({
    title: prefill?.title ?? "",
    type: prefill?.type ?? "activity",
    when: { ...whenDraftOf(null, defaultDate), time: prefill?.localTime ?? "" },
    flight: flightDraftOf(null, defaultDate),
    place: { location: prefill?.location ?? "", mapUrl: prefill?.mapUrl ?? "" },
    booking: bookingDraftOf(null, prefill?.type ?? "activity"),
    price: priceDraftOf(null, defaultCurrency),
    notes: "",
  }));
  const [v, setV] = useState<Draft>(initial);
  const [errors, setErrors] = useState<FieldError[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const dirty = !sameValue(v, initial);
  useEffect(() => onDirty(dirty), [dirty, onDirty]);

  const isFlight = v.type === "flight";
  const error = (path: string) => fieldError(errors, path);
  const up = (patch: Partial<Draft>) => setV((o) => ({ ...o, ...patch }));
  const day = isFlight
    ? v.flight.dep.dt
      ? v.flight.dep.dt.slice(0, 10)
      : v.flight.plannedDate
    : v.when.noDate
      ? ""
      : v.when.date;

  function fail(fields: FieldError[], msg: string | null) {
    setErrors(fields);
    setMessage(msg);
    const first = fields[0]?.path;
    focusSoon(
      () => (first ? document.getElementById(fieldId(first)) : null) ?? document.getElementById("ev-new-error"),
    );
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!isFlight && !v.when.noDate && !v.when.date)
      return fail([{ path: "localDate", code: "required", message: "Choose a date, or tick No date yet." }], null);
    const body = {
      type: v.type,
      title: v.title,
      notes: v.notes.trim() || null,
      links: [],
      ...placeFields(v.place),
      ...bookingFields(v.booking),
      ...priceFields(v.price),
      ...(isFlight ? flightFields(v.flight) : whenFields(v.when)),
    };
    // Checked here too: without a connection there is no one else to say what is missing.
    const parsed = itemInputSchema.safeParse(body);
    if (!parsed.success)
      return fail(
        parsed.error.issues.map((i) => ({ path: i.path.join("."), code: i.code, message: i.message })),
        null,
      );
    onBusy(true);
    setMessage(null);
    const item = { ...parsed.data, id: newDeviceId() };
    const r = await outbox.add(
      {
        tripId: trip.id,
        tripTitle: trip.title,
        label: `Add "${item.title}"`,
        change: { kind: "addEvent", item },
      },
      { wait: true },
    );
    onBusy(false);
    if (r.state === "rejected") return fail(r.fields, r.message);
    onCreated(r.state === "saved" ? (r.data as PlanItemDTO) : itemFromInput(item, trip.timeZone, ""));
  }

  const flightReady = [v.flight.dep, v.flight.arr].every((x) => /^[A-Z0-9]{3,4}$/.test(x.code) && !!x.dt && !!x.zone);
  return (
    <form id={formId} className={styles.form} onSubmit={submit} noValidate>
      <header className={styles.head}>
        <p className="eyebrow-label">New event{day ? ` · ${dayTag(trip, day)} · ${fmtDay(day)}` : ""}</p>
        <Field
          label="Event title"
          htmlFor={fieldId("title")}
          className={styles.title}
          error={error("title")}
          errorId={errorId("title")}
        >
          <textarea
            id={fieldId("title")}
            rows={1}
            value={v.title}
            maxLength={200}
            placeholder="Dinner at Gion Karyu"
            onChange={(e) => up({ title: e.target.value })}
            onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
            aria-invalid={error("title") ? true : undefined}
            aria-describedby={error("title") ? errorId("title") : undefined}
          />
        </Field>
      </header>

      <SectionFrame title="Details">
        <FieldGrid>
          <Field label="Type" htmlFor={fieldId("type")}>
            <select
              id={fieldId("type")}
              value={v.type}
              onChange={(e) => {
                const type = e.target.value as ItemType;
                up({
                  type,
                  booking: { ...v.booking, status: bookingForType(v.booking.status, type === "flight", flightReady) },
                });
              }}
            >
              {(Object.keys(TYPE_LABEL) as ItemType[]).map((k) => (
                <option key={k} value={k}>
                  {TYPE_LABEL[k]}
                </option>
              ))}
            </select>
          </Field>
        </FieldGrid>
        <BookingFields
          value={v.booking}
          onChange={(patch) => up({ booking: { ...v.booking, ...patch } })}
          error={error}
          isFlight={isFlight}
          flightReady={flightReady}
        />
        <PriceFields
          value={v.price}
          onChange={(patch) => up({ price: { ...v.price, ...patch } })}
          error={error}
          recentCurrencies={recentCurrencies}
        />
      </SectionFrame>

      {isFlight ? (
        <SectionFrame title="Flight">
          <FlightFields
            value={v.flight}
            onChange={(patch) => up({ flight: { ...v.flight, ...patch } })}
            error={error}
            bookedNote={v.booking.status === "booked"}
          />
        </SectionFrame>
      ) : (
        <SectionFrame title="When">
          <WhenFields
            value={v.when}
            onChange={(patch) => up({ when: { ...v.when, ...patch } })}
            tripZone={trip.timeZone}
            tripDates={trip}
            currentZone={null}
            itemType={v.type}
            error={error}
          />
        </SectionFrame>
      )}

      <SectionFrame title="Place & map">
        <PlaceFields
          value={v.place}
          onChange={(patch) => up({ place: { ...v.place, ...patch } })}
          error={error}
          placeLookup={placeLookup}
          isFlight={isFlight}
          tripDestination={trip.destination}
          tripAtlasLocation={trip.atlasLocation}
          fallbackCenter={fallbackCenter ?? trip.atlasLocation}
          vectorTileUrl={vectorTileUrl}
          vectorGlyphsUrl={vectorGlyphsUrl}
          links={[]}
          autoPin={null}
        />
      </SectionFrame>

      <SectionFrame title="Notes">
        <Field
          label={
            <>
              Notes <span className="muted">(optional)</span>
            </>
          }
          htmlFor={fieldId("notes")}
          error={error("notes")}
          errorId={errorId("notes")}
        >
          <textarea
            id={fieldId("notes")}
            maxLength={5000}
            value={v.notes}
            placeholder="Opening hours, what to bring, who's meeting where…"
            onChange={(e) => up({ notes: e.target.value })}
          />
        </Field>
      </SectionFrame>

      {message ? <FormError id="ev-new-error">{message}</FormError> : null}
    </form>
  );
}
