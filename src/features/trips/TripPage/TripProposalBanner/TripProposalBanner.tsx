"use client";

import type { SetTripDetailsOp } from "@/shared/ai-chat";
import type { TripDetailDTO } from "@/shared/dto";
import { formatMoney } from "@/shared/money";
import { Button } from "@/components/ui/Button/Button";
import { CheckIcon } from "@/components/ui/Icon/icons";
import { cx } from "@/lib/cx";
import { dateRangeLabel } from "@/lib/format";
import styles from "./TripProposalBanner.module.css";

type Props = {
  trip: TripDetailDTO["trip"];
  proposalId: string;
  op: SetTripDetailsOp;
  busy: boolean;
  onApply: (proposalId: string, opId: string) => void;
  onDismiss: (proposalId: string, opId: string) => void;
};

type DiffRow = {
  label: string;
  before: string;
  after: string;
};

function tripDetailDiffs(trip: TripDetailDTO["trip"], op: SetTripDetailsOp): DiffRow[] {
  const rows: DiffRow[] = [];
  if (op.title !== undefined && op.title !== trip.title) {
    rows.push({ label: "Title", before: trip.title, after: op.title });
  }
  if (op.destination !== undefined && op.destination !== trip.destination) {
    rows.push({ label: "Destination", before: trip.destination, after: op.destination });
  }
  if (op.startDate !== undefined || op.endDate !== undefined) {
    const nextStart = op.startDate ?? trip.startDate;
    const nextEnd = op.endDate ?? trip.endDate;
    if (nextStart !== trip.startDate || nextEnd !== trip.endDate) {
      rows.push({
        label: "Dates",
        before: dateRangeLabel(trip),
        after: dateRangeLabel({ startDate: nextStart, endDate: nextEnd }),
      });
    }
  }
  if (op.timeZone !== undefined && op.timeZone !== trip.timeZone) {
    rows.push({ label: "Time zone", before: trip.timeZone, after: op.timeZone });
  }
  if (op.budget !== undefined) {
    const before = trip.budget ? formatMoney(trip.budget.amount, trip.budget.currency) : "No budget";
    const after = op.budget ? formatMoney(op.budget.amount, op.budget.currency) : "No budget";
    if (before !== after) {
      rows.push({ label: "Budget", before, after });
    }
  }
  return rows;
}

/**
 * CHAT-4: Inline banner in the trip header area for a pending `set_trip_details` proposal (owners only).
 * Shows explicit before → after values for title, destination, dates, time zone, or budget.
 */
export function TripProposalBanner({ trip, proposalId, op, busy, onApply, onDismiss }: Props) {
  const diffs = tripDetailDiffs(trip, op);
  if (diffs.length === 0) return null;

  return (
    <section
      className={styles.banner}
      role="region"
      aria-label="Proposed trip details"
      data-trip-proposal-banner={op.opId}
    >
      <div className={styles.head}>
        <div className={styles.titleRow}>
          <span className={cx("mono", styles.pill)}>Proposed</span>
          <strong className={styles.heading}>Trip detail updates</strong>
        </div>
        <div className={styles.actions}>
          <Button
            variant="fill"
            disabled={busy}
            onClick={() => onApply(proposalId, op.opId)}
            aria-label="Apply proposed trip details"
          >
            <CheckIcon />
            {busy ? "Applying…" : "Apply"}
          </Button>
          <Button
            variant="quiet"
            disabled={busy}
            onClick={() => onDismiss(proposalId, op.opId)}
            aria-label="Dismiss proposed trip details"
          >
            Dismiss
          </Button>
        </div>
      </div>

      <dl className={styles.diffs}>
        {diffs.map((row) => (
          <div key={row.label} className={styles.diffRow}>
            <dt className={cx("mono", styles.fieldLabel)}>{row.label}</dt>
            <dd className={styles.values}>
              <span className={styles.before}>{row.before}</span>
              <span className={styles.arrow} aria-hidden="true">
                →
              </span>
              <span className={styles.after}>{row.after}</span>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
