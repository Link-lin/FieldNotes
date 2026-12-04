"use client";

import { useState } from "react";
import type { AiProposedItem, EmailEvidence, UploadEvidence } from "@/shared/ai-chat";
import { formatMoney } from "@/shared/money";
import { daysBetween, isDate } from "@/shared/time";
import { Button } from "@/components/ui/Button/Button";
import { EditIcon, PinIcon, TrashIcon } from "@/components/ui/Icon/icons";
import { Tag } from "@/components/ui/Tag/Tag";
import { ProposedItemEditor } from "@/features/trips/ProposedItemEditor/ProposedItemEditor";
import { cx } from "@/lib/cx";
import { fmtDay, plural, TYPE_LABEL } from "@/lib/format";
import styles from "./ProposedItinerary.module.css";

export type DraftItemEntry = {
  opId: string;
  item: AiProposedItem;
  emailEvidence?: EmailEvidence;
  uploadEvidence?: UploadEvidence;
};

type Props = {
  items: DraftItemEntry[];
  startDate: string;
  endDate: string;
  recentCurrencies: string[];
  fallbackCurrency: string;
  onUpdate: (opId: string, item: AiProposedItem) => void;
  onRemove: (opId: string) => void;
  onClearAll: () => void;
};

function itemDateKey(item: AiProposedItem): string | null {
  if (item.type === "flight") {
    if (item.departure.localDateTime) return item.departure.localDateTime.slice(0, 10);
    return item.plannedDepartureDate;
  }
  return item.localDate;
}

function itemSortTime(item: AiProposedItem): string {
  if (item.type === "flight") {
    return item.departure.localDateTime ? item.departure.localDateTime.slice(11, 16) : "99:99";
  }
  return item.localTime ?? "99:99";
}

function itemTimingLabel(item: AiProposedItem): string | null {
  if (item.type === "flight") {
    const dep = item.departure.airportCode;
    const arr = item.arrival.airportCode;
    const route = dep && arr ? `${dep} → ${arr}` : dep || arr || null;
    const depTime = item.departure.localDateTime?.slice(11, 16) ?? null;
    const carrier = [item.airline, item.flightNumber].filter(Boolean).join(" ");
    const parts = [route, depTime, carrier].filter(Boolean);
    return parts.length > 0 ? parts.join(" · ") : null;
  }
  const parts: string[] = [];
  if (item.localTime) parts.push(item.localTime);
  if (item.durationMinutes) {
    const hrs = Math.floor(item.durationMinutes / 60);
    const mins = item.durationMinutes % 60;
    if (hrs > 0 && mins > 0) parts.push(`${hrs}h ${mins}m`);
    else if (hrs > 0) parts.push(`${hrs}h`);
    else parts.push(`${mins}m`);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

/**
 * Day-grouped preview of AI-proposed items on `/trips/new` (CHAT-1, CHAT-4).
 * Uses the same dashed accent-tinted Proposed visual style as pending trip-page proposals.
 */
export function ProposedItinerary({
  items,
  startDate,
  endDate,
  recentCurrencies,
  fallbackCurrency,
  onUpdate,
  onRemove,
  onClearAll,
}: Props) {
  const [editingOpId, setEditingOpId] = useState<string | null>(null);

  if (items.length === 0) return null;

  function focusEditButton(opId: string) {
    requestAnimationFrame(() => {
      document.querySelector<HTMLElement>(`[data-draft-edit="${CSS.escape(opId)}"]`)?.focus();
    });
  }

  const grouped = new Map<string, DraftItemEntry[]>();
  const undated: DraftItemEntry[] = [];

  for (const entry of items) {
    const key = itemDateKey(entry.item);
    if (key) {
      const list = grouped.get(key) ?? [];
      list.push(entry);
      grouped.set(key, list);
    } else {
      undated.push(entry);
    }
  }

  const sortedDates = [...grouped.keys()].sort();
  const hasValidStart = isDate(startDate);
  const hasValidEnd = isDate(endDate);

  const sections: Array<{ key: string; heading: string; outside?: boolean; entries: DraftItemEntry[] }> =
    sortedDates.map((date) => {
      const entries = [...grouped.get(date)!].sort((a, b) => itemSortTime(a.item).localeCompare(itemSortTime(b.item)));
      if (hasValidStart) {
        const dayIndex = daysBetween(startDate, date) + 1;
        const outside = dayIndex < 1 || (hasValidEnd && date > endDate);
        const heading = outside ? fmtDay(date) : `Day ${String(dayIndex).padStart(2, "0")} · ${fmtDay(date)}`;
        return { key: date, heading, outside, entries };
      }
      return { key: date, heading: fmtDay(date), entries };
    });

  if (undated.length > 0) {
    sections.push({ key: "undated", heading: "Undated", entries: undated });
  }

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
                      {!isEditing ? (
                        <div className={styles.cardActions}>
                          <Button
                            variant="quiet"
                            className={styles.actionBtn}
                            aria-label={`Edit ${item.title}`}
                            data-draft-edit={opId}
                            onClick={() => setEditingOpId(opId)}
                          >
                            <EditIcon /> Edit
                          </Button>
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
