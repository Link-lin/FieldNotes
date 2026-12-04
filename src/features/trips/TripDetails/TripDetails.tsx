"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { LatLon, MoneyDTO, TripDetailDTO, TripSummaryDTO } from "@/shared/dto";
import { Button } from "@/components/ui/Button/Button";
import { Field } from "@/components/ui/Field/Field";
import { InlineEdit } from "@/components/ui/InlineEdit/InlineEdit";
import { SectionFrame } from "@/components/ui/EditSection/EditSection";
import { PanelNotice, SidePanel } from "@/components/ui/SidePanel/SidePanel";
import { defaultCurrency } from "@/components/ui/CurrencyOptions/CurrencyOptions";
import { MoneyInput } from "@/components/ui/MoneyInput/MoneyInput";
import { formatMoney } from "@/shared/money";
import { PanelEdits, useInlineField, usePanelEdits } from "@/lib/use-inline-field";
import { focusSoon } from "@/lib/dom";
import { CoverSection } from "./CoverSection/CoverSection";
import { DatesSection } from "./DatesSection/DatesSection";
import { DeleteTripDialog } from "./DeleteTripDialog/DeleteTripDialog";
import { DestinationInput } from "@/components/ui/DestinationInput/DestinationInput";
import { GlobePoint } from "./GlobePoint/GlobePoint";
import { NewTrip } from "./NewTrip/NewTrip";
import { TripTitleField } from "../TripTitleField/TripTitleField";
import { ZoneSection } from "./ZoneSection/ZoneSection";
import { saveTripFields, tripFailure } from "../trip-edit";
import styles from "./TripDetails.module.css";

type Trip = TripDetailDTO["trip"];

