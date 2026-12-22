"use client";

import { useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api";
import { useRouter } from "next/navigation";
import { onOutbox, useOutbox } from "@/lib/outbox-client";
import { applyOutbox } from "@/lib/outbox-view";
import { UnsentContext } from "@/lib/unsent";
import { useEventChanges } from "../event-changes";
import { useToast } from "@/components/ui/Toast/Toast";
import { replaceEventReturn, takeEventReturn } from "@/lib/event-return";
import { useLiveRevision } from "@/lib/use-live-revision";
import type { PlanItemDTO, TripDetailDTO } from "@/shared/dto";
import { tripRevision } from "@/shared/revision";
import { canEdit } from "@/shared/roles";
import { needsBooking } from "@/shared/outcome";
import { EventPanel } from "../EventPanel/EventPanel";
import { REVIEW_CHANGED, sendReview } from "../TripPage/review-events";
import { fallbackPinCenter, tripDays, tripStops } from "../trip-days";

type Props = {
  data: TripDetailDTO;
  itemId: string;
  selectedDay: string | null;
  fromBookings: boolean;
  focusTitle: boolean;
  mapsKey: string | null;
  vectorTileUrl?: string;
  vectorGlyphsUrl?: string;
  placeLookup: boolean;
};

/** The same event view, edited in place, as the desktop panel, with a real URL and Back on phones (TRIP-10). */
export function EventPage({
  data,
  itemId,
  selectedDay,
  fromBookings,
  focusTitle,
  mapsKey,
  vectorTileUrl,
  vectorGlyphsUrl,
  placeLookup,
}: Props) {
  const router = useRouter();
  const toast = useToast();
  const { trip } = data;
  const entries = useOutbox();
  const view = useMemo(() => applyOutbox(data, data, entries), [data, entries]);
  const { items } = view;
  const unsent = useMemo(() => ({ ids: view.unsent, held: view.held }), [view]);
  const changes = useEventChanges(trip);
  // What the server saved from here shows without waiting for the next look for changes.
  useEffect(() => onOutbox((event) => event.type === "saved" && router.refresh()), [router]);
  // TRIP-11: the event follows changes made elsewhere; if it is deleted, the refresh shows that it is gone.
  useLiveRevision(`/api/trips/${trip.id}/revision`, tripRevision(trip));
  const [saved, setSaved] = useState<PlanItemDTO | null>(null);
  const original = items.find((item) => item.id === itemId)!;
  const item = saved && saved.version > original.version ? saved : original;
  const editable = canEdit(trip.role);
  const { byDate, days } = tripDays(trip, items);
  const day = selectedDay && days.includes(selectedDay) ? selectedDay : "all";
  const shown = fromBookings
    ? items.filter(needsBooking).sort((a, b) => (a.bookingDueDate ?? "9999").localeCompare(b.bookingDueDate ?? "9999"))
    : [
        ...(day === "all" ? days : [day]).flatMap((date) => {
          const list = byDate.get(date) ?? [];
          return [...list.filter((event) => event.sortInstant), ...list.filter((event) => !event.sortInstant)];
        }),
        ...(day === "all" ? items.filter((event) => !event.timelineDate && event.flightDetails) : []),
        ...(day === "all" ? items.filter((event) => !event.timelineDate && !event.flightDetails) : []),
      ];
  const at = shown.findIndex((event) => event.id === itemId);
  const numbers = new Map(tripStops(trip, byDate, days).map((stop) => [stop.id, stop.n]));
  const lastPriced = [...items]
    .filter((event) => event.plannedPrice)
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))[0];
  const defaultCurrency =
    trip.budget?.currency ?? lastPriced?.plannedPrice?.currency ?? data.recentCurrencies[0] ?? "USD";
  const query = fromBookings ? "?view=bookings" : day === "all" ? "" : `?day=${encodeURIComponent(day)}`;
  const back = `/trips/${trip.id}${query}`;
  const eventUrl = (target: PlanItemDTO) => `/trips/${trip.id}/items/${target.id}${query}`;
  const leave = () => {
    if (takeEventReturn(trip.id, item.id)) router.back();
    else router.replace(back);
  };

  async function duplicate(target: PlanItemDTO) {
    const r = await api<PlanItemDTO>("POST", `/api/trips/${trip.id}/items/${target.id}/duplicate`, {
      expectedVersion: target.version,
    });
    if (!r.ok) return toast({ message: r.message });
    // The copy opens in place of this event, ready to change.
    replaceEventReturn(trip.id, r.data.id);
    router.replace(eventUrl(r.data));
    toast({ message: "Event duplicated. You're looking at the copy.", quiet: true });
  }

  async function remove(target: PlanItemDTO) {
    const r = await api<void>("DELETE", `/api/trips/${trip.id}/items/${target.id}`, {
      expectedVersion: target.version,
    });
    if (!r.ok) return toast({ message: r.message });
    leave();
    // TRIP-8: Undo restores the same event within 10 minutes.
    toast({
      message: "Event deleted.",
      actionLabel: "Undo",
      onAction: async () => {
        const back = await api<PlanItemDTO>("POST", `/api/trips/${trip.id}/items/${target.id}/restore`);
        router.refresh();
        toast({
          message: back.ok
            ? "Event restored."
            : back.status === 410
              ? `"${target.title}" can no longer be restored.`
              : back.message,
        });
      },
    });
  }

  const saveAndRefresh = (updated: PlanItemDTO) => {
    setSaved(updated);
    router.refresh();
  };

  return (
    <UnsentContext value={unsent}>
      <EventPanel
        presentation="page"
        trip={trip}
        item={item}
        open
        canEdit={canEdit(trip.role)}
        num={numbers.get(item.id) ?? null}
        mapsKey={mapsKey}
        fallbackCenter={fallbackPinCenter(items, item.timelineDate, trip.atlasLocation)}
        vectorTileUrl={vectorTileUrl}
        vectorGlyphsUrl={vectorGlyphsUrl}
        defaultCurrency={defaultCurrency}
        recentCurrencies={data.recentCurrencies}
        members={data.members}
        currentUserId={data.currentUserId}
        focusTitle={focusTitle}
        placeLookup={placeLookup}
        openingHours={data.openingHours}
        prev={at > 0 ? (shown[at - 1] ?? null) : null}
        next={at >= 0 ? (shown[at + 1] ?? null) : null}
        onGo={(target) => {
          replaceEventReturn(trip.id, target.id);
          router.replace(eventUrl(target));
        }}
        onClose={leave}
        onExited={() => {}}
        onSaved={saveAndRefresh}
        onOutcome={editable ? (target, outcome) => void changes.setOutcome(target, outcome) : undefined}
        onMoveToDay={editable ? (target, date) => void changes.moveToDay(target, date) : undefined}
        onDuplicate={canEdit(trip.role) ? (target) => void duplicate(target) : undefined}
        onDelete={canEdit(trip.role) ? (target) => void remove(target) : undefined}
        onNotesSaved={saveAndRefresh}
        onReview={
          canEdit(trip.role)
            ? async (target, reviewed) => {
                const r = await sendReview(trip.id, [target], reviewed);
                router.refresh();
                if (!r.ok) {
                  toast({ message: r.status === 409 ? REVIEW_CHANGED : r.message });
                  return null;
                }
                setSaved(r.data[0]!);
                return r.data[0]!;
              }
            : undefined
        }
      />
    </UnsentContext>
  );
}
