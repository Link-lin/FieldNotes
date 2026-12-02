"use client";

import type { ApplyProposalConflict } from "@/shared/ai-chat";
import { Button } from "@/components/ui/Button/Button";
import { CheckIcon, WarnIcon } from "@/components/ui/Icon/icons";
import { cx } from "@/lib/cx";
import { plural } from "@/lib/format";
import styles from "./ProposalBar.module.css";

type Props = {
  pendingCount: number;
  summaries: string[];
  busy: boolean;
  conflicts: ApplyProposalConflict[];
  /** Shown when an editor views a proposal that also contains owner-only trip detail edits. */
  ownerOnlyCount?: number;
  onApplyAll: () => void;
  onDiscardAll: () => void;
  onDismissConflicts?: () => void;
};

/**
 * CHAT-4: Pinned review bar above the itinerary whenever pending AI proposals exist.
 * Lets owners and editors apply or discard all pending ops at once and surfaces version conflicts
 * when an item was edited manually meanwhile.
 */
export function ProposalBar({
  pendingCount,
  summaries,
  busy,
  conflicts,
  ownerOnlyCount = 0,
  onApplyAll,
  onDiscardAll,
  onDismissConflicts,
}: Props) {
  if (pendingCount === 0 && conflicts.length === 0) return null;

  const summaryText = summaries.join(" · ");
  const applicableCount = Math.max(0, pendingCount - ownerOnlyCount);

  return (
    <section className={styles.bar} role="region" aria-label="Proposed AI changes" data-proposal-bar tabIndex={-1}>
      {pendingCount > 0 ? (
        <div className={styles.row}>
          <div className={styles.lead}>
            <div className={styles.titleLine}>
              <span className={cx("mono", styles.pill)}>Proposed</span>
              <strong className={styles.heading}>AI proposed {plural(pendingCount, "change")}</strong>
            </div>
            {summaryText ? <p className={styles.summary}>{summaryText}</p> : null}
            {ownerOnlyCount > 0 ? (
              <p className={styles.ownerNote}>
                {applicableCount > 0
                  ? `${plural(ownerOnlyCount, "trip-detail change")} require a trip owner and will stay pending.`
                  : "Trip-detail proposals can only be applied by a trip owner."}
              </p>
            ) : null}
          </div>
          <div className={styles.actions}>
            {applicableCount > 0 ? (
              <Button variant="fill" disabled={busy} onClick={onApplyAll} data-proposal-apply-all>
                <CheckIcon />
                {busy ? "Applying…" : ownerOnlyCount > 0 ? `Apply ${applicableCount}` : "Apply all"}
              </Button>
            ) : null}
            <Button variant="quiet" disabled={busy} onClick={onDiscardAll} data-proposal-discard-all>
              Discard all
            </Button>
          </div>
        </div>
      ) : null}

      {conflicts.length > 0 ? (
        <div className={styles.conflicts} role="alert" data-proposal-conflicts>
          <div className={styles.conflictHead}>
            <span className={styles.conflictTitle}>
              <WarnIcon />
              <span>
                {conflicts.length === 1
                  ? "1 proposed change conflicted with a manual edit"
                  : `${conflicts.length} proposed changes conflicted with manual edits`}
              </span>
            </span>
            {onDismissConflicts ? (
              <Button variant="quiet" onClick={onDismissConflicts}>
                Dismiss notice
              </Button>
            ) : null}
          </div>
          <ul className={styles.conflictList}>
            {conflicts.map((conflict) => (
              <li key={conflict.opId}>{conflict.message}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
