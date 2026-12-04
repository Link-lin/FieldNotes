"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { PlanItemDTO, TripDetailDTO, TripMemberSummaryDTO } from "@/shared/dto";
import { flightReadyToBook } from "@/shared/booking";
import { Button } from "@/components/ui/Button/Button";
import { Card } from "@/components/ui/Card/Card";
import { TaskList } from "@/components/ui/TaskList/TaskList";
import { useToast } from "@/components/ui/Toast/Toast";
import { BookingTask, type BookingRow } from "@/features/trips/BookingTask/BookingTask";
import { REVIEW_CHANGED, sendReview } from "@/features/trips/TripPage/review-events";
import { api } from "@/lib/api";
import { cx } from "@/lib/cx";
import { plural } from "@/lib/format";
import styles from "./BookingList.module.css";

type BookingTypeFilter = "all" | "flight" | "lodging" | "other";

type Props = {
  trip: TripDetailDTO["trip"];
  items: PlanItemDTO[];
  canEdit: boolean;
  recentCurrencies?: string[];
  defaultCurrency?: string;
  members?: readonly TripMemberSummaryDTO[];
  currentUserId?: string;
  onOpen: (item: PlanItemDTO) => void;
};

/** Booking work for this trip, grouped by urgency, filterable by type, with bulk triage and read-only view for viewers. */
export function BookingList({
  trip,
  items,
  canEdit,
  recentCurrencies = [],
  defaultCurrency,
  members = [],
  currentUserId,
  onOpen,
}: Props) {
  const router = useRouter();
  const toast = useToast();
  const [filter, setFilter] = useState<BookingTypeFilter>("all");
  const [clearingOverdue, setClearingOverdue] = useState(false);
  const [markingReviewed, setMarkingReviewed] = useState(false);
  const pendingFocus = useRef<{ itemId: string; version: number } | null>(null);
  useEffect(() => {
    const pending = pendingFocus.current;
    if (!pending || !items.some((item) => item.id === pending.itemId && item.version >= pending.version)) return;
    const frame = requestAnimationFrame(() => {
      document.querySelector<HTMLElement>(`[data-due-edit="${CSS.escape(pending.itemId)}"]`)?.focus();
      pendingFocus.current = null;
    });
    return () => cancelAnimationFrame(frame);
  }, [items]);

  const toBook = items
    .filter((i) => i.bookingStatus === "needs_booking")
    .sort((a, b) => (a.bookingDueDate ?? "9999").localeCompare(b.bookingDueDate ?? "9999"));

  const counts = {
    all: toBook.length,
    flight: toBook.filter((i) => i.type === "flight").length,
    lodging: toBook.filter((i) => i.type === "lodging").length,
    other: toBook.filter((i) => i.type !== "flight" && i.type !== "lodging").length,
  };

  const filteredToBook =
    filter === "all"
      ? toBook
      : filter === "flight"
        ? toBook.filter((i) => i.type === "flight")
        : filter === "lodging"
          ? toBook.filter((i) => i.type === "lodging")
          : toBook.filter((i) => i.type !== "flight" && i.type !== "lodging");

  const overdueCount = toBook.filter((i) => i.bookingDueState === "overdue").length;
  const unreviewedDrafts = toBook.filter((i) => i.source === "ai" && i.reviewedAt === null);

  async function clearOverdueDates() {
    if (clearingOverdue || overdueCount === 0) return;
    setClearingOverdue(true);
    const res = await api<{ cleared: Array<{ itemId: string; previousDueDate: string; version: number }> }>(
      "POST",
      `/api/trips/${trip.id}/bookings/clear-overdue`,
    );
    setClearingOverdue(false);
    if (!res.ok) {
      toast({ message: res.message });
      return;
    }
    const cleared = res.data.cleared;
    router.refresh();
    if (cleared.length === 0) {
      toast({ message: "No past-due dates to clear.", quiet: true });
      return;
    }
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
        router.refresh();
        if (results.some((r) => !r.ok)) {
          toast({ message: "Some past-due dates changed elsewhere and couldn't be restored." });
        } else {
          toast({ message: `Restored ${plural(cleared.length, "past-due date")}.`, quiet: true });
        }
      },
    });
  }

  async function markBookingDraftsReviewed() {
    if (markingReviewed || unreviewedDrafts.length === 0) return;
    setMarkingReviewed(true);
    const res = await sendReview(trip.id, unreviewedDrafts, true);
    setMarkingReviewed(false);
    if (!res.ok) {
      if (res.status === 409) router.refresh();
      toast({ message: res.status === 409 ? REVIEW_CHANGED : res.message });
      return;
    }
    const updated = res.data;
    router.refresh();
    toast({
      message: `Marked ${plural(updated.length, "AI draft")} reviewed.`,
      quiet: true,
      actionLabel: "Undo",
      onAction: async () => {
        const back = await sendReview(trip.id, updated, false);
        router.refresh();
        if (!back.ok) {
          toast({ message: back.status === 409 ? REVIEW_CHANGED : back.message });
        } else {
          toast({ message: "Marked as unreviewed AI drafts again.", quiet: true });
        }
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
  ].filter((group) => group.items.length);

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
            {(
              [
                { key: "all", label: "All", count: counts.all },
                { key: "flight", label: "Flights", count: counts.flight },
                { key: "lodging", label: "Stays", count: counts.lodging },
                { key: "other", label: "Activities & other", count: counts.other },
              ] as const
            ).map((opt) => (
              <button
                key={opt.key}
                type="button"
                className={styles.filterPill}
                aria-pressed={filter === opt.key}
                data-selected={filter === opt.key ? "true" : undefined}
                data-booking-filter={opt.key}
                onClick={() => setFilter(opt.key)}
              >
                <span>{opt.label}</span>
                <span className={cx("mono", styles.filterCount)}>{opt.count}</span>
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
              <p>
                {filter === "flight"
                  ? "No flights need booking."
                  : filter === "lodging"
                    ? "No stays need booking."
                    : "No activities or other events need booking."}
              </p>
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
