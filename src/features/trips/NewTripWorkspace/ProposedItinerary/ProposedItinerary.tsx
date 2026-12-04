"use client";

import { useState } from "react";
import type { AiProposedItem, EmailEvidence, UploadEvidence } from "@/shared/ai-chat";
import { formatMoney } from "@/shared/money";
import { daysBetween, isDate } from "@/shared/time";
import { durationText } from "@/shared/trip-insights";
import { Button } from "@/components/ui/Button/Button";
import { ClockIcon, EditIcon, PinIcon, SparkleIcon, TrashIcon } from "@/components/ui/Icon/icons";
import { Tag } from "@/components/ui/Tag/Tag";
import { ProposedItemEditor } from "@/features/trips/ProposedItemEditor/ProposedItemEditor";
import { QuickTweak } from "@/features/trips/ProposedItemEditor/QuickTweak/QuickTweak";
import { cx } from "@/lib/cx";
import { fmtDay, plural, TYPE_LABEL } from "@/lib/format";
import { proposedItemDate, proposedItemTime } from "../../TripPage/proposal-view";
import styles from "./ProposedItinerary.module.css";

export type DraftItemEntry = {
  opId: string;
  item: AiProposedItem;
  emailEvidence?: EmailEvidence;
  uploadEvidence?: UploadEvidence;
};

