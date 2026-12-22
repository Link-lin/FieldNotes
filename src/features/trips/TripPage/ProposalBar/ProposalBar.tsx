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

function formatBreakdown(counts?: ProposalCounts): string | null {
  if (!counts) return null;
  const parts = [
    counts.add > 0 && `+${counts.add} new`,
    counts.update > 0 && plural(counts.update, "edit"),
    counts.delete > 0 && plural(counts.delete, "delete"),
    counts.tripDetails > 0 && plural(counts.tripDetails, "trip detail"),
    counts.checklist > 0 && `+${plural(counts.checklist, "packing item")}`,
    counts.ideas > 0 && `+${plural(counts.ideas, "idea")}`,
    counts.promotions > 0 && `${plural(counts.promotions, "idea")} to add to a day`,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** CHAT-4: Unified pinned proposal command bar above the itinerary whenever pending AI proposals exist. */
export function ProposalBar({
  pendingCount,
  counts,
  overviewGroups = [],
  summaries,
  busy,
  conflicts,
  stagedOpIds,
  blockedOpIds,
  ownerOnlyCount = 0,
  isSharedTrip = false,
  hasEmailEvidence = false,
  stepIndex = 0,
  stepTotal = 0,
  onStepPrev,
  onStepNext,
  onJumpToTarget,
  onApplyItem,
  onDismissItem,
  onApplyGroup,
  onDismissGroup,
  onApplyAll,
  onDiscardAll,
  onDismissConflicts,
}: {
  pendingCount: number;
  counts?: ProposalCounts;
  overviewGroups?: ProposalOverviewGroup[];
  summaries: string[];
  busy: boolean;
  conflicts: ApplyProposalConflict[];
  stagedOpIds?: ReadonlySet<string>;
  blockedOpIds?: ReadonlySet<string>;
  ownerOnlyCount?: number;
  isSharedTrip?: boolean;
  hasEmailEvidence?: boolean;
  stepIndex?: number;
  stepTotal?: number;
  onStepPrev?: () => void;
  onStepNext?: () => void;
  onJumpToTarget?: (item: ProposalOverviewItem) => void;
  onApplyItem?: (item: ProposalOverviewItem) => void;
  onDismissItem?: (item: ProposalOverviewItem) => void;
  onApplyGroup?: (group: ProposalOverviewGroup) => void;
  onDismissGroup?: (group: ProposalOverviewGroup) => void;
  onApplyAll: () => void;
  onDiscardAll: () => void;
  onDismissConflicts?: () => void;
}) {
  const [overviewOpen, setOverviewOpen] = useState(false);
  const overviewId = useId();
  if (pendingCount === 0 && conflicts.length === 0) return null;

  const summaryText = summaries.join(" · ");
  const breakdown = formatBreakdown(counts);
  const applicableCount = Math.max(0, pendingCount - ownerOnlyCount);
  const unblockedApplicableCount =
    overviewGroups.length > 0
      ? overviewGroups.reduce(
          (sum, g) => sum + g.applicableItems.filter((item) => !blockedOpIds?.has(item.opId)).length,
          0,
        )
      : Math.max(0, applicableCount - (blockedOpIds?.size ?? 0));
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
              <Button
                variant="fill"
                disabled={busy || unblockedApplicableCount === 0}
                onClick={onApplyAll}
                data-proposal-apply-all
              >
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
          stagedOpIds={stagedOpIds}
          blockedOpIds={blockedOpIds}
          onJump={(item) => {
            setOverviewOpen(false);
            onJumpToTarget(item);
          }}
          onApplyItem={onApplyItem}
          onDismissItem={onDismissItem}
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
