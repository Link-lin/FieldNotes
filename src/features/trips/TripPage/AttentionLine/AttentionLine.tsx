"use client";

import { useId, useState } from "react";
import type { TripSanityWarning, TripSanityWarningKind } from "@/shared/trip-insights";
import { Button } from "@/components/ui/Button/Button";
import { ChevronDownIcon, SparkleIcon, WarnIcon } from "@/components/ui/Icon/icons";
import { cx } from "@/lib/cx";
import { fmtShort, plural } from "@/lib/format";
import { useDismissedChecks } from "./dismissed-checks";
import styles from "./AttentionLine.module.css";

const KIND_LABEL: Record<TripSanityWarningKind, string> = {
  overlap: "Overlap",
  missing_lodging: "Missing stay",
  tight_transfer: "Tight transfer",
};

type Props = {
  tripId: string;
  warnings: TripSanityWarning[];
  canEdit: boolean;
  aiConfigured: boolean;
  onJumpToWarning: (warning: TripSanityWarning) => void;
  onAskAiToFix?: (warning: TripSanityWarning) => void;
  draftCount: number;
  reviewing: boolean;
  onReviewAll: () => void;
};

/**
 * PLAN-8 and CHAT-5: one line saying what wants a look, the schedule checks and the unverified AI drafts, which opens
 * in place. A check can be dismissed on this device. Renders nothing when there is nothing to say.
 */
export function AttentionLine({
  tripId,
  warnings,
  canEdit,
  aiConfigured,
  onJumpToWarning,
  onAskAiToFix,
  draftCount,
  reviewing,
  onReviewAll,
}: Props) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const { dismissed, dismiss, restoreAll } = useDismissedChecks(tripId);

  const checks = warnings.filter((w) => !dismissed.has(w.id));
  const hiddenCount = warnings.length - checks.length;
  const drafts = canEdit ? draftCount : 0;
  const summary = [
    checks.length ? `${plural(checks.length, "thing")} to check` : "",
    drafts ? `${plural(drafts, "AI draft")} to review` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const restoreButton =
    hiddenCount > 0 ? (
      <button type="button" className={styles.quiet} data-sanity-restore onClick={restoreAll}>
        Show dismissed ({hiddenCount})
      </button>
    ) : null;

  if (!summary) {
    return restoreButton ? (
      <div className={styles.wrap} data-sanity-checks data-print-hide>
        {restoreButton}
      </div>
    ) : null;
  }

  return (
    <div className={styles.wrap} data-sanity-checks data-open={open ? "true" : undefined} data-print-hide>
      <button
        type="button"
        className={styles.toggle}
        data-sanity-toggle
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
      >
        <WarnIcon />
        <span>{summary}</span>
        <span className={styles.chevron} aria-hidden="true">
          <ChevronDownIcon />
        </span>
      </button>

      {open ? (
        <div id={panelId} className={styles.panel} role="region" aria-label="To check" data-sanity-panel>
          {checks.length ? (
            <ul className={styles.list}>
              {checks.map((w) => (
                <li key={w.id} className={styles.row} data-sanity-kind={w.kind}>
                  <button
                    type="button"
                    className={styles.jumpBtn}
                    data-sanity-jump={w.id}
                    onClick={() => onJumpToWarning(w)}
                  >
                    <span className={styles.rowTop}>
                      <span className={cx("mono", styles.kindBadge)}>{KIND_LABEL[w.kind]}</span>
                      <span className={cx("mono", styles.date)}>{fmtShort(w.date)}</span>
                    </span>
                    <span className={styles.title}>{w.title}</span>
                    <span className={styles.detail}>{w.detail}</span>
                  </button>
                  <div className={styles.rowActions}>
                    {canEdit && aiConfigured && onAskAiToFix ? (
                      <button
                        type="button"
                        className={styles.aiFixBtn}
                        data-sanity-ask-ai={w.id}
                        onClick={() => onAskAiToFix(w)}
                      >
                        <SparkleIcon />
                        <span>Ask AI to fix</span>
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className={styles.quiet}
                      data-sanity-dismiss={w.id}
                      aria-label={`Dismiss: ${w.title}`}
                      onClick={() => dismiss(w.id)}
                    >
                      Dismiss
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
          {drafts ? (
            <div className={styles.drafts}>
              <p>
                <b>{drafts === 1 ? "1 event is an AI draft" : `${drafts} events are AI drafts`}</b> that nobody has
                checked yet. Open one to check it, or mark them all reviewed once the plan looks right. Prices stay
                estimates until you confirm them in each event.
              </p>
              <Button data-review-all onClick={onReviewAll} disabled={reviewing}>
                {reviewing ? "Marking…" : drafts === 1 ? "Mark it reviewed" : "Mark all reviewed"}
              </Button>
            </div>
          ) : null}
          {restoreButton ? <div className={styles.panelFoot}>{restoreButton}</div> : null}
        </div>
      ) : null}
    </div>
  );
}
