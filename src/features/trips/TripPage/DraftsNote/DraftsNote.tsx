import { Banner } from "@/components/ui/Banner/Banner";
import { Button } from "@/components/ui/Button/Button";
import styles from "./DraftsNote.module.css";

/** CHAT-5: how many of the trip's events are still unverified AI drafts, with one action to mark them all reviewed. */
export function DraftsNote({
  count,
  busy,
  compact = false,
  onReviewAll,
}: {
  count: number;
  busy: boolean;
  /** Compact single-line quiet style when pending AI proposals command visual priority. */
  compact?: boolean;
  onReviewAll: () => void;
}) {
  if (compact) {
    return (
      <div className={styles.compact} role="status" data-drafts-compact="true" data-print-hide>
        <span className={styles.compactText}>
          <strong>{count === 1 ? "1 unverified AI draft" : `${count} unverified AI drafts`}</strong> on this trip
        </span>
        <Button variant="quiet" data-review-all onClick={onReviewAll} disabled={busy}>
          {busy ? "Marking…" : count === 1 ? "Mark reviewed" : "Mark all reviewed"}
        </Button>
      </div>
    );
  }
  return (
    <div data-print-hide>
      <Banner tone="info" className={styles.note}>
        <p>
          <b>{count === 1 ? "1 event is an AI draft" : `${count} events are AI drafts`}</b> that nobody has checked yet.
          Open one to check it, or mark them all reviewed once the plan looks right. Prices stay estimates until you
          confirm them in each event.
        </p>
        <Button data-review-all onClick={onReviewAll} disabled={busy}>
          {busy ? "Marking…" : count === 1 ? "Mark it reviewed" : "Mark all reviewed"}
        </Button>
      </Banner>
    </div>
  );
}
