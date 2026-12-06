"use client";

import { Button } from "@/components/ui/Button/Button";
import { WarnIcon } from "@/components/ui/Icon/icons";
import { cx } from "@/lib/cx";
import type { ProposalOverviewGroup, ProposalOverviewItem } from "../../proposal-view";
import styles from "./ProposalOverview.module.css";

/**
 * CHAT-11: Expandable grouped proposal overview drawer inside ProposalBar.
 * Organizes pending AI operations by Trip details, chronological Day, Undated, Ideas, and Prep,
 * offering one-click jump pills and atomic per-group batch Apply / Dismiss actions.
 */
export function ProposalOverview({
  id,
  groups,
  busy,
  stagedOpIds,
  blockedOpIds,
  onJump,
  onApplyItem,
  onDismissItem,
  onApplyGroup,
  onDismissGroup,
}: {
  id: string;
  groups: readonly ProposalOverviewGroup[];
  busy: boolean;
  stagedOpIds?: ReadonlySet<string>;
  blockedOpIds?: ReadonlySet<string>;
  onJump: (item: ProposalOverviewItem) => void;
  onApplyItem?: (item: ProposalOverviewItem) => void;
  onDismissItem?: (item: ProposalOverviewItem) => void;
  onApplyGroup: (group: ProposalOverviewGroup) => void;
  onDismissGroup: (group: ProposalOverviewGroup) => void;
}) {
  if (groups.length === 0) return null;

  return (
    <div id={id} className={styles.drawer} role="region" aria-label="Grouped proposed changes" data-proposal-overview>
      <ul className={styles.list}>
        {groups.map((group) => (
          <li key={group.id} className={styles.group} data-proposal-group={group.id}>
            <div className={styles.groupHead}>
              <div className={styles.groupMeta}>
                <strong className={styles.groupTitle}>{group.title}</strong>
                {group.subtitle ? <span className={cx("mono", styles.groupSub)}>{group.subtitle}</span> : null}
                {group.hasDestructive ? (
                  <span className={cx("mono", styles.warnBadge)}>
                    <WarnIcon />
                    Includes removal
                  </span>
                ) : null}
              </div>
              <div className={styles.groupActions}>
                {group.applicableItems.length > 0 ? (
                  <Button
                    variant="outline"
                    disabled={busy || group.applicableItems.every((item) => Boolean(blockedOpIds?.has(item.opId)))}
                    onClick={() => onApplyGroup(group)}
                    data-proposal-group-apply={group.id}
                  >
                    Apply {group.shortLabel}
                  </Button>
                ) : (
                  <span className={cx("mono", styles.ownerOnlyBadge)}>Owner only</span>
                )}
                <Button
                  variant="quiet"
                  disabled={busy}
                  onClick={() => onDismissGroup(group)}
                  data-proposal-group-dismiss={group.id}
                >
                  Dismiss
                </Button>
              </div>
            </div>
            <div className={styles.chips}>
              {group.items.map((item) => {
                const isEdited = Boolean(stagedOpIds?.has(item.opId));
                const isOwnerLocked = item.ownerOnly && group.applicableItems.length === 0;
                const isBlocked = Boolean(blockedOpIds?.has(item.opId));
                return (
                  <div key={`${item.proposalId}:${item.opId}`} className={styles.itemRow}>
                    {isOwnerLocked ? (
                      <span className={styles.chipStatic} data-proposal-owner-only={item.opId}>
                        <span className={cx("mono", styles.chipBadge)}>{item.badge}</span>
                        <span className={styles.chipLabel}>{item.label}</span>
                        {isEdited ? (
                          <span className={cx("mono", styles.editedBadge)} data-overview-edited={item.opId}>
                            Edited
                          </span>
                        ) : null}
                      </span>
                    ) : (
                      <button
                        type="button"
                        className={styles.chip}
                        data-destructive={item.destructive ? "true" : undefined}
                        data-proposal-jump={item.opId}
                        onClick={() => onJump(item)}
                      >
                        <span className={cx("mono", styles.chipBadge)}>{item.badge}</span>
                        <span className={styles.chipLabel}>{item.label}</span>
                        {isEdited ? (
                          <span className={cx("mono", styles.editedBadge)} data-overview-edited={item.opId}>
                            Edited
                          </span>
                        ) : null}
                      </button>
                    )}
                    {onApplyItem && onDismissItem ? (
                      <div className={styles.itemActions}>
                        {!isOwnerLocked ? (
                          <Button
                            variant="outline"
                            className={styles.itemActionBtn}
                            disabled={busy || isBlocked}
                            onClick={() => onApplyItem(item)}
                            aria-label={`Apply ${item.label}`}
                            data-overview-apply={item.opId}
                          >
                            Apply
                          </Button>
                        ) : null}
                        <Button
                          variant="quiet"
                          className={styles.itemActionBtn}
                          disabled={busy}
                          onClick={() => onDismissItem(item)}
                          aria-label={`Dismiss ${item.label}`}
                          data-overview-dismiss={item.opId}
                        >
                          Dismiss
                        </Button>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
