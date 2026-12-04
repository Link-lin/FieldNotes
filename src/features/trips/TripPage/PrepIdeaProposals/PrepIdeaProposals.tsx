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

function ProposalCardShell({
  ariaLabel,
  dataAttr,
  heading,
  busy,
  onApply,
  onDismiss,
  opId,
  children,
}: {
  ariaLabel: string;
  dataAttr: Record<string, string>;
  heading: string;
  busy: boolean;
  onApply: () => void;
  onDismiss: () => void;
  opId: string;
  children: React.ReactNode;
}) {
  return (
    <section className={styles.card} role="region" aria-label={ariaLabel} {...dataAttr}>
      <div className={styles.head}>
        <div className={styles.titleRow}>
          <span className={cx("mono", styles.pill)}>Proposed</span>
          <strong className={styles.heading}>{heading}</strong>
        </div>
        <div className={styles.actions}>
          <Button
            variant="fill"
            className={styles.compactBtn}
            disabled={busy}
            onClick={onApply}
            data-proposed-apply={opId}
          >
            <CheckIcon />
            Apply
          </Button>
          <Button
            variant="quiet"
            className={cx(styles.compactBtn, styles.quietRaised)}
            disabled={busy}
            onClick={onDismiss}
            data-proposed-dismiss={opId}
          >
            Dismiss
          </Button>
        </div>
      </div>
      {children}
    </section>
  );
}

/** PREP-3, IDEA-2: Staged AI proposal cards for checklist items, brainstormed ideas, and idea promotions. */
export function PrepIdeaProposals({
  trip,
  checklistOps,
  ideaOps,
  promoteIdeaOps,
  busy,
  onApply,
  onDismiss,
}: {
  trip: TripDetailDTO["trip"];
  checklistOps: ProposedChecklistAddition[];
  ideaOps: ProposedIdeasAddition[];
  promoteIdeaOps: ProposedIdeaPromotion[];
  busy: boolean;
  onApply: (proposalId: string, opId: string) => void;
  onDismiss: (proposalId: string, opId: string) => void;
}) {
  if (checklistOps.length === 0 && ideaOps.length === 0 && promoteIdeaOps.length === 0) return null;

  return (
    <div className={styles.stack} data-prep-idea-proposals>
      {checklistOps.map(({ proposalId, op }) => (
        <ProposalCardShell
          key={op.opId}
          ariaLabel={`Proposed checklist items (${op.items.length})`}
          dataAttr={{ "data-proposed-checklist": op.opId }}
          heading={`Add ${plural(op.items.length, "packing item")} to Prep`}
          busy={busy}
          opId={op.opId}
          onApply={() => onApply(proposalId, op.opId)}
          onDismiss={() => onDismiss(proposalId, op.opId)}
        >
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
        </ProposalCardShell>
      ))}

      {ideaOps.map(({ proposalId, op }) => (
        <ProposalCardShell
          key={op.opId}
          ariaLabel={`Proposed ideas (${op.items.length})`}
          dataAttr={{ "data-proposed-ideas": op.opId }}
          heading={`Save ${plural(op.items.length, "idea")} to Ideas`}
          busy={busy}
          opId={op.opId}
          onApply={() => onApply(proposalId, op.opId)}
          onDismiss={() => onDismiss(proposalId, op.opId)}
        >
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
        </ProposalCardShell>
      ))}

      {promoteIdeaOps.map(({ proposalId, op }) => {
        const whenParts = [
          op.localDate
            ? isOutside(trip, op.localDate)
              ? fmtDay(op.localDate)
              : `Day ${dayNumber(trip, op.localDate)} · ${fmtDay(op.localDate)}`
            : "Undated",
          op.localTime,
          op.durationMinutes ? `${op.durationMinutes} min` : null,
        ].filter(Boolean);
        return (
          <ProposalCardShell
            key={op.opId}
            ariaLabel={`Proposed promotion for ${op.ideaTitle}`}
            dataAttr={{ "data-proposed-promote": op.opId }}
            heading="Promote idea to itinerary"
            busy={busy}
            opId={op.opId}
            onApply={() => onApply(proposalId, op.opId)}
            onDismiss={() => onDismiss(proposalId, op.opId)}
          >
            <div className={styles.promoteBody}>
              <span className={styles.itemTitle}>{op.ideaTitle}</span>
              <div className={styles.promoteTags}>
                <Tag tone="soft">{whenParts.join(" · ")}</Tag>
                {op.bookingStatus === "needs_booking" ? <Tag tone="need">Needs booking</Tag> : null}
              </div>
            </div>
          </ProposalCardShell>
        );
      })}
    </div>
  );
}
