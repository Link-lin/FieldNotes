"use client";

import { useId, useState } from "react";
import type { AiChecklistItemInput, AiIdeaInput, ApplyProposalOverride, PromoteIdeaOverride } from "@/shared/ai-chat";
import { CHECKLIST_CATEGORIES, IDEA_TYPES, type TripDetailDTO } from "@/shared/dto";
import { formatMoney, trimAmount } from "@/shared/money";
import { shiftLocalTime } from "@/shared/quick-add";
import { Button } from "@/components/ui/Button/Button";
import { defaultCurrency } from "@/components/ui/CurrencyOptions/CurrencyOptions";
import { Field } from "@/components/ui/Field/Field";
import { CheckIcon, ClockIcon, EditIcon, PinIcon, ResetIcon, SparkleIcon } from "@/components/ui/Icon/icons";
import { MoneyInput } from "@/components/ui/MoneyInput/MoneyInput";
import { Tag } from "@/components/ui/Tag/Tag";
import type { AiChatContext } from "@/features/trips/AiChatPanel/AiChatPanel";
import { cx } from "@/lib/cx";
import { CHECKLIST_CATEGORY_LABEL, fmtDay, plural, TYPE_LABEL } from "@/lib/format";
import { dayNumber, isOutside } from "../../trip-days";
import type { ProposedChecklistAddition, ProposedIdeaPromotion, ProposedIdeasAddition } from "../proposal-view";
import styles from "./PrepIdeaProposals.module.css";

type StageOverride = (opId: string, override: ApplyProposalOverride | null) => void;
type ApplyOp = (proposalId: string, opId: string, override?: ApplyProposalOverride) => void;

