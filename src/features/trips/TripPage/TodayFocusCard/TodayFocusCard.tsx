"use client";

import { useMemo } from "react";
import type { PlanItemDTO, TripDetailDTO } from "@/shared/dto";
import { googleSearchUrl } from "@/shared/map-links";
import { buildLiveDay, minutesLeft, minutesUntil } from "@/shared/live-day";
import { isOpen } from "@/shared/outcome";
import type { LodgingNight } from "@/shared/trip-insights";
import { ButtonLink } from "@/components/ui/Button/Button";
import { BedIcon, CopyIcon, MailIcon, PinIcon } from "@/components/ui/Icon/icons";
import { Tag } from "@/components/ui/Tag/Tag";
import { useCopyFeedback } from "@/lib/clipboard";
import { cx } from "@/lib/cx";
import { eventTimeText, hasTime } from "@/features/trips/trip-days";
import { useLiveTripToday } from "@/features/trips/use-live-trip-today";
import styles from "./TodayFocusCard.module.css";

function formatMinutesBrief(minutes: number): string {
  if (minutes < 60) return `${minutes}m`;
  const [h, m] = [Math.floor(minutes / 60), minutes % 60];
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

const mapsHrefOf = (item: PlanItemDTO) => item.mapUrl ?? (item.location ? googleSearchUrl(item.location) : null);
const gmailLinkOf = (item: PlanItemDTO) =>
  item.links.find((l) => l.url.startsWith("https://mail.google.com/mail/"))?.url ?? null;

function ItemQuickLinks({
  item,
  mapLabel,
  mapVariant,
  refAttr,
  refAriaPrefix,
  copied,
  onCopy,
  className,
  wrapAttr,
}: {
  item: PlanItemDTO;
  mapLabel: string;
  mapVariant: "outline" | "quiet";
  refAttr: "focus" | "stay";
  refAriaPrefix: string;
  copied: "copied" | "error" | null;
  onCopy: (code: string) => void;
  className?: string;
  wrapAttr?: boolean;
}) {
  const mapHref = mapsHrefOf(item);
  const gmailHref = gmailLinkOf(item);
  if (!mapHref && !item.confirmationRef && !gmailHref) return null;
  return (
    <div className={className} data-today-actions={wrapAttr ? "" : undefined} data-print-hide>
      {mapHref ? (
        <ButtonLink variant={mapVariant} external href={mapHref} className={styles.actionPill}>
          {mapLabel}
        </ButtonLink>
      ) : null}
      {item.confirmationRef ? (
        <button
          type="button"
          className={styles.refButton}
          data-today-copy-ref={refAttr === "focus" ? "" : undefined}
          data-today-stay-ref={refAttr === "stay" ? "" : undefined}
          aria-label={`${refAriaPrefix} ${item.confirmationRef}`}
          onClick={() => onCopy(item.confirmationRef!)}
        >
          <CopyIcon />
          <span>
            {copied === "copied" ? "Copied" : copied === "error" ? "Couldn’t copy" : `Ref: ${item.confirmationRef}`}
          </span>
        </button>
      ) : null}
      {gmailHref ? (
        <ButtonLink variant="quiet" external href={gmailHref} className={styles.actionPill}>
          <MailIcon /> Email / PDF ↗
        </ButtonLink>
      ) : null}
    </div>
  );
}

/** TRIP-14: On-the-road Today focus card at the top of the Today view for ongoing trips. */
export function TodayFocusCard({
  trip,
  items,
  lodgingNights,
  lodgingByNight,
  onOpenEvent,
  onOpenLodging,
}: {
  trip: TripDetailDTO["trip"];
  items: PlanItemDTO[];
  lodgingNights: LodgingNight[];
  lodgingByNight?: ReadonlyMap<string, LodgingNight[]>;
  onOpenEvent: (item: PlanItemDTO) => void;
  onOpenLodging?: (itemId: string) => void;
}) {
  const { nowMs, liveToday, liveDayIndex, liveTrip } = useLiveTripToday(trip);
  const { copyState, copy } = useCopyFeedback<"focus" | "stay">();

  const live = useMemo(
    () => (nowMs === null ? null : buildLiveDay(items, liveTrip.today, nowMs)),
    [items, liveTrip, nowMs],
  );
  const todayItemsFallback = useMemo(
    () => items.filter((item) => item.timelineDate === liveToday && isOpen(item)),
    [items, liveToday],
  );
  const primaryStay = (lodgingByNight ? (lodgingByNight.get(liveToday) ?? []) : lodgingNights)[0] ?? null;
  const stayItem = useMemo(
    () => (primaryStay ? (items.find((i) => i.id === primaryStay.itemId) ?? null) : null),
    [items, primaryStay],
  );

  const copyCode = (key: "focus" | "stay", code: string) => void copy(code, key);

  let [statusLabel, statusTone, focusItem]: [string, "soft" | "need" | "booked", PlanItemDTO | null] = [
    "Open day",
    "soft",
    null,
  ];
  let wrapped = false;
  if (live && nowMs !== null) {
    if (live.current)
      [statusLabel, statusTone, focusItem] = [
        `Now · ${formatMinutesBrief(minutesLeft(live.current, nowMs))} left`,
        "booked",
        live.current.item,
      ];
    else if (live.next)
      [statusLabel, statusTone, focusItem] = [
        `Next up · in ${formatMinutesBrief(minutesUntil(live.next, nowMs))}`,
        "need",
        live.next.item,
      ];
    else if (live.flexible.length)
      [statusLabel, statusTone, focusItem] = [`${live.flexible.length} flexible today`, "soft", live.flexible[0]!];
    else if (live.passed.length) [statusLabel, wrapped] = ["All wrapped for today", true];
  } else if (todayItemsFallback.length > 0) {
    [focusItem, statusLabel] = [todayItemsFallback[0]!, "Today’s schedule"];
  }

  return (
    <section className={styles.card} aria-label="Today mode focus" data-today-focus>
      <div className={styles.header}>
        <div className="cluster-between">
          <span className={cx("mono", styles.eyebrow)}>
            On the road · Day {liveDayIndex ?? 1} of {trip.dayCount}
          </span>
          <Tag tone={statusTone}>{statusLabel}</Tag>
        </div>
      </div>

      {focusItem ? (
        <div className="stack-sm">
          <button
            type="button"
            className={styles.focusLead}
            data-today-open-item={focusItem.id}
            onClick={() => onOpenEvent(focusItem)}
          >
            {hasTime(focusItem) ? (
              <span className={cx("mono", styles.focusTime)}>{eventTimeText(focusItem, trip.timeZone)}</span>
            ) : null}
            <strong className={styles.focusTitle}>{focusItem.title}</strong>
            {focusItem.location ? (
              <span className={styles.focusPlace}>
                <PinIcon />
                <span>{focusItem.location}</span>
              </span>
            ) : null}
          </button>
          <ItemQuickLinks
            item={focusItem}
            mapLabel="Open in Maps ↗"
            mapVariant="outline"
            refAttr="focus"
            refAriaPrefix="Copy confirmation reference"
            copied={copyState?.key === "focus" ? copyState.status : null}
            onCopy={(c) => copyCode("focus", c)}
            className={styles.actions}
            wrapAttr
          />
        </div>
      ) : (
        <p className={styles.emptyNote}>
          {wrapped
            ? "Today’s timed events are complete. Browse tonight’s stay or check tomorrow’s plan."
            : "Nothing scheduled for today yet. Add a stop below or pick from Ideas."}
        </p>
      )}

      {primaryStay ? (
        <div className={styles.stayRow} data-today-stay>
          <button type="button" className={styles.stayLead} onClick={() => onOpenLodging?.(primaryStay.itemId)}>
            <BedIcon />
            <span className={styles.stayPrefix}>Staying at:</span>
            <strong className={styles.stayName}>{primaryStay.title}</strong>
            <span className={cx("mono", styles.stayNight)}>
              Night {primaryStay.nightIndex} of {primaryStay.totalNights}
            </span>
          </button>
          {stayItem ? (
            <ItemQuickLinks
              item={stayItem}
              mapLabel="Hotel Maps ↗"
              mapVariant="quiet"
              refAttr="stay"
              refAriaPrefix="Copy hotel confirmation reference"
              copied={copyState?.key === "stay" ? copyState.status : null}
              onCopy={(c) => copyCode("stay", c)}
              className={styles.stayActions}
            />
          ) : null}
        </div>
      ) : null}

      {copyState ? (
        <span className="visually-hidden" role="status">
          {copyState.status === "copied" ? "Confirmation reference copied." : "Couldn’t copy confirmation reference."}
        </span>
      ) : null}
    </section>
  );
}
