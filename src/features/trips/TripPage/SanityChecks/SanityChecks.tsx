"use client";

import { useId, useState } from "react";
import type { TripSanityWarning, TripSanityWarningKind } from "@/shared/trip-insights";
import { ChevronDownIcon, SparkleIcon, WarnIcon } from "@/components/ui/Icon/icons";
import { cx } from "@/lib/cx";
import { fmtShort } from "@/lib/format";
import { useDismissedChecks } from "./dismissed-checks";
import styles from "./SanityChecks.module.css";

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
};

/**
 * PLAN-8: calm, collapsible schedule sanity checks drawer (overlaps, uncovered nights, tight transfers). Each check
 * can be dismissed on this device; dismissed ones can be shown again. Renders nothing when there are no warnings.
 */
export function SanityChecks({ tripId, warnings, canEdit, aiConfigured, onJumpToWarning, onAskAiToFix }: Props) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const { dismissed, dismiss, restoreAll } = useDismissedChecks(tripId);

  if (warnings.length === 0) return null;

  const active = warnings.filter((w) => !dismissed.has(w.id));
  const hiddenCount = warnings.length - active.length;
  const restoreButton =
    hiddenCount > 0 ? (
      <button type="button" className={styles.restoreBtn} data-sanity-restore onClick={restoreAll}>
        Show dismissed ({hiddenCount})
      </button>
    ) : null;

  // Every check dismissed: only a quiet way to bring them back.
  if (active.length === 0) {
    return (
      <div className={styles.wrap} data-sanity-checks data-print-hide>
        {restoreButton}
      </div>
    );
  }

  const count = active.length;
  const label = `${count} schedule ${count === 1 ? "check" : "checks"}`;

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
        <span>{label}</span>
        <span className={styles.chevron} aria-hidden="true">
          <ChevronDownIcon />
        </span>
      </button>

      {open ? (
        <div id={panelId} className={styles.panel} role="region" aria-label="Schedule checks" data-sanity-panel>
          <ul className={styles.list}>
            {active.map((w) => (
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
                    className={styles.dismissBtn}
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
          {restoreButton ? <div className={styles.panelFoot}>{restoreButton}</div> : null}
        </div>
      ) : null}
    </div>
  );
}