function ProposalCardShell({
  ariaLabel,
  dataAttr,
  heading,
  busy,
  applyDisabled = false,
  edited = false,
  onReset,
  onAskAi,
  onApply,
  onDismiss,
  opId,
  children,
}: {
  ariaLabel: string;
  dataAttr: Record<string, string>;
  heading: string;
  busy: boolean;
  applyDisabled?: boolean;
  edited?: boolean;
  onReset?: () => void;
  onAskAi?: () => void;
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
          {edited ? (
            <span className={cx("mono", styles.editedPill)} data-proposed-edited={opId}>
              Edited
            </span>
          ) : null}
          <strong className={styles.heading}>{heading}</strong>
        </div>
        <div className={styles.actions}>
          <Button
            variant="fill"
            className={styles.compactBtn}
            disabled={busy || applyDisabled}
            onClick={onApply}
            data-proposed-apply={opId}
          >
            <CheckIcon />
            Apply
          </Button>
          {onAskAi ? (
            <Button
              variant="quiet"
              className={cx(styles.compactBtn, styles.quietRaised)}
              disabled={busy}
              onClick={onAskAi}
              data-proposed-ask-ai={opId}
            >
              <SparkleIcon />
              Ask AI
            </Button>
          ) : null}
          {edited && onReset ? (
            <Button
              variant="quiet"
              className={cx(styles.compactBtn, styles.quietRaised)}
              disabled={busy}
              onClick={onReset}
              data-proposed-reset={opId}
            >
              <ResetIcon />
              Reset
            </Button>
          ) : null}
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

type ChecklistRowState = AiChecklistItemInput & { checked: boolean; expanded: boolean };

function mergeStagedRows<T, R extends { checked: boolean; expanded: boolean }>(
  originals: readonly T[],
  staged: readonly T[] | undefined,
  toRow: (item: T, checked: boolean) => R,
  isSame: (a: T, b: T) => boolean,
): R[] {
  if (!staged) return originals.map((item) => toRow(item, true));
  if (staged.length === originals.length) return staged.map((item) => toRow(item, true));
  const usedOrig = new Set<number>();
  const matchedOrigToStaged = new Map<number, T>();
  const unmatchedStaged: T[] = [];
  for (const s of staged) {
    const idx = originals.findIndex((o, i) => !usedOrig.has(i) && isSame(o, s));
    if (idx !== -1) {
      usedOrig.add(idx);
      matchedOrigToStaged.set(idx, s);
    } else {
      unmatchedStaged.push(s);
    }
  }
  const rows: R[] = originals.map((orig, i) => {
    const matched = matchedOrigToStaged.get(i);
    if (matched) return toRow(matched, true);
    if (unmatchedStaged.length > 0) return toRow(unmatchedStaged.shift()!, true);
    return toRow(orig, false);
  });
  for (const extra of unmatchedStaged) rows.push(toRow(extra, true));
  return rows;
}

function ChecklistProposalCard({
  proposalId,
  op,
  busy,
  stagedOverride,
  onStageOverride,
  onBlockedChange,
  onAskAi,
  onApply,
  onDismiss,
}: {
  proposalId: string;
  op: ProposedChecklistAddition["op"];
  busy: boolean;
  stagedOverride?: ApplyProposalOverride;
  onStageOverride?: StageOverride;
  onBlockedChange?: (opId: string, blocked: boolean) => void;
  onAskAi?: (ctx: AiChatContext) => void;
  onApply: ApplyOp;
  onDismiss: (proposalId: string, opId: string) => void;
}) {
  const toOriginalRows = (): ChecklistRowState[] =>
    op.items.map((item) => ({ ...item, checked: true, expanded: false }));

  const toInitialRows = (): ChecklistRowState[] =>
    mergeStagedRows(
      op.items,
      stagedOverride?.checklistItems,
      (item, checked) => ({ ...item, checked, expanded: false }),
      (a, b) => a.category === b.category && a.label === b.label && (a.note ?? null) === (b.note ?? null),
    );

  const [prevOp, setPrevOp] = useState(op);
  const [rows, setRows] = useState<ChecklistRowState[]>(toInitialRows);
  if (op !== prevOp) {
    setPrevOp(op);
    setRows(toInitialRows());
  }

  const sameAsOriginal = (nextRows: ChecklistRowState[]) =>
    nextRows.length === op.items.length &&
    nextRows.every((r, i) => {
      const orig = op.items[i]!;
      return (
        r.checked && r.category === orig.category && r.label === orig.label && (r.note ?? null) === (orig.note ?? null)
      );
    });

  const commitRows = (nextRows: ChecklistRowState[]) => {
    setRows(nextRows);
    const checkedRows = nextRows.filter((r) => r.checked);
    const hasBlank = checkedRows.some((r) => !r.label.trim());
    const blocked = checkedRows.length === 0 || hasBlank;
    onBlockedChange?.(op.opId, blocked);
    if (!onStageOverride) return;
    if (blocked || sameAsOriginal(nextRows)) {
      onStageOverride(op.opId, null);
      return;
    }
    onStageOverride(op.opId, {
      checklistItems: checkedRows.map(({ category, label, note }) => ({
        category,
        label: label.trim(),
        note: note?.trim() ? note.trim() : null,
      })),
    });
  };

  const checkedCount = rows.filter((r) => r.checked).length;
  const hasBlank = rows.some((r) => r.checked && !r.label.trim());
  const isEdited = Boolean(stagedOverride?.checklistItems) || !sameAsOriginal(rows);

  return (
    <ProposalCardShell
      ariaLabel={`Proposed checklist items (${checkedCount})`}
      dataAttr={{ "data-proposed-checklist": op.opId }}
      heading={`Add ${plural(checkedCount, "packing item")} to Prep`}
      busy={busy}
      applyDisabled={checkedCount === 0 || hasBlank}
      edited={isEdited}
      opId={op.opId}
      onReset={() => commitRows(toOriginalRows())}
      onAskAi={
        onAskAi
          ? () => onAskAi({ kind: "proposal", proposalId, opId: op.opId, label: "Proposed packing items" })
          : undefined
      }
      onApply={() => onApply(proposalId, op.opId, stagedOverride)}
      onDismiss={() => onDismiss(proposalId, op.opId)}
    >
      <ul className={styles.checklistList}>
        {rows.map((row, idx) => (
          <li key={idx} className={cx(styles.checklistItem, !row.checked && styles.rowUnchecked)}>
            <div className={styles.rowMain}>
              <label className={styles.checkWrap}>
                <input
                  type="checkbox"
                  checked={row.checked}
                  disabled={busy}
                  aria-label={`Include ${row.label || `item ${idx + 1}`}`}
                  data-checklist-check={`${op.opId}:${idx}`}
                  onChange={(e) =>
                    commitRows(rows.map((r, i) => (i === idx ? { ...r, checked: e.target.checked } : r)))
                  }
                />
              </label>
              <Tag tone="soft">{CHECKLIST_CATEGORY_LABEL[row.category]}</Tag>
              <input
                type="text"
                className={styles.inlineInput}
                value={row.label}
                maxLength={200}
                disabled={busy || !row.checked}
                aria-label={`Checklist item ${idx + 1} label`}
                data-checklist-label={`${op.opId}:${idx}`}
                onChange={(e) => commitRows(rows.map((r, i) => (i === idx ? { ...r, label: e.target.value } : r)))}
              />
              {row.note && !row.expanded ? <span className={styles.itemSub}> — {row.note}</span> : null}
              <Button
                type="button"
                variant="quiet"
                className={styles.compactBtn}
                disabled={busy}
                aria-expanded={row.expanded}
                aria-label={`Edit details for ${row.label || `item ${idx + 1}`}`}
                onClick={() => setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, expanded: !r.expanded } : r)))}
              >
                <EditIcon />
              </Button>
            </div>
            {row.expanded ? (
              <div className={styles.rowDetails}>
                <div className={styles.detailsGrid}>
                  <Field label="Category" htmlFor={`${op.opId}-chk-cat-${idx}`}>
                    <select
                      id={`${op.opId}-chk-cat-${idx}`}
                      value={row.category}
                      disabled={busy}
                      onChange={(e) =>
                        commitRows(
                          rows.map((r, i) =>
                            i === idx ? { ...r, category: e.target.value as AiChecklistItemInput["category"] } : r,
                          ),
                        )
                      }
                    >
                      {CHECKLIST_CATEGORIES.map((c) => (
                        <option key={c} value={c}>
                          {CHECKLIST_CATEGORY_LABEL[c]}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Note" htmlFor={`${op.opId}-chk-note-${idx}`}>
                    <input
                      id={`${op.opId}-chk-note-${idx}`}
                      value={row.note ?? ""}
                      maxLength={500}
                      disabled={busy}
                      placeholder="Optional note"
                      onChange={(e) =>
                        commitRows(rows.map((r, i) => (i === idx ? { ...r, note: e.target.value || null } : r)))
                      }
                    />
                  </Field>
                </div>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      {checkedCount === 0 ? (
        <p className={styles.emptyHint} role="status">
          Select at least one item to apply, or dismiss.
        </p>
      ) : hasBlank ? (
        <p className={styles.emptyHint} role="status">
          Every selected item needs a label.
        </p>
      ) : null}
    </ProposalCardShell>
  );
}

type IdeaRowState = AiIdeaInput & { checked: boolean; expanded: boolean; priceAmt: string; priceCurr: string };

function IdeasProposalCard({
  proposalId,
  op,
  busy,
  recentCurrencies,
  defaultCurrencyCode,
  stagedOverride,
  onStageOverride,
  onBlockedChange,
  onAskAi,
  onApply,
  onDismiss,
}: {
  proposalId: string;
  op: ProposedIdeasAddition["op"];
  busy: boolean;
  recentCurrencies: string[];
  defaultCurrencyCode: string;
  stagedOverride?: ApplyProposalOverride;
  onStageOverride?: StageOverride;
  onBlockedChange?: (opId: string, blocked: boolean) => void;
  onAskAi?: (ctx: AiChatContext) => void;
  onApply: ApplyOp;
  onDismiss: (proposalId: string, opId: string) => void;
}) {
  const toIdeaRow = (idea: AiIdeaInput, checked: boolean): IdeaRowState => ({
    ...idea,
    checked,
    expanded: false,
    priceAmt: idea.estimatedPrice ? trimAmount(idea.estimatedPrice.amount) : "",
    priceCurr: idea.estimatedPrice?.currency ?? defaultCurrencyCode,
  });

  const toOriginalRows = (): IdeaRowState[] => op.items.map((idea) => toIdeaRow(idea, true));

  const toInitialRows = (): IdeaRowState[] =>
    mergeStagedRows(
      op.items,
      stagedOverride?.ideas,
      toIdeaRow,
      (a, b) =>
        a.type === b.type &&
        a.title === b.title &&
        (a.location ?? null) === (b.location ?? null) &&
        (a.notes ?? null) === (b.notes ?? null) &&
        (a.estimatedPrice ? trimAmount(a.estimatedPrice.amount) : "") ===
          (b.estimatedPrice ? trimAmount(b.estimatedPrice.amount) : "") &&
        (a.estimatedPrice?.currency ?? defaultCurrencyCode) === (b.estimatedPrice?.currency ?? defaultCurrencyCode),
    );

  const [prevOp, setPrevOp] = useState(op);
  const [rows, setRows] = useState<IdeaRowState[]>(toInitialRows);
  if (op !== prevOp) {
    setPrevOp(op);
    setRows(toInitialRows());
  }

  const sameAsOriginal = (nextRows: IdeaRowState[]) =>
    nextRows.length === op.items.length &&
    nextRows.every((r, i) => {
      const orig = op.items[i]!;
      const origAmt = orig.estimatedPrice ? trimAmount(orig.estimatedPrice.amount) : "";
      const origCurr = orig.estimatedPrice?.currency ?? defaultCurrencyCode;
      return (
        r.checked &&
        r.type === orig.type &&
        r.title === orig.title &&
        (r.location ?? null) === (orig.location ?? null) &&
        (r.notes ?? null) === (orig.notes ?? null) &&
        r.priceAmt.trim() === origAmt &&
        (r.priceAmt.trim() ? r.priceCurr === origCurr : true)
      );
    });

  const commitRows = (nextRows: IdeaRowState[]) => {
    setRows(nextRows);
    const checkedRows = nextRows.filter((r) => r.checked);
    const hasBlank = checkedRows.some((r) => !r.title.trim());
    const badPrice = checkedRows.some(
      (r) => r.priceAmt.trim() && !/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(r.priceAmt.trim()),
    );
    const blocked = checkedRows.length === 0 || hasBlank || badPrice;
    onBlockedChange?.(op.opId, blocked);
    if (!onStageOverride) return;
    if (blocked || sameAsOriginal(nextRows)) {
      onStageOverride(op.opId, null);
      return;
    }
    onStageOverride(op.opId, {
      ideas: checkedRows.map((r) => ({
        type: r.type,
        title: r.title.trim(),
        location: r.location?.trim() ? r.location.trim() : null,
        notes: r.notes?.trim() ? r.notes.trim() : null,
        estimatedPrice: r.priceAmt.trim() ? { amount: r.priceAmt.trim(), currency: r.priceCurr } : null,
      })),
    });
  };

  const checkedCount = rows.filter((r) => r.checked).length;
  const hasBlank = rows.some((r) => r.checked && !r.title.trim());
  const badPrice = rows.some(
    (r) => r.checked && r.priceAmt.trim() && !/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(r.priceAmt.trim()),
  );
  const isEdited = Boolean(stagedOverride?.ideas) || !sameAsOriginal(rows);

  return (
    <ProposalCardShell
      ariaLabel={`Proposed ideas (${checkedCount})`}
      dataAttr={{ "data-proposed-ideas": op.opId }}
      heading={`Save ${plural(checkedCount, "idea")} to Ideas`}
      busy={busy}
      applyDisabled={checkedCount === 0 || hasBlank || badPrice}
      edited={isEdited}
      opId={op.opId}
      onReset={() => commitRows(toOriginalRows())}
      onAskAi={
        onAskAi ? () => onAskAi({ kind: "proposal", proposalId, opId: op.opId, label: "Proposed ideas" }) : undefined
      }
      onApply={() => onApply(proposalId, op.opId, stagedOverride)}
      onDismiss={() => onDismiss(proposalId, op.opId)}
    >
      <ul className={styles.ideaList}>
        {rows.map((idea, idx) => (
          <li key={idx} className={cx(styles.ideaRow, !idea.checked && styles.rowUnchecked)}>
            <div className={styles.ideaMeta}>
              <label className={styles.checkWrap}>
                <input
                  type="checkbox"
                  checked={idea.checked}
                  disabled={busy}
                  aria-label={`Include ${idea.title || `idea ${idx + 1}`}`}
                  data-idea-check={`${op.opId}:${idx}`}
                  onChange={(e) =>
                    commitRows(rows.map((r, i) => (i === idx ? { ...r, checked: e.target.checked } : r)))
                  }
                />
              </label>
              <Tag tone="soft">{TYPE_LABEL[idea.type]}</Tag>
              <input
                type="text"
                className={styles.inlineInput}
                value={idea.title}
                maxLength={200}
                disabled={busy || !idea.checked}
                aria-label={`Idea ${idx + 1} title`}
                data-idea-title={`${op.opId}:${idx}`}
                onChange={(e) => commitRows(rows.map((r, i) => (i === idx ? { ...r, title: e.target.value } : r)))}
              />
              {idea.priceAmt.trim() && !badPrice ? (
                <Tag tone="price">{formatMoney(idea.priceAmt.trim(), idea.priceCurr)} · est.</Tag>
              ) : null}
              <Button
                type="button"
                variant="quiet"
                className={styles.compactBtn}
                disabled={busy}
                aria-expanded={idea.expanded}
                aria-label={`Edit details for ${idea.title || `idea ${idx + 1}`}`}
                onClick={() => setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, expanded: !r.expanded } : r)))}
              >
                <EditIcon />
              </Button>
            </div>
            {!idea.expanded && idea.location ? (
              <span className={styles.place}>
                <PinIcon />
                <span>{idea.location}</span>
              </span>
            ) : null}
            {!idea.expanded && idea.notes ? <p className={styles.notes}>{idea.notes}</p> : null}
            {idea.expanded ? (
              <div className={styles.rowDetails}>
                <div className={styles.detailsGrid}>
                  <Field label="Category" htmlFor={`${op.opId}-idea-type-${idx}`}>
                    <select
                      id={`${op.opId}-idea-type-${idx}`}
                      value={idea.type}
                      disabled={busy}
                      onChange={(e) =>
                        commitRows(
                          rows.map((r, i) => (i === idx ? { ...r, type: e.target.value as AiIdeaInput["type"] } : r)),
                        )
                      }
                    >
                      {IDEA_TYPES.map((t) => (
                        <option key={t} value={t}>
                          {TYPE_LABEL[t]}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Place" htmlFor={`${op.opId}-idea-loc-${idx}`}>
                    <input
                      id={`${op.opId}-idea-loc-${idx}`}
                      value={idea.location ?? ""}
                      maxLength={500}
                      disabled={busy}
                      placeholder="Neighborhood or address"
                      onChange={(e) =>
                        commitRows(rows.map((r, i) => (i === idx ? { ...r, location: e.target.value || null } : r)))
                      }
                    />
                  </Field>
                </div>
                <Field label="Estimated price" htmlFor={`${op.opId}-idea-price-${idx}`}>
                  <MoneyInput
                    amountId={`${op.opId}-idea-price-${idx}`}
                    currencyId={`${op.opId}-idea-curr-${idx}`}
                    amount={idea.priceAmt}
                    currency={idea.priceCurr}
                    onAmount={(v) => commitRows(rows.map((r, i) => (i === idx ? { ...r, priceAmt: v } : r)))}
                    onCurrency={(v) => commitRows(rows.map((r, i) => (i === idx ? { ...r, priceCurr: v } : r)))}
                    recent={recentCurrencies}
                    currencyLabel="Estimated price currency"
                    placeholder="0"
                  />
                </Field>
                <Field label="Notes" htmlFor={`${op.opId}-idea-notes-${idx}`}>
                  <textarea
                    id={`${op.opId}-idea-notes-${idx}`}
                    rows={2}
                    maxLength={5000}
                    disabled={busy}
                    value={idea.notes ?? ""}
                    onChange={(e) =>
                      commitRows(rows.map((r, i) => (i === idx ? { ...r, notes: e.target.value || null } : r)))
                    }
                  />
                </Field>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      {checkedCount === 0 ? (
        <p className={styles.emptyHint} role="status">
          Select at least one idea to apply, or dismiss.
        </p>
      ) : hasBlank ? (
        <p className={styles.emptyHint} role="status">
          Every selected idea needs a title.
        </p>
      ) : badPrice ? (
        <p className={styles.emptyHint} role="status">
          Use nonnegative amounts with up to 2 decimal places.
        </p>
      ) : null}
    </ProposalCardShell>
  );
}

function PromoteIdeaCard({
  trip,
  proposalId,
  op,
  busy,
  stagedOverride,
  onStageOverride,
  onAskAi,
  onApply,
  onDismiss,
}: {
  trip: TripDetailDTO["trip"];
  proposalId: string;
  op: ProposedIdeaPromotion["op"];
  busy: boolean;
  stagedOverride?: ApplyProposalOverride;
  onStageOverride?: StageOverride;
  onAskAi?: (ctx: AiChatContext) => void;
  onApply: ApplyOp;
  onDismiss: (proposalId: string, opId: string) => void;
}) {
  const idPrefix = useId();
  const [tweaking, setTweaking] = useState(false);
  const ov = stagedOverride?.promoteIdea;
  const effDate = ov?.localDate !== undefined ? ov.localDate : op.localDate;
  const effTime = effDate === null ? null : ov?.localTime !== undefined ? ov.localTime : op.localTime;
  const effDuration = ov?.durationMinutes !== undefined ? ov.durationMinutes : op.durationMinutes;
  const effBooking = ov?.bookingStatus ?? op.bookingStatus;

  const [dateDraft, setDateDraft] = useState(effDate ?? "");
  const [timeDraft, setTimeDraft] = useState(effTime ?? "");
  const [durDraft, setDurDraft] = useState(effDuration ? String(effDuration) : "");
  const [bookingDraft, setBookingDraft] = useState<"not_required" | "needs_booking">(effBooking);
  const [tweakError, setTweakError] = useState<string | null>(null);

  const openTweak = () => {
    setDateDraft(effDate ?? "");
    setTimeDraft(effTime ?? "");
    setDurDraft(effDuration ? String(effDuration) : "");
    setBookingDraft(effBooking);
    setTweakError(null);
    setTweaking(true);
  };

  const saveTweak = (e: React.FormEvent) => {
    e.preventDefault();
    setTweakError(null);
    const nextDate = dateDraft.trim() || null;
    const nextTime = timeDraft.trim() || null;
    if (nextTime && !nextDate) {
      setTweakError("A time needs a date.");
      return;
    }
    let nextDur: number | null = null;
    if (durDraft.trim()) {
      const n = Number(durDraft.trim());
      if (!Number.isInteger(n) || n < 1 || n > 20160) {
        setTweakError("Duration must be a whole number between 1 and 20160 minutes.");
        return;
      }
      nextDur = n;
    }
    const unchanged =
      nextDate === op.localDate &&
      nextTime === op.localTime &&
      nextDur === op.durationMinutes &&
      bookingDraft === op.bookingStatus;
    if (unchanged) {
      onStageOverride?.(op.opId, null);
    } else {
      const nextOv: PromoteIdeaOverride = {
        localDate: nextDate,
        localTime: nextTime,
        durationMinutes: nextDur,
        bookingStatus: bookingDraft,
      };
      onStageOverride?.(op.opId, { promoteIdea: nextOv });
    }
    setTweaking(false);
  };

  const whenParts = [
    effDate
      ? isOutside(trip, effDate)
        ? fmtDay(effDate)
        : `Day ${dayNumber(trip, effDate)} · ${fmtDay(effDate)}`
      : "Undated",
    effTime,
    effDuration ? `${effDuration} min` : null,
  ].filter(Boolean);
  const isEdited = Boolean(stagedOverride?.promoteIdea);

  return (
    <ProposalCardShell
      ariaLabel={`Proposed promotion for ${op.ideaTitle}`}
      dataAttr={{ "data-proposed-promote": op.opId }}
      heading="Promote idea to itinerary"
      busy={busy}
      edited={isEdited}
      opId={op.opId}
      onReset={() => onStageOverride?.(op.opId, null)}
      onAskAi={
        onAskAi ? () => onAskAi({ kind: "proposal", proposalId, opId: op.opId, label: op.ideaTitle }) : undefined
      }
      onApply={() => onApply(proposalId, op.opId, stagedOverride)}
      onDismiss={() => onDismiss(proposalId, op.opId)}
    >
      <div className={styles.promoteBody}>
        <span className={styles.itemTitle}>{op.ideaTitle}</span>
        <div className={styles.promoteTags}>
          <Tag tone="soft">{whenParts.join(" · ")}</Tag>
          {effBooking === "needs_booking" ? <Tag tone="need">Needs booking</Tag> : null}
          {!tweaking && onStageOverride ? (
            <Button
              type="button"
              variant="quiet"
              className={cx(styles.compactBtn, styles.quietRaised)}
              disabled={busy}
              onClick={openTweak}
              data-promote-tweak-btn={op.opId}
            >
              <ClockIcon />
              Tweak
            </Button>
          ) : null}
        </div>
      </div>

      {tweaking ? (
        <form
          className={styles.promoteTweak}
          data-promote-tweak-form={op.opId}
          onSubmit={saveTweak}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              e.preventDefault();
              setTweaking(false);
            }
          }}
        >
          {tweakError ? (
            <p className={styles.emptyHint} role="alert">
              {tweakError}
            </p>
          ) : null}
          <div className={styles.promoteGrid}>
            <Field label="Date" htmlFor={`${idPrefix}-date`}>
              <input
                id={`${idPrefix}-date`}
                type="date"
                value={dateDraft}
                onChange={(e) => setDateDraft(e.target.value)}
              />
            </Field>
            <Field label="Start time" htmlFor={`${idPrefix}-time`}>
              <div className={styles.timeField}>
                <input
                  id={`${idPrefix}-time`}
                  type="time"
                  value={timeDraft}
                  onChange={(e) => setTimeDraft(e.target.value)}
                />
                <Button
                  type="button"
                  variant="outline"
                  className={styles.nudgeBtn}
                  disabled={!timeDraft || !shiftLocalTime(timeDraft, -30)}
                  onClick={() => {
                    const next = timeDraft ? shiftLocalTime(timeDraft, -30) : null;
                    if (next) setTimeDraft(next);
                  }}
                >
                  −30m
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className={styles.nudgeBtn}
                  disabled={!timeDraft || !shiftLocalTime(timeDraft, 30)}
                  onClick={() => {
                    const next = timeDraft ? shiftLocalTime(timeDraft, 30) : null;
                    if (next) setTimeDraft(next);
                  }}
                >
                  +30m
                </Button>
              </div>
            </Field>
            <Field label="Duration (min)" htmlFor={`${idPrefix}-dur`}>
              <input
                id={`${idPrefix}-dur`}
                type="number"
                min={1}
                max={20160}
                step={5}
                value={durDraft}
                onChange={(e) => setDurDraft(e.target.value)}
                placeholder="90"
              />
            </Field>
            <Field label="Booking" htmlFor={`${idPrefix}-book`}>
              <select
                id={`${idPrefix}-book`}
                value={bookingDraft}
                onChange={(e) => setBookingDraft(e.target.value as "not_required" | "needs_booking")}
              >
                <option value="not_required">Not required</option>
                <option value="needs_booking">Needs booking</option>
              </select>
            </Field>
          </div>
          <div className={styles.actions}>
            <Button type="button" variant="quiet" onClick={() => setTweaking(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="fill" data-promote-save-tweak={op.opId}>
              <CheckIcon />
              Save tweak
            </Button>
          </div>
        </form>
      ) : null}
    </ProposalCardShell>
  );
}

/** PREP-3, IDEA-2: Staged AI proposal cards for checklist items, brainstormed ideas, and idea promotions. */
export function PrepIdeaProposals({
  trip,
  checklistOps,
  ideaOps,
  promoteIdeaOps,
  busy,
  recentCurrencies = [],
  defaultCurrencyCode,
  stagedEdits = {},
  onStageOverride,
  onBlockedChange,
  onAskAi,
  onApply,
  onDismiss,
}: {
  trip: TripDetailDTO["trip"];
  checklistOps: ProposedChecklistAddition[];
  ideaOps: ProposedIdeasAddition[];
  promoteIdeaOps: ProposedIdeaPromotion[];
  busy: boolean;
  recentCurrencies?: string[];
  defaultCurrencyCode?: string;
  stagedEdits?: Readonly<Record<string, ApplyProposalOverride>>;
  onStageOverride?: StageOverride;
  onBlockedChange?: (opId: string, blocked: boolean) => void;
  onAskAi?: (ctx: AiChatContext) => void;
  onApply: ApplyOp;
  onDismiss: (proposalId: string, opId: string) => void;
}) {
  if (checklistOps.length === 0 && ideaOps.length === 0 && promoteIdeaOps.length === 0) return null;
  const fallbackCurr = defaultCurrencyCode ?? defaultCurrency(recentCurrencies);

  return (
    <div className={styles.stack} data-prep-idea-proposals>
      {checklistOps.map(({ proposalId, op }) => (
        <ChecklistProposalCard
          key={op.opId}
          proposalId={proposalId}
          op={op}
          busy={busy}
          stagedOverride={stagedEdits[op.opId]}
          onStageOverride={onStageOverride}
          onBlockedChange={onBlockedChange}
          onAskAi={onAskAi}
          onApply={onApply}
          onDismiss={onDismiss}
        />
      ))}

      {ideaOps.map(({ proposalId, op }) => (
        <IdeasProposalCard
          key={op.opId}
          proposalId={proposalId}
          op={op}
          busy={busy}
          recentCurrencies={recentCurrencies}
          defaultCurrencyCode={fallbackCurr}
          stagedOverride={stagedEdits[op.opId]}
          onStageOverride={onStageOverride}
          onBlockedChange={onBlockedChange}
          onAskAi={onAskAi}
          onApply={onApply}
          onDismiss={onDismiss}
        />
      ))}

      {promoteIdeaOps.map(({ proposalId, op }) => (
        <PromoteIdeaCard
          key={op.opId}
          trip={trip}
          proposalId={proposalId}
          op={op}
          busy={busy}
          stagedOverride={stagedEdits[op.opId]}
          onStageOverride={onStageOverride}
          onAskAi={onAskAi}
          onApply={onApply}
          onDismiss={onDismiss}
        />
      ))}
    </div>
  );
}
