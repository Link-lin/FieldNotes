"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { PlanItemDTO, TripDetailDTO, TripMemberSummaryDTO } from "@/shared/dto";
import { flightReadyToBook } from "@/shared/booking";
import { needsBooking } from "@/shared/outcome";
import { Button } from "@/components/ui/Button/Button";
import { Card } from "@/components/ui/Card/Card";
import { TaskList } from "@/components/ui/TaskList/TaskList";
import { useToast } from "@/components/ui/Toast/Toast";
import { BookingTask, type BookingRow } from "@/features/trips/BookingTask/BookingTask";
import { REVIEW_CHANGED, sendReview } from "@/features/trips/TripPage/review-events";
import { api, markOwnWrite } from "@/lib/api";
import { cx } from "@/lib/cx";
import { focusSoon } from "@/lib/dom";
import { plural } from "@/lib/format";
import styles from "./BookingList.module.css";

type BookingTypeFilter = "all" | "flight" | "lodging" | "other";

const BOOKING_FILTERS: ReadonlyArray<[BookingTypeFilter, string]> = [
  ["all", "All"],
  ["flight", "Flights"],
  ["lodging", "Stays"],
  ["other", "Activities & other"],
];

const EMPTY_FILTER_MSG: Record<Exclude<BookingTypeFilter, "all">, string> = {
  flight: "No flights need booking.",
  lodging: "No stays need booking.",
  other: "No activities or other events need booking.",
};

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
}) {
  const router = useRouter();
  const toast = useToast();
  const [filter, setFilter] = useState<BookingTypeFilter>("all");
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
      description: "Past due or due today. Handle these first.",
      items: filteredToBook.filter((i) => i.bookingDueState === "overdue" || i.bookingDueState === "due_today"),
    },
    {
      key: "upcoming",
      title: "Coming up",
      description: "Tasks with a later book-by date.",
      items: filteredToBook.filter((i) => i.bookingDueState === "upcoming"),
    },
    {
      key: "undated",
      title: "No book-by date",
      description: "Set a date when you know when to book.",
      items: filteredToBook.filter((i) => !i.bookingDueDate),
    },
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

  return (
    <section className={styles.overview} id="bookings" aria-labelledby="bookings-title">
      <div className={styles.intro}>
        <p className="mono">For this trip</p>
        <h2 id="bookings-title" tabIndex={-1}>
          Bookings
        </h2>
        <p>
          {toBook.length
            ? `${toBook.length} ${toBook.length === 1 ? "item needs" : "items need"} booking. Keep dates and booking status here; open an event for its details.`
            : items.length
              ? "No booking tasks right now."
              : "No events yet, so there is nothing to book."}
        </p>
        {!canEdit ? <p className="note">Read only. {trip.ownerName ?? "The owner"} manages the bookings.</p> : null}
        {toBook.length > 0 ? (
          <div className={styles.filters} role="group" aria-label="Filter bookings by type">
            {BOOKING_FILTERS.map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={styles.filterPill}
                aria-pressed={filter === key}
                data-selected={filter === key ? "true" : undefined}
                data-booking-filter={key}
                onClick={() => setFilter(key)}
              >
                <span>{label}</span>
                <span className={cx("mono", styles.filterCount)}>
                  {toBook.filter((i) => matchesFilter(i, key)).length}
                </span>
              </button>
            ))}
          </div>
        ) : null}
        {canEdit && (overdueCount > 0 || unreviewedDrafts.length > 0) ? (
          <div className={styles.bulkBar}>
            {overdueCount > 0 ? (
              <Button
                variant="outline"
                className={styles.bulkBtn}
                disabled={clearingOverdue}
                onClick={() => void clearOverdueDates()}
                data-clear-overdue
              >
                {clearingOverdue ? "Clearing…" : `Clear ${plural(overdueCount, "past-due date")}`}
              </Button>
            ) : null}
            {unreviewedDrafts.length > 0 ? (
              <Button
                variant="outline"
                className={styles.bulkBtn}
                disabled={markingReviewed}
                onClick={() => void markBookingDraftsReviewed()}
                data-bookings-review-all
              >
                {markingReviewed ? "Marking…" : `Mark ${plural(unreviewedDrafts.length, "AI draft")} reviewed`}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className={styles.groups}>
        {toBook.length > 0 && groups.length === 0 ? (
          <Card className={styles.card}>
            <div className={styles.filteredEmpty}>
              <p>{EMPTY_FILTER_MSG[filter as Exclude<BookingTypeFilter, "all">]}</p>
              <Button variant="quiet" onClick={() => setFilter("all")}>
                Show all ({toBook.length})
              </Button>
            </div>
          </Card>
        ) : null}
        {groups.map((group) => (
          <section key={group.key} className={styles.group} aria-labelledby={`booking-${group.key}`}>
            <div className={styles.groupHead}>
              <h3 id={`booking-${group.key}`}>{group.title}</h3>
              <span className="mono">{group.items.length}</span>
            </div>
            <p className={styles.hint}>{group.description}</p>
            <Card className={styles.card}>
              <TaskList className={styles.tasks}>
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
              </TaskList>
            </Card>
          </section>
        ))}
      </div>
    </section>
  );
}
