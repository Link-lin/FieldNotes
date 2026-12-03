"use client";

import { useId, useState } from "react";
import type { ApplyProposalConflict } from "@/shared/ai-chat";
import { Button } from "@/components/ui/Button/Button";
import { CheckIcon, WarnIcon } from "@/components/ui/Icon/icons";
import { cx } from "@/lib/cx";
import { plural } from "@/lib/format";
import type { ProposalCounts, ProposalOverviewGroup, ProposalOverviewItem } from "../proposal-view";
import { ProposalOverview } from "./ProposalOverview/ProposalOverview";
import styles from "./ProposalBar.module.css";

type Props = {
  pendingCount: number;
  counts?: ProposalCounts;
  overviewGroups?: ProposalOverviewGroup[];
  summaries: string[];
  busy: boolean;
  conflicts: ApplyProposalConflict[];
  /** Shown when an editor views a proposal that also contains owner-only trip detail edits. */
  ownerOnlyCount?: number;
  /** GMAIL-5: show shared-trip privacy caution when pending ops include email-sourced bookings. */
  isSharedTrip?: boolean;
  hasEmailEvidence?: boolean;
  stepIndex?: number;
  stepTotal?: number;
  onStepPrev?: () => void;
  onStepNext?: () => void;
  onJumpToTarget?: (item: ProposalOverviewItem) => void;
  onApplyGroup?: (group: ProposalOverviewGroup) => void;
  onDismissGroup?: (group: ProposalOverviewGroup) => void;
  onApplyAll: () => void;
  onDiscardAll: () => void;
  onDismissConflicts?: () => void;
};

function formatBreakdown(counts?: ProposalCounts): string | null {
  if (!counts) return null;
  const parts: string[] = [];
  if (counts.add > 0) parts.push(`+${counts.add} new`);
  if (counts.update > 0) parts.push(plural(counts.update, "edit"));
  if (counts.delete > 0) parts.push(plural(counts.delete, "delete"));
  if (counts.tripDetails > 0) parts.push(plural(counts.tripDetails, "trip detail"));
  if (counts.checklist > 0) parts.push(`+${plural(counts.checklist, "packing item")}`);
  if (counts.ideas > 0) parts.push(`+${plural(counts.ideas, "idea")}`);
  if (counts.promotions > 0) parts.push(plural(counts.promotions, "idea promotion"));
  return parts.length > 0 ? parts.join(" · ") : null;
}

/**
 * CHAT-4: Unified pinned proposal command bar above the itinerary whenever pending AI proposals exist.
 * Displays an op breakdown, a ‹ 1 / N › change stepper, Apply all / Discard all, and conflict notices.
 */
export function ProposalBar({
  pendingCount,
  counts,
  overviewGroups = [],
  summaries,
  busy,
  conflicts,
  ownerOnlyCount = 0,
  isSharedTrip = false,
  hasEmailEvidence = false,
  stepIndex = 0,
  stepTotal = 0,
  onStepPrev,
  onStepNext,
  onJumpToTarget,
  onApplyGroup,
  onDismissGroup,
  onApplyAll,
  onDiscardAll,
  onDismissConflicts,
}: Props) {
  const [overviewOpen, setOverviewOpen] = useState(false);
  const overviewId = useId();

  if (pendingCount === 0 && conflicts.length === 0) return null;

  const summaryText = summaries.join(" · ");
  const breakdown = formatBreakdown(counts);
  const applicableCount = Math.max(0, pendingCount - ownerOnlyCount);
  const showStepper = stepTotal > 0 && Boolean(onStepPrev && onStepNext);
  const shownStep = Math.min(Math.max(stepIndex, 0), Math.max(0, stepTotal - 1)) + 1;
  const showOverviewToggle = pendingCount >= 2 && overviewGroups.length > 0;

  return (
    <section className={styles.bar} role="region" aria-label="Proposed AI changes" data-proposal-bar tabIndex={-1}>
      {pendingCount > 0 ? (
        <div className={styles.row}>
          <div className={styles.lead}>
            <div className={styles.titleLine}>
              <span className={cx("mono", styles.pill)}>Proposed</span>
              <strong className={styles.heading}>AI proposed {plural(pendingCount, "change")}</strong>
              {breakdown ? (
                <span className={cx("mono", styles.breakdown)} data-proposal-breakdown>
                  {breakdown}
                </span>
              ) : null}
            </div>
            {summaryText ? <p className={styles.summary}>{summaryText}</p> : null}
            {ownerOnlyCount > 0 ? (
              <p className={styles.ownerNote}>
                {applicableCount > 0
                  ? `${plural(ownerOnlyCount, "trip-detail change")} ${ownerOnlyCount === 1 ? "requires" : "require"} a trip owner and will stay pending.`
                  : "Trip-detail proposals can only be applied by a trip owner."}
              </p>
            ) : null}
          </div>
          <div className={styles.actions}>
            {showStepper ? (
              <div
                className={styles.stepper}
                role="group"
                aria-label="Step through proposed changes"
                data-proposal-stepper
              >
                <button
                  type="button"
                  className={styles.stepBtn}
                  onClick={onStepPrev}
                  aria-label="Previous proposed change"
                  data-proposal-step-prev
                >
                  ‹
                </button>
                <span className={cx("mono", styles.stepCount)} aria-live="polite" data-proposal-step-count>
                  {shownStep} / {stepTotal}
                </span>
                <button
                  type="button"
                  className={styles.stepBtn}
                  onClick={onStepNext}
                  aria-label="Next proposed change"
                  data-proposal-step-next
                >
                  ›
                </button>
              </div>
            ) : null}
            {showOverviewToggle ? (
              <Button
                variant="quiet"
                className={styles.quietRaised}
                aria-expanded={overviewOpen}
                aria-controls={overviewId}
                onClick={() => setOverviewOpen((open) => !open)}
                data-proposal-overview-toggle
              >
                Overview ({overviewGroups.length}) {overviewOpen ? "▴" : "▾"}
              </Button>
            ) : null}
            {applicableCount > 0 ? (
              <Button variant="fill" disabled={busy} onClick={onApplyAll} data-proposal-apply-all>
                <CheckIcon />
                {busy ? "Applying…" : ownerOnlyCount > 0 ? `Apply ${applicableCount}` : "Apply all"}
              </Button>
            ) : null}
            <Button
              variant="quiet"
              className={styles.quietRaised}
              disabled={busy}
              onClick={onDiscardAll}
              data-proposal-discard-all
            >
              Discard all
            </Button>
          </div>
        </div>
      ) : null}

      {showOverviewToggle && overviewOpen && onJumpToTarget && onApplyGroup && onDismissGroup ? (
        <ProposalOverview
          id={overviewId}
          groups={overviewGroups}
          busy={busy}
          onJump={(item) => {
            setOverviewOpen(false);
            onJumpToTarget(item);
          }}
          onApplyGroup={onApplyGroup}
          onDismissGroup={onDismissGroup}
        />
      ) : null}

      {pendingCount > 0 && isSharedTrip && hasEmailEvidence ? (
        <div className={styles.sharedCaution} role="note" data-shared-email-caution>
          <WarnIcon />
          <span>
            This trip is shared — everyone invited can see confirmation codes, notes, and links. Use{" "}
            <strong>Edit</strong> to remove anything private before applying.
          </span>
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
