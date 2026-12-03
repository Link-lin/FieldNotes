import Link from "next/link";
import type { ActiveNewTripDraftSummaryDTO } from "@/shared/dto";
import { cx } from "@/lib/cx";
import { plural } from "@/lib/format";
import styles from "./DraftResumeCard.module.css";

/**
 * CHAT-10: compact continuity card shown on `/` when the allowlisted owner has an unsaved
 * `/trips/new` draft or a detached draft AI planner run in flight.
 */
export function DraftResumeCard({ draft, className }: { draft: ActiveNewTripDraftSummaryDTO; className?: string }) {
  const heading = draft.title || draft.destination || "Untitled new trip";
  const summaryMeta =
    draft.itemCount > 0 ? `${plural(draft.itemCount, "draft stop")} · Continue planning →` : "Continue in New trip →";

  return (
    <section className={cx(styles.card, className)} aria-label="New trip draft" data-draft-resume-card>
      <div className={styles.top}>
        {draft.aiRunning ? (
          <span className={styles.runningPill} role="status" data-draft-card-running>
            <span className={styles.runningDot} aria-hidden="true" />
            <span>AI planning…</span>
          </span>
        ) : (
          <span className={cx("mono", styles.eyebrow)}>Saved draft</span>
        )}
        {draft.title && draft.destination ? <span className={styles.dest}>{draft.destination}</span> : null}
      </div>

      <h2 className={styles.title}>
        <Link href="/trips/new" className={styles.titleLink} data-draft-resume-link>
          {heading}
        </Link>
      </h2>

      <Link href="/trips/new" className={styles.metaLink}>
        {summaryMeta}
      </Link>
    </section>
  );
}
