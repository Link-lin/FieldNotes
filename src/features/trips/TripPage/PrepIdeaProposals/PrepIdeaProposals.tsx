"use client";

import type { TripDetailDTO } from "@/shared/dto";
import { formatMoney } from "@/shared/money";
import { Button } from "@/components/ui/Button/Button";
import { CheckIcon, PinIcon } from "@/components/ui/Icon/icons";
import { Tag } from "@/components/ui/Tag/Tag";
import { cx } from "@/lib/cx";
import { CHECKLIST_CATEGORY_LABEL, fmtDay, plural, TYPE_LABEL } from "@/lib/format";
import { dayNumber, isOutside } from "../../trip-days";
import type { ProposedChecklistAddition, ProposedIdeaPromotion, ProposedIdeasAddition } from "../proposal-view";
import styles from "./PrepIdeaProposals.module.css";

type Props = {
  trip: TripDetailDTO["trip"];
  checklistOps: ProposedChecklistAddition[];
  ideaOps: ProposedIdeasAddition[];
  promoteIdeaOps: ProposedIdeaPromotion[];
  busy: boolean;
  onApply: (proposalId: string, opId: string) => void;
  onDismiss: (proposalId: string, opId: string) => void;
};

/**
 * PREP-3, IDEA-2: Staged AI proposal cards for packing checklist additions, brainstormed ideas,
 * and idea promotions. Rendered on Itinerary, Ideas, and Prep so staged changes are never missed.
 */
export function PrepIdeaProposals({ trip, checklistOps, ideaOps, promoteIdeaOps, busy, onApply, onDismiss }: Props) {
  if (checklistOps.length === 0 && ideaOps.length === 0 && promoteIdeaOps.length === 0) return null;

  return (
    <div className={styles.stack} data-prep-idea-proposals>
      {checklistOps.map(({ proposalId, op }) => (
        <section
          key={op.opId}
          className={styles.card}
          role="region"
          aria-label={`Proposed checklist items (${op.items.length})`}
          data-proposed-checklist={op.opId}
        >
          <div className={styles.head}>
            <div className={styles.titleRow}>
              <span className={cx("mono", styles.pill)}>Proposed</span>
              <strong className={styles.heading}>Add {plural(op.items.length, "packing item")} to Prep</strong>
            </div>
            <div className={styles.actions}>
              <Button
                variant="fill"
                className={styles.compactBtn}
                disabled={busy}
                onClick={() => onApply(proposalId, op.opId)}
                data-proposed-apply={op.opId}
              >
                <CheckIcon />
                Apply
              </Button>
              <Button
                variant="quiet"
                className={cx(styles.compactBtn, styles.quietRaised)}
                disabled={busy}
                onClick={() => onDismiss(proposalId, op.opId)}
                data-proposed-dismiss={op.opId}
              >
                Dismiss
              </Button>
            </div>
          </div>
          <ul className={styles.checklistList}>
            {op.items.map((item, idx) => (
              <li key={idx} className={styles.checklistItem}>
                <Tag tone="soft">{CHECKLIST_CATEGORY_LABEL[item.category]}</Tag>
                <span className={styles.itemBody}>
                  <span className={styles.itemTitle}>{item.label}</span>
                  {item.note ? <span className={styles.itemSub}> — {item.note}</span> : null}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}

      {ideaOps.map(({ proposalId, op }) => (
        <section
          key={op.opId}
          className={styles.card}
          role="region"
          aria-label={`Proposed ideas (${op.items.length})`}
          data-proposed-ideas={op.opId}
        >
          <div className={styles.head}>
            <div className={styles.titleRow}>
              <span className={cx("mono", styles.pill)}>Proposed</span>
              <strong className={styles.heading}>Save {plural(op.items.length, "idea")} to Ideas</strong>
            </div>
            <div className={styles.actions}>
              <Button
                variant="fill"
                className={styles.compactBtn}
                disabled={busy}
                onClick={() => onApply(proposalId, op.opId)}
                data-proposed-apply={op.opId}
              >
                <CheckIcon />
                Apply
              </Button>
              <Button
                variant="quiet"
                className={cx(styles.compactBtn, styles.quietRaised)}
                disabled={busy}
                onClick={() => onDismiss(proposalId, op.opId)}
                data-proposed-dismiss={op.opId}
              >
                Dismiss
              </Button>
            </div>
          </div>
          <ul className={styles.ideaList}>
            {op.items.map((idea, idx) => (
              <li key={idx} className={styles.ideaRow}>
                <div className={styles.ideaMeta}>
                  <Tag tone="soft">{TYPE_LABEL[idea.type]}</Tag>
                  <strong className={styles.itemTitle}>{idea.title}</strong>
                  {idea.estimatedPrice ? (
                    <Tag tone="price">
                      {formatMoney(idea.estimatedPrice.amount, idea.estimatedPrice.currency)} · est.
                    </Tag>
                  ) : null}
                </div>
                {idea.location ? (
                  <span className={styles.place}>
                    <PinIcon />
                    <span>{idea.location}</span>
                  </span>
                ) : null}
                {idea.notes ? <p className={styles.notes}>{idea.notes}</p> : null}
              </li>
            ))}
          </ul>
        </section>
      ))}

      {promoteIdeaOps.map(({ proposalId, op }) => {
        const whenParts: string[] = [];
        if (op.localDate) {
          whenParts.push(
            isOutside(trip, op.localDate)
              ? fmtDay(op.localDate)
              : `Day ${dayNumber(trip, op.localDate)} · ${fmtDay(op.localDate)}`,
          );
        } else {
          whenParts.push("Undated");
        }
        if (op.localTime) whenParts.push(op.localTime);
        if (op.durationMinutes) whenParts.push(`${op.durationMinutes} min`);
        return (
          <section
            key={op.opId}
            className={styles.card}
            role="region"
            aria-label={`Proposed promotion for ${op.ideaTitle}`}
            data-proposed-promote={op.opId}
          >
            <div className={styles.head}>
              <div className={styles.titleRow}>
                <span className={cx("mono", styles.pill)}>Proposed</span>
                <strong className={styles.heading}>Promote idea to itinerary</strong>
              </div>
              <div className={styles.actions}>
                <Button
                  variant="fill"
                  className={styles.compactBtn}
                  disabled={busy}
                  onClick={() => onApply(proposalId, op.opId)}
                  data-proposed-apply={op.opId}
                >
                  <CheckIcon />
                  Apply
                </Button>
                <Button
                  variant="quiet"
                  className={cx(styles.compactBtn, styles.quietRaised)}
                  disabled={busy}
                  onClick={() => onDismiss(proposalId, op.opId)}
                  data-proposed-dismiss={op.opId}
                >
                  Dismiss
                </Button>
              </div>
            </div>
            <div className={styles.promoteBody}>
              <span className={styles.itemTitle}>{op.ideaTitle}</span>
              <div className={styles.promoteTags}>
                <Tag tone="soft">{whenParts.join(" · ")}</Tag>
                {op.bookingStatus === "needs_booking" ? <Tag tone="need">Needs booking</Tag> : null}
              </div>
            </div>
          </section>
        );
      })}
    </div>
  );
}