function itemTimingLabel(item: AiProposedItem): string | null {
  if (item.type === "flight") {
    const [dep, arr] = [item.departure.airportCode, item.arrival.airportCode];
    const parts = [
      dep && arr ? `${dep} → ${arr}` : dep || arr || null,
      item.departure.localDateTime?.slice(11, 16) ?? null,
      [item.airline, item.flightNumber].filter(Boolean).join(" "),
    ].filter(Boolean);
    return parts.length > 0 ? parts.join(" · ") : null;
  }
  const len = durationText(item.type, item.durationMinutes ?? null);
  const parts = [item.localTime, len].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** Day-grouped preview of AI-proposed items on `/trips/new` (CHAT-1, CHAT-4). */
export function ProposedItinerary({
  items,
  startDate,
  endDate,
  recentCurrencies,
  fallbackCurrency,
  onUpdate,
  onRemove,
  onClearAll,
  onAskAi,
}: {
  items: DraftItemEntry[];
  startDate: string;
  endDate: string;
  recentCurrencies: string[];
  fallbackCurrency: string;
  onUpdate: (opId: string, item: AiProposedItem) => void;
  onRemove: (opId: string) => void;
  onClearAll: () => void;
  onAskAi?: (opId: string, item: AiProposedItem) => void;
}) {
  const [editingOpId, setEditingOpId] = useState<string | null>(null);
  const [tweakingOpId, setTweakingOpId] = useState<string | null>(null);
  if (items.length === 0) return null;

  const focusEditButton = (opId: string) =>
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`[data-draft-edit="${CSS.escape(opId)}"]`)?.focus(),
    );
  const focusTweakButton = (opId: string) =>
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`[data-draft-tweak="${CSS.escape(opId)}"]`)?.focus(),
    );

  const grouped = new Map<string, DraftItemEntry[]>();
  const undated: DraftItemEntry[] = [];
  for (const entry of items) {
    const key = proposedItemDate(entry.item);
    if (key) grouped.set(key, [...(grouped.get(key) ?? []), entry]);
    else undated.push(entry);
  }

  const [hasValidStart, hasValidEnd] = [isDate(startDate), isDate(endDate)];
  const sections: Array<{ key: string; heading: string; outside?: boolean; entries: DraftItemEntry[] }> = [
    ...grouped.keys(),
  ]
    .sort()
    .map((date) => {
      const entries = [...grouped.get(date)!].sort((a, b) =>
        (proposedItemTime(a.item) ?? "99:99").localeCompare(proposedItemTime(b.item) ?? "99:99"),
      );
      if (!hasValidStart) return { key: date, heading: fmtDay(date), entries };
      const dayIndex = daysBetween(startDate, date) + 1;
      const outside = dayIndex < 1 || (hasValidEnd && date > endDate);
      return {
        key: date,
        heading: outside ? fmtDay(date) : `Day ${String(dayIndex).padStart(2, "0")} · ${fmtDay(date)}`,
        outside,
        entries,
      };
    });
  if (undated.length > 0) sections.push({ key: "undated", heading: "Undated", entries: undated });

  return (
    <section className={styles.wrap} aria-labelledby="proposed-itinerary-heading" data-proposed-itinerary>
      <div className={styles.summaryBar}>
        <div className={styles.summaryText}>
          <h2 id="proposed-itinerary-heading" className={styles.sectionTitle}>
            Proposed itinerary
          </h2>
          <p className={styles.countNote}>
            <strong>{plural(items.length, "proposed event")}</strong> will be added as AI drafts when you create this
            trip.
          </p>
        </div>
        <Button variant="quiet" onClick={onClearAll}>
          Remove all
        </Button>
      </div>

      <div className={styles.days}>
        {sections.map((section) => (
          <div key={section.key} className={styles.dayGroup}>
            <div className={styles.dayHead}>
              <h3 className={cx("mono", styles.dayHeading)}>{section.heading}</h3>
              {section.outside ? <Tag tone="soft">Outside trip dates</Tag> : null}
            </div>
            <ul className={styles.list}>
              {section.entries.map(({ opId, item, uploadEvidence, emailEvidence }) => {
                const timing = itemTimingLabel(item);
                const isEditing = editingOpId === opId;
                const isTweaking = !isEditing && tweakingOpId === opId;
                return (
                  <li key={opId} className={styles.card} data-proposed-item={opId}>
                    <div className={styles.cardTop}>
                      <div className={styles.badges}>
                        <Tag tone="need">Proposed</Tag>
                        <Tag tone="soft">{TYPE_LABEL[item.type]}</Tag>
                        {item.bookingStatus === "needs_booking" ? <Tag tone="soft">Needs booking</Tag> : null}
                        {uploadEvidence ? (
                          <Tag tone="soft" data-upload-source>
                            {uploadEvidence.kind === "pdf"
                              ? `From uploaded PDF · ${uploadEvidence.label}`
                              : "From pasted confirmation"}
                          </Tag>
                        ) : emailEvidence ? (
                          <Tag tone="soft" data-email-source>
                            From email
                          </Tag>
                        ) : null}
                      </div>
                      {!isEditing && !isTweaking ? (
                        <div className={styles.cardActions}>
                          <Button
                            variant="quiet"
                            className={styles.actionBtn}
                            aria-label={`Tweak ${item.title}`}
                            data-draft-tweak={opId}
                            onClick={() => setTweakingOpId(opId)}
                          >
                            <ClockIcon /> Tweak
                          </Button>
                          <Button
                            variant="quiet"
                            className={styles.actionBtn}
                            aria-label={`Edit ${item.title}`}
                            data-draft-edit={opId}
                            onClick={() => setEditingOpId(opId)}
                          >
                            <EditIcon /> Edit
                          </Button>
                          {onAskAi ? (
                            <Button
                              variant="quiet"
                              className={styles.actionBtn}
                              aria-label={`Ask AI about ${item.title}`}
                              data-draft-ask-ai={opId}
                              onClick={() => onAskAi(opId, item)}
                            >
                              <SparkleIcon /> Ask AI
                            </Button>
                          ) : null}
                          <Button
                            variant="quiet"
                            className={styles.actionBtn}
                            aria-label={`Remove ${item.title}`}
                            onClick={() => onRemove(opId)}
                          >
                            <TrashIcon /> Remove
                          </Button>
                        </div>
                      ) : null}
                    </div>
                    {isEditing ? (
                      <ProposedItemEditor
                        item={item}
                        recentCurrencies={recentCurrencies}
                        fallbackCurrency={fallbackCurrency}
                        submitLabel="Save"
                        onSubmit={(edited) => {
                          onUpdate(opId, edited);
                          setEditingOpId(null);
                          focusEditButton(opId);
                        }}
                        onCancel={() => {
                          setEditingOpId(null);
                          focusEditButton(opId);
                        }}
                      />
                    ) : isTweaking ? (
                      <QuickTweak
                        opId={opId}
                        item={item}
                        recentCurrencies={recentCurrencies}
                        fallbackCurrency={fallbackCurrency}
                        onSave={(edited) => {
                          onUpdate(opId, edited);
                          setTweakingOpId(null);
                          focusTweakButton(opId);
                        }}
                        onFullEdit={(draftSoFar) => {
                          onUpdate(opId, draftSoFar);
                          setTweakingOpId(null);
                          setEditingOpId(opId);
                        }}
                        onCancel={() => {
                          setTweakingOpId(null);
                          focusTweakButton(opId);
                        }}
                      />
                    ) : (
                      <div className={styles.cardBody}>
                        {timing ? <p className={cx("mono", styles.timing)}>{timing}</p> : null}
                        <p className={styles.itemTitle}>{item.title}</p>
                        {item.location ? (
                          <p className={styles.location}>
                            <PinIcon />
                            <span>{item.location}</span>
                          </p>
                        ) : null}
                        {item.plannedPrice ? (
                          <div className={styles.priceRow}>
                            <Tag tone="price">
                              {formatMoney(item.plannedPrice.amount, item.plannedPrice.currency)} · unverified estimate
                            </Tag>
                          </div>
                        ) : null}
                        {item.notes ? <p className={styles.notes}>{item.notes}</p> : null}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}