/** DASH-3, DASH-6, ATLAS-4, DASH-8: trip details side panel (or New trip form). */
export function TripDetails({
  trip,
  itemDates = [],
  recentCurrencies,
  fallbackCenter = null,
  vectorTileUrl,
  vectorGlyphsUrl,
  open,
  focus = "details",
  triggerSelector,
  guardRef,
  onClose,
  onCreated,
  onTripSaved,
  onExited,
}: {
  trip: Trip | null;
  itemDates?: string[];
  recentCurrencies: string[];
  fallbackCenter?: LatLon | null;
  vectorTileUrl?: string;
  vectorGlyphsUrl?: string;
  open: boolean;
  focus?: "details" | "budget" | "globe";
  triggerSelector?: string | null;
  guardRef?: React.RefObject<(() => boolean) | null>;
  onClose: () => void;
  onCreated?: (tripId: string) => void;
  onTripSaved?: (trip: TripSummaryDTO, extra?: { budget?: MoneyDTO | null; immediateRefresh?: boolean }) => void;
  onExited: () => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const formId = useId();
  const titleId = useId();
  const edits = usePanelEdits();
  const leaving = useRef(false);
  const newDirty = useRef(false);
  const [busy, setBusy] = useState(false);
  const [discard, setDiscard] = useState<(() => void) | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const isDirty = () => (trip ? edits.dirty() : newDirty.current);

  useEffect(() => {
    if (discard) ref.current?.querySelector<HTMLElement>("[data-discard-keep]")?.focus();
  }, [discard]);

  useEffect(() => {
    if (!guardRef) return;
    guardRef.current = () => {
      if (!edits.busy() && !isDirty()) return true;
      void requestClose();
      return false;
    };
    return () => {
      guardRef.current = null;
    };
  });

  async function requestClose() {
    if (busy || leaving.current) return;
    if (discard) return setDiscard(null);
    leaving.current = true;
    if (edits.busy()) {
      setWaiting(true);
      await edits.settle();
      setWaiting(false);
    }
    leaving.current = false;
    if (isDirty()) setDiscard(() => onClose);
    else onClose();
  }

  const notice = waiting ? (
    <p className={styles.waiting} role="status">
      Saving…
    </p>
  ) : discard ? (
    <PanelNotice
      actions={
        <>
          <Button
            data-discard-keep
            variant="quiet"
            onClick={() => {
              setDiscard(null);
              focusSoon(
                () =>
                  ref.current?.querySelector<HTMLElement>(
                    'input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled])',
                  ) ?? ref.current?.querySelector<HTMLElement>("[data-panel-close]"),
              );
            }}
          >
            Keep editing
          </Button>
          <Button
            variant="danger"
            onClick={() => {
              const go = discard;
              setDiscard(null);
              newDirty.current = false;
              go();
            }}
          >
            Discard changes
          </Button>
        </>
      }
    >
      You have unsaved changes. Discard them?
    </PanelNotice>
  ) : null;

  if (!trip) {
    return (
      <SidePanel
        open={open}
        onClose={() => void requestClose()}
        onExited={onExited}
        label="New trip"
        closeLabel="Close without creating"
        closeDisabled={busy}
        triggerSelector={triggerSelector}
        initialFocus={() => ref.current?.querySelector<HTMLElement>("#nt-title") ?? null}
        panelRef={ref}
        bar={<span className={styles.barTitle}>New trip</span>}
        notices={notice}
        footer={
          <>
            <Button variant="quiet" onClick={() => void requestClose()} disabled={busy}>
              Cancel
            </Button>
            <Button variant="fill" type="submit" form={formId} disabled={busy}>
              {busy ? "Creating…" : "Create trip"}
            </Button>
          </>
        }
      >
        <NewTrip
          formId={formId}
          recentCurrencies={recentCurrencies}
          onDirty={(dirty) => {
            newDirty.current = dirty;
          }}
          onBusy={setBusy}
          onCreated={onCreated}
        />
      </SidePanel>
    );
  }

  const focusSelector = focus === "budget" ? "#td-budget" : focus === "globe" ? "#td-place" : null;
  return (
    <PanelEdits.Provider value={edits}>
      <SidePanel
        open={open}
        onClose={() => void requestClose()}
        onExited={onExited}
        labelledBy={titleId}
        closeLabel="Close trip details"
        triggerSelector={triggerSelector}
        initialFocus={focusSelector ? () => ref.current?.querySelector<HTMLElement>(focusSelector) ?? null : undefined}
        panelRef={ref}
        bar={<span className={styles.barTitle}>Trip details</span>}
        notices={notice}
      >
        <header className={styles.head}>
          <p className="eyebrow-label">Trip</p>
          <TripTitleField
            tripId={trip.id}
            title={trip.title}
            canEdit
            as="h2"
            headingId={titleId}
            className={styles.title}
            onSaved={onTripSaved ? (saved) => onTripSaved(saved) : undefined}
          />
          <DestinationField trip={trip} onSaved={onTripSaved ? (saved) => onTripSaved(saved) : undefined} />
        </header>
        <DatesSection
          tripId={trip.id}
          dates={trip}
          dayCount={trip.dayCount}
          itemDates={itemDates}
          onSaved={onTripSaved ? (saved) => onTripSaved(saved) : undefined}
        />
        <ZoneSection
          tripId={trip.id}
          zone={trip.timeZone}
          version={trip.version}
          onSaved={onTripSaved ? (saved) => onTripSaved(saved, { immediateRefresh: true }) : undefined}
        />
        <SectionFrame title="Budget">
          <BudgetField
            trip={trip}
            recentCurrencies={recentCurrencies}
            startOpen={focus === "budget"}
            onSaved={onTripSaved ? (saved, budget) => onTripSaved(saved, { budget }) : undefined}
          />
          <p className="note">
            Individual item prices stay exact in their own currency; you can add display-only exchange rates under
            Planned costs.
          </p>
        </SectionFrame>
        <GlobePoint
          tripId={trip.id}
          point={trip.atlasLocation}
          setByYou={trip.primaryOwner}
          startOpen={focus === "globe"}
          fallbackCenter={fallbackCenter}
          vectorTileUrl={vectorTileUrl}
          vectorGlyphsUrl={vectorGlyphsUrl}
          onSaved={onTripSaved ? (saved) => onTripSaved(saved) : undefined}
        />
        <CoverSection trip={trip} onSaved={onTripSaved ? (saved) => onTripSaved(saved) : undefined} />
        <section className={styles.danger} aria-labelledby={`${titleId}-danger`}>
          <h3 id={`${titleId}-danger`}>Delete this trip</h3>
          <p className="note">
            Removes the trip, its events and booking list, and revokes every invitation. This cannot be undone.
          </p>
          <div>
            <Button variant="danger" data-delete-trip onClick={() => setDeleting(true)}>
              Delete trip…
            </Button>
          </div>
        </section>
        {deleting ? <DeleteTripDialog trip={trip} onCancel={() => setDeleting(false)} /> : null}
      </SidePanel>
    </PanelEdits.Provider>
  );
}

function DestinationField({ trip, onSaved }: { trip: Trip; onSaved?: (trip: TripSummaryDTO) => void }) {
  const router = useRouter();
  const field = useInlineField({
    read: () => trip.destination,
    save: async (next, start) => {
      const r = await saveTripFields(trip.id, { destination: next }, { destination: start });
      if (!r.ok) return tripFailure(r);
      if (onSaved) onSaved(r.trip);
      else router.refresh();
      return {
        ok: true,
        note:
          trip.atlasLocation?.source === "owner"
            ? "Saved. The globe point was set by hand, so check it below."
            : undefined,
      };
    },
  });
  return (
    <InlineEdit
      label="Main destination"
      valueText={trip.destination}
      className={styles.dest}
      canEdit
      editing={field.editing}
      onEdit={field.open}
      onCommit={() => void field.commit()}
      onCancel={field.cancel}
      status={field.status}
      controls={({ describedBy }) => (
        <Field
          label="Main destination"
          htmlFor="td-destination"
          error={field.error("destination")}
          errorId="td-destination-err"
        >
          <DestinationInput
            id="td-destination"
            value={field.draft}
            onChange={field.setDraft}
            onPick={(p) => field.setDraft(p.label)}
            invalid={!!field.error("destination")}
            describedBy={[field.error("destination") ? "td-destination-err" : null, describedBy]
              .filter(Boolean)
              .join(" ")}
          />
        </Field>
      )}
    >
      {trip.destination}
    </InlineEdit>
  );
}

function BudgetField({
  trip,
  recentCurrencies,
  startOpen,
  onSaved,
}: {
  trip: Trip;
  recentCurrencies: string[];
  startOpen: boolean;
  onSaved?: (trip: TripSummaryDTO, budget: MoneyDTO | null) => void;
}) {
  const router = useRouter();
  const field = useInlineField({
    initiallyOpen: startOpen,
    read: () => ({
      amount: trip.budget?.amount ?? "",
      currency: trip.budget?.currency ?? defaultCurrency(recentCurrencies),
    }),
    save: async (next, start) => {
      const money = (d: { amount: string; currency: string }): MoneyDTO | null =>
        d.amount.trim() ? { amount: d.amount.trim(), currency: d.currency } : null;
      const nextMoney = money(next);
      const r = await saveTripFields(trip.id, { budget: nextMoney }, { budget: money(start) });
      if (!r.ok) return tripFailure(r);
      if (onSaved) onSaved(r.trip, nextMoney);
      else router.refresh();
      return { ok: true, note: nextMoney ? undefined : "Budget removed." };
    },
  });
  const b = trip.budget;
  return (
    <InlineEdit
      label="Budget"
      valueText={b ? formatMoney(b.amount, b.currency) : undefined}
      placeholder="Add a budget"
      empty={!b}
      canEdit
      editing={field.editing}
      onEdit={field.open}
      onCommit={() => void field.commit()}
      onCancel={field.cancel}
      status={field.status}
      controls={({ describedBy }) => (
        <Field label="Budget" htmlFor="td-budget" error={field.error("budget")} errorId="td-budget-err">
          <MoneyInput
            amountId="td-budget"
            currencyId="td-budgetCurrency"
            amount={field.draft.amount}
            currency={field.draft.currency}
            onAmount={(amount) => field.setDraft((d) => ({ ...d, amount }))}
            onCurrency={(currency) => field.setDraft((d) => ({ ...d, currency }))}
            recent={recentCurrencies}
            currencyLabel="Budget currency"
            placeholder="3500"
            invalid={!!field.error("budget")}
            describedBy={[field.error("budget") ? "td-budget-err" : null, describedBy].filter(Boolean).join(" ")}
          />
        </Field>
      )}
    >
      {b ? formatMoney(b.amount, b.currency) : ""}
    </InlineEdit>
  );
}
