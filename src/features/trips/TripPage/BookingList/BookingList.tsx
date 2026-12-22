"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { PlanItemDTO, TripDetailDTO, TripMemberSummaryDTO } from "@/shared/dto";
import { flightReadyToBook } from "@/shared/booking";
import { needsBooking } from "@/shared/outcome";
import { Button } from "@/components/ui/Button/Button";
import { Tabs } from "@/components/ui/Tabs/Tabs";
import { KebabMenu } from "@/components/ui/Menu/Menu";
import { useToast } from "@/components/ui/Toast/Toast";
import { BookingTask, type BookingRow } from "@/features/trips/BookingTask/BookingTask";
import { REVIEW_CHANGED, sendReview } from "@/features/trips/TripPage/review-events";
import { api, markOwnWrite } from "@/lib/api";
import { focusSoon } from "@/lib/dom";
import { plural } from "@/lib/format";
import { EmptyView, RowList, ViewHead, viewStyles } from "../ViewParts/ViewParts";

type BookingTypeFilter = "all" | "flight" | "lodging" | "other";

const BOOKING_FILTERS: ReadonlyArray<[BookingTypeFilter, string]> = [
  ["all", "All"],
  ["flight", "Flights"],
  ["lodging", "Stays"],
  ["other", "Activities & other"],
];

