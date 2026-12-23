"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { TripSanityWarning, TripSanityWarningKind } from "@/shared/trip-insights";
import { Button } from "@/components/ui/Button/Button";
import { SparkleIcon, WarnIcon } from "@/components/ui/Icon/icons";
import { NEEDS_CONNECTION } from "@/lib/api";
import { useOnline } from "@/lib/connection";
import { cx } from "@/lib/cx";
import { fmtShort, plural } from "@/lib/format";
import { onQuestion, outbox, useOutbox } from "@/lib/outbox-client";
import { conflictText } from "@/lib/outbox-view";
import { useDismissedChecks } from "./dismissed-checks";
import styles from "./AttentionLine.module.css";

const KIND_LABEL: Record<TripSanityWarningKind, string> = {
  closed: "Opening hours",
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
 * PLAN-8 and CHAT-5: what wants a look, the schedule checks and the unverified AI drafts. `button` says it in a few
 * words at the end of the facts line; `panel` opens below the tabs. A check can be dismissed on this device. Both are
 * null when there is nothing to say.
 */
export function useAttention({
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
  const [asked, setAsked] = useState<{ id: string } | null>(null);

  useEffect(
    () =>
      onQuestion((question) => {
        if (question.tripId !== tripId) return false;
        setOpen(true);
        setAsked({ id: question.id });
        return true;
      }),
    [tripId],
  );
  useEffect(() => {
    if (!asked) return;
    const box = document.querySelector<HTMLElement>(`[data-conflict="${asked.id}"]`);
    box?.scrollIntoView({ block: "center" });
    box?.querySelector("button")?.focus({ preventScroll: true });
  }, [asked]);

  const online = useOnline();
  const conflicts = useOutbox().flatMap((entry) => {
    const said = entry.tripId === tripId ? conflictText(entry) : null;
    return said ? [{ id: entry.id, ...said }] : [];
  });
  // An answered question goes, and the focused button with it: on to the next one, or back to the trip's title.
  const answered = useRef(false);
  useEffect(() => {
    if (!answered.current) return;
    answered.current = false;
    const next = document.querySelector<HTMLElement>("[data-conflict] button") ?? document.getElementById("trip-title");
    next?.focus({ preventScroll: true });
  }, [conflicts.length]);
  const answer = (id: string, use: "server" | "mine") => {
    answered.current = true;
    void outbox.resolve(id, use);
  };
  const checks = warnings.filter((w) => !dismissed.has(w.id));
  const hiddenCount = warnings.length - checks.length;
  const drafts = canEdit ? draftCount : 0;
  const needsYou = conflicts.length
    ? `${plural(conflicts.length, "change")} ${conflicts.length === 1 ? "needs" : "need"} you`
    : "";
  const summary =
    [needsYou, checks.length ? `${checks.length} to check` : "", drafts ? plural(drafts, "AI draft") : ""]
      .filter(Boolean)
      .join(", ") || (hiddenCount ? `${hiddenCount} dismissed` : "");
  if (!summary) return { button: null, panel: null };

  const button = (
    <button
      type="button"
      className={cx("line-target", styles.toggle)}
      data-sanity-toggle
      data-print-hide
      aria-expanded={open}
      aria-controls={open ? panelId : undefined}
      onClick={() => setOpen((v) => !v)}
    >
      <WarnIcon />
      {summary}
    </button>
  );

  const restoreButton =
    hiddenCount > 0 ? (
      <button type="button" className={styles.quiet} data-sanity-restore onClick={restoreAll}>
        Show dismissed ({hiddenCount})
      </button>
    ) : null;

  const panel = open ? (
    <div
      id={panelId}
      className={styles.panel}
      role="region"
      aria-label="To check"
      data-sanity-panel
      data-sanity-checks
      data-print-hide
    >
      {conflicts.map((c) => (
        <div key={c.id} className={styles.drafts} data-conflict={c.id}>
          <p>{c.text}</p>
          <div className={styles.rowActions}>
            <Button onClick={() => answer(c.id, "server")}>{c.keep}</Button>
            {c.use ? (
              <Button
                variant="quiet"
                disabled={!online}
                title={online ? undefined : NEEDS_CONNECTION}
                onClick={() => answer(c.id, "mine")}
              >
                {c.use}
              </Button>
            ) : null}
          </div>
        </div>
      ))}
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
                    disabled={!online}
                    title={online ? undefined : NEEDS_CONNECTION}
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
            <b>{drafts === 1 ? "1 event is an AI draft" : `${drafts} events are AI drafts`}</b> that nobody has checked
            yet. Open one to check it, or mark them all reviewed once the plan looks right. Prices stay estimates until
            you confirm them in each event.
          </p>
          <Button
            data-review-all
            onClick={onReviewAll}
            disabled={reviewing || !online}
            title={online ? undefined : NEEDS_CONNECTION}
          >
            {reviewing ? "Marking…" : drafts === 1 ? "Mark it reviewed" : "Mark all reviewed"}
          </Button>
        </div>
      ) : null}
      {restoreButton ? <div className={styles.panelFoot}>{restoreButton}</div> : null}
    </div>
  ) : null;

  return { button, panel };
}