/** Booking work for this trip, grouped by urgency, filterable by type, with bulk triage. */
export function BookingList({
  trip,
  items,
  canEdit,
  recentCurrencies = [],
  defaultCurrency,
  members = [],
  currentUserId,
  onOpen,
  onItemUpdated,
  onItemsUpdated,
  onClearOverdueOptimistic,
  onClearOverdueSucceeded,
  onClearOverdueFailed,
  onReviewDrafts,
  onAdd,
}: {
  trip: TripDetailDTO["trip"];
  items: PlanItemDTO[];
  canEdit: boolean;
  recentCurrencies?: string[];
  defaultCurrency?: string;
  members?: readonly TripMemberSummaryDTO[];
  currentUserId?: string;
  onOpen: (item: PlanItemDTO) => void;
  onItemUpdated?: (item: PlanItemDTO) => void;
  onItemsUpdated?: (items: PlanItemDTO[]) => void;
  onClearOverdueOptimistic?: (snapshot: PlanItemDTO[]) => void;
  onClearOverdueSucceeded?: (
    snapshot: PlanItemDTO[],
    cleared: ReadonlyArray<{ itemId: string; version: number }>,
  ) => void;
  onClearOverdueFailed?: (snapshot: PlanItemDTO[]) => void;
  onReviewDrafts?: (list: PlanItemDTO[], reviewed: boolean) => Promise<PlanItemDTO[] | null>;
  onAdd?: () => void;
}) {
  const router = useRouter();
  const toast = useToast();
  const [chosen, setFilter] = useState<BookingTypeFilter>("all");
  const [clearingOverdue, setClearingOverdue] = useState(false);
  const [markingReviewed, setMarkingReviewed] = useState(false);
  const pendingFocus = useRef<{ itemId: string; version: number } | null>(null);

  useEffect(() => {
    const pending = pendingFocus.current;
    if (!pending || !items.some((item) => item.id === pending.itemId && item.version >= pending.version)) return;
    focusSoon(() => {
      pendingFocus.current = null;
      return document.querySelector<HTMLElement>(`[data-due-edit="${CSS.escape(pending.itemId)}"]`);
    });
  }, [items]);

  const toBook = items
    .filter(needsBooking)
    .sort((a, b) => (a.bookingDueDate ?? "9999").localeCompare(b.bookingDueDate ?? "9999"));

  const matchesFilter = (i: PlanItemDTO, f: BookingTypeFilter) =>
    f === "all" || (f === "other" ? i.type !== "flight" && i.type !== "lodging" : i.type === f);

  const filters = BOOKING_FILTERS.map(([id, label]) => ({
    id,
    label,
    count: toBook.filter((i) => matchesFilter(i, id)).length,
  })).filter((f) => f.count > 0);
  // A filter whose last task is done is no longer offered.
  const filter = filters.some((f) => f.id === chosen) ? chosen : "all";
  const filteredToBook = toBook.filter((i) => matchesFilter(i, filter));
  const overdueCount = toBook.filter((i) => i.bookingDueState === "overdue").length;
  const unreviewedDrafts = toBook.filter((i) => i.source === "ai" && i.reviewedAt === null);

  async function clearOverdueDates() {
    if (clearingOverdue || overdueCount === 0) return;
    const snapshot = toBook.filter((i) => i.bookingDueState === "overdue");
    const useTripOptimistic = Boolean(onClearOverdueOptimistic && onClearOverdueSucceeded && onClearOverdueFailed);
    setClearingOverdue(true);
    if (useTripOptimistic) {
      onClearOverdueOptimistic?.(snapshot);
    } else if (onItemsUpdated && snapshot.length > 0) {
      onItemsUpdated(
        snapshot.map((i) => ({ ...i, bookingDueDate: null, bookingDueState: null, version: i.version + 1 })),
      );
    }
    const res = await api<{ cleared: Array<{ itemId: string; previousDueDate: string; version: number }> }>(
      "POST",
      `/api/trips/${trip.id}/bookings/clear-overdue`,
    );
    setClearingOverdue(false);
    if (!res.ok) {
      if (useTripOptimistic) onClearOverdueFailed?.(snapshot);
      else if (onItemsUpdated && snapshot.length > 0) onItemsUpdated(snapshot);
      return toast({ message: res.message });
    }
    const cleared = res.data.cleared;
    if (useTripOptimistic) {
      onClearOverdueSucceeded?.(snapshot, cleared);
    } else if (onItemsUpdated) {
      const clearedById = new Map(cleared.map((c) => [c.itemId, c]));
      const reconciled = snapshot.map((orig) => {
        const c = clearedById.get(orig.id);
        return c ? { ...orig, bookingDueDate: null, bookingDueState: null, version: c.version } : orig;
      });
      if (reconciled.length > 0) onItemsUpdated(reconciled);
      if (cleared.length > 0) markOwnWrite();
    } else {
      router.refresh();
    }
    if (cleared.length === 0) return toast({ message: "No past-due dates to clear.", quiet: true });
    toast({
      message: `Cleared ${plural(cleared.length, "past-due date")}.`,
      quiet: true,
      actionLabel: "Undo",
      onAction: async () => {
        const results = await Promise.all(
          cleared.map((entry) =>
            api<PlanItemDTO>("PATCH", `/api/trips/${trip.id}/items/${entry.itemId}/booking`, {
              bookingStatus: "needs_booking",
              bookingDueDate: entry.previousDueDate,
              expectedVersion: entry.version,
            }),
          ),
        );
        const restored = results.filter((r): r is { ok: true; data: PlanItemDTO } => r.ok).map((r) => r.data);
        if (onItemsUpdated && restored.length > 0) onItemsUpdated(restored);
        if (!onItemsUpdated || results.some((r) => !r.ok)) router.refresh();
        toast(
          results.some((r) => !r.ok)
            ? { message: "Some past-due dates changed elsewhere and couldn't be restored." }
            : { message: `Restored ${plural(cleared.length, "past-due date")}.`, quiet: true },
        );
      },
    });
  }

  async function markBookingDraftsReviewed() {
    if (markingReviewed || unreviewedDrafts.length === 0) return;
    const snapshot = unreviewedDrafts;
    setMarkingReviewed(true);
    let updated: PlanItemDTO[] | null = null;
    if (onReviewDrafts) {
      updated = await onReviewDrafts(snapshot, true);
      setMarkingReviewed(false);
      if (!updated) return;
    } else {
      if (onItemsUpdated) {
        onItemsUpdated(snapshot.map((i) => ({ ...i, reviewedAt: "1970-01-01T00:00:00.000Z", version: i.version + 1 })));
      }
      const res = await sendReview(trip.id, snapshot, true);
      setMarkingReviewed(false);
      if (!res.ok) {
        if (onItemsUpdated) onItemsUpdated(snapshot);
        if (res.status === 409) router.refresh();
        return toast({ message: res.status === 409 ? REVIEW_CHANGED : res.message });
      }
      updated = res.data;
      if (onItemsUpdated) {
        onItemsUpdated(updated);
        markOwnWrite();
      } else {
        router.refresh();
      }
    }
    const reviewedItems = updated;
    toast({
      message: `Marked ${plural(reviewedItems.length, "AI draft")} reviewed.`,
      quiet: true,
      actionLabel: "Undo",
      onAction: async () => {
        if (onReviewDrafts) {
          const back = await onReviewDrafts(reviewedItems, false);
          if (back) toast({ message: "Marked as unreviewed AI drafts again.", quiet: true });
          return;
        }
        const back = await sendReview(trip.id, reviewedItems, false);
        if (back.ok && onItemsUpdated) {
          onItemsUpdated(back.data);
          markOwnWrite();
        } else {
          router.refresh();
        }
        toast(
          !back.ok
            ? { message: back.status === 409 ? REVIEW_CHANGED : back.message }
            : { message: "Marked as unreviewed AI drafts again.", quiet: true },
        );
      },
    });
  }

  const groups = [
    {
      key: "urgent",
      title: "Due now",
      items: filteredToBook.filter((i) => i.bookingDueState === "overdue" || i.bookingDueState === "due_today"),
    },
    { key: "upcoming", title: "Coming up", items: filteredToBook.filter((i) => i.bookingDueState === "upcoming") },
    { key: "undated", title: "No book-by date", items: filteredToBook.filter((i) => !i.bookingDueDate) },
  ].filter((g) => g.items.length);

  const task = (i: PlanItemDTO): BookingRow => ({
    tripId: trip.id,
    tripTitle: trip.title,
    itemId: i.id,
    itemTitle: i.title,
    itemVersion: i.version,
    dueDate: i.bookingDueDate,
    state: i.bookingDueState ?? "no_due_date",
    canMarkBooked: !i.flightDetails || flightReadyToBook(i.flightDetails),
    itemType: i.type,
    plannedPrice: i.plannedPrice,
    confirmationRef: i.confirmationRef,
    hasPaidPrice: i.paidPrice !== null,
    paidPrice: i.paidPrice,
    defaultCurrency,
    recentCurrencies,
    members,
    currentUserId,
  });

  /** What can be done to many tasks at once: buttons beside the heading, one menu on a phone. */
  const bulk = canEdit
    ? [
        overdueCount > 0 && {
          key: "data-clear-overdue",
          label: clearingOverdue ? "Clearing…" : `Clear ${plural(overdueCount, "past-due date")}`,
          busy: clearingOverdue,
          run: () => void clearOverdueDates(),
        },
        unreviewedDrafts.length > 0 && {
          key: "data-bookings-review-all",
          label: markingReviewed ? "Marking…" : `Mark ${plural(unreviewedDrafts.length, "AI draft")} reviewed`,
          busy: markingReviewed,
          run: () => void markBookingDraftsReviewed(),
        },
      ].filter((action) => action !== false)
    : [];

  return (
    <section className={viewStyles.view} id="bookings" aria-labelledby="bookings-title">
      <ViewHead id="bookings-title" title="Bookings">
        {bulk.map(({ key, label, busy, run }) => (
          <Button key={key} className={viewStyles.desktopOnly} disabled={busy} onClick={run} {...{ [key]: true }}>
            {label}
          </Button>
        ))}
        {bulk.length > 0 ? (
          <div className={viewStyles.phoneOnly}>
            <KebabMenu
              label="More for bookings"
              data-bookings-menu
              actions={bulk.map(({ label, busy, run }) => ({ label, disabled: busy, onClick: run }))}
            />
          </div>
        ) : null}
      </ViewHead>
      {!canEdit ? <p className="note">Read only. {trip.ownerName ?? "The owner"} manages the bookings.</p> : null}
      {filters.length > 2 ? (
        <Tabs label="Filter bookings by type" tabs={filters} selected={filter} onSelect={setFilter} />
      ) : null}
      {toBook.length === 0 ? (
        <EmptyView
          action={
            canEdit && onAdd ? (
              <Button onClick={onAdd} data-bookings-add>
                Add an event
              </Button>
            ) : null
          }
        >
          Nothing to book. An event marked as needing a booking waits here with its book-by date.
        </EmptyView>
      ) : null}
      {groups.map((group) => (
        <section key={group.key} className={viewStyles.view} aria-labelledby={`booking-${group.key}`}>
          <h3 className={viewStyles.group} id={`booking-${group.key}`}>
            {group.title} <span className={viewStyles.status}>{group.items.length}</span>
          </h3>
          <RowList>
            {group.items.map((i) => (
              <BookingTask
                key={i.id}
                task={task(i)}
                canEdit={canEdit}
                onOpen={() => onOpen(i)}
                onDateSaved={(itemId, version) => {
                  pendingFocus.current = { itemId, version };
                }}
                onItemUpdated={onItemUpdated}
                emptyFocus="#bookings-title"
              />
            ))}
          </RowList>
        </section>
      ))}
    </section>
  );
}
