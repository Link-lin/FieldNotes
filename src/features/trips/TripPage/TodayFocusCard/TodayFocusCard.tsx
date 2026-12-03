"use client";

import { useEffect, useMemo, useState } from "react";
import type { PlanItemDTO, TripDetailDTO } from "@/shared/dto";
import { googleSearchUrl } from "@/shared/map-links";
import { pickTodayFocus, type TodayFocus } from "@/shared/quick-add";
import { dateInZone } from "@/shared/time";
import type { LodgingNight } from "@/shared/trip-insights";
import { ButtonLink } from "@/components/ui/Button/Button";
import { BedIcon, CopyIcon, MailIcon, PinIcon } from "@/components/ui/Icon/icons";
import { Tag } from "@/components/ui/Tag/Tag";
import { useClientValue } from "@/lib/client-value";
import { copyToClipboard } from "@/lib/clipboard";
import { cx } from "@/lib/cx";
import { eventTimeText, hasTime } from "@/features/trips/trip-days";
import styles from "./TodayFocusCard.module.css";

const thisMinute = () => Math.floor(Date.now() / 60_000) * 60_000;

function formatMinutesBrief(minutes: number): string {
  if (minutes < 60) return `${minutes}m`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

function gmailLinkOf(item: PlanItemDTO): string | null {
  return item.links.find((l) => l.url.startsWith("https://mail.google.com/mail/"))?.url ?? null;
}

function mapsHrefOf(item: PlanItemDTO): string | null {
  if (item.mapUrl) return item.mapUrl;
  if (item.location) return googleSearchUrl(item.location);
  return null;
}

type Props = {
  trip: TripDetailDTO["trip"];
  items: PlanItemDTO[];
  lodgingNights: LodgingNight[];
  lodgingByNight?: ReadonlyMap<string, LodgingNight[]>;
  onOpenEvent: (item: PlanItemDTO) => void;
  onOpenLodging?: (itemId: string) => void;
};

/**
 * TRIP-14: On-the-road Today focus card shown at the top of the Today view for ongoing trips.
 * Works for all roles (including viewers) and offline (TRIP-13) with 1-tap Maps, copyable Ref,
 * Gmail/PDF booking links, and tonight's Staying-at hotel summary. Rolls over cleanly at midnight
 * in the trip's time zone.
 */
export function TodayFocusCard({ trip, items, lodgingNights, lodgingByNight, onOpenEvent, onOpenLodging }: Props) {
  const clientNow = useClientValue<number | null>(thisMinute, null);
  const [tickNow, setTickNow] = useState<number | null>(null);
  const [copyState, setCopyState] = useState<{ key: "focus" | "stay"; status: "copied" | "error" } | null>(null);

  useEffect(() => {
    const id = setInterval(() => setTickNow(thisMinute()), 60_000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!copyState) return;
    const t = setTimeout(() => setCopyState(null), 2200);
    return () => clearTimeout(t);
  }, [copyState]);

  const nowMs = tickNow ?? clientNow;
  const liveToday = useMemo(
    () => (nowMs !== null ? dateInZone(trip.timeZone, nowMs) : trip.today),
    [nowMs, trip.timeZone, trip.today],
  );
  const liveDayIndex = useMemo(() => {
    if (liveToday === trip.today) return trip.dayIndex;
    if (liveToday >= trip.startDate && liveToday <= trip.endDate) {
      return Math.round((Date.parse(liveToday) - Date.parse(trip.startDate)) / 86_400_000) + 1;
    }
    return trip.dayIndex;
  }, [liveToday, trip.today, trip.startDate, trip.endDate, trip.dayIndex]);
  const liveTrip = useMemo(
    () => (liveToday === trip.today ? trip : { ...trip, today: liveToday, dayIndex: liveDayIndex }),
    [trip, liveToday, liveDayIndex],
  );
  const focus = useMemo<TodayFocus | null>(() => {
    if (nowMs === null) return null;
    return pickTodayFocus(items, liveTrip, nowMs);
  }, [items, liveTrip, nowMs]);

  const todayItemsFallback = useMemo(() => items.filter((item) => item.timelineDate === liveToday), [items, liveToday]);

  const activeLodgingNights = lodgingByNight ? (lodgingByNight.get(liveToday) ?? []) : lodgingNights;
  const primaryStay = activeLodgingNights[0] ?? null;
  const stayItem = useMemo(
    () => (primaryStay ? (items.find((i) => i.id === primaryStay.itemId) ?? null) : null),
    [items, primaryStay],
  );

  async function copyCode(key: "focus" | "stay", code: string) {
    const ok = await copyToClipboard(code);
    setCopyState({ key, status: ok ? "copied" : "error" });
  }

  let statusLabel = "Today";
  let statusTone: "soft" | "need" | "booked" = "soft";
  let focusItem: PlanItemDTO | null = null;

  if (focus) {
    if (focus.kind === "now") {
      statusLabel = `Now · ${formatMinutesBrief(focus.minutesLeft)} left`;
      statusTone = "booked";
      focusItem = focus.item;
    } else if (focus.kind === "next") {
      statusLabel = `Next up · in ${formatMinutesBrief(focus.minutesUntil)}`;
      statusTone = "need";
      focusItem = focus.item;
    } else if (focus.kind === "unscheduled") {
      statusLabel = `${focus.items.length} flexible today`;
      focusItem = focus.items[0] ?? null;
    } else if (focus.kind === "done") {
      statusLabel = "All wrapped for today";
    } else {
      statusLabel = "Open day";
    }
  } else if (todayItemsFallback.length > 0) {
    focusItem = todayItemsFallback[0]!;
    statusLabel = "Today’s schedule";
  } else {
    statusLabel = "Open day";
  }

  const focusMapHref = focusItem ? mapsHrefOf(focusItem) : null;
  const focusGmailHref = focusItem ? gmailLinkOf(focusItem) : null;
  const stayMapHref = stayItem ? mapsHrefOf(stayItem) : null;
  const stayGmailHref = stayItem ? gmailLinkOf(stayItem) : null;

  return (
    <section className={styles.card} aria-label="Today mode focus" data-today-focus>
      <div className={styles.header}>
        <div className={styles.eyebrowRow}>
          <span className={cx("mono", styles.eyebrow)}>
            On the road · Day {liveDayIndex ?? 1} of {trip.dayCount}
          </span>
          <Tag tone={statusTone}>{statusLabel}</Tag>
        </div>
      </div>

      {focusItem ? (
        <div className={styles.focusBody}>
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

          {focusMapHref || focusItem.confirmationRef || focusGmailHref ? (
            <div className={styles.actions} data-today-actions data-print-hide>
              {focusMapHref ? (
                <ButtonLink variant="outline" external href={focusMapHref} className={styles.actionPill}>
                  Open in Maps ↗
                </ButtonLink>
              ) : null}
              {focusItem.confirmationRef ? (
                <button
                  type="button"
                  className={styles.refButton}
                  data-today-copy-ref
                  aria-label={`Copy confirmation reference ${focusItem.confirmationRef}`}
                  onClick={() => void copyCode("focus", focusItem.confirmationRef!)}
                >
                  <CopyIcon />
                  <span>
                    {copyState?.key === "focus"
                      ? copyState.status === "copied"
                        ? "Copied"
                        : "Couldn’t copy"
                      : `Ref: ${focusItem.confirmationRef}`}
                  </span>
                </button>
              ) : null}
              {focusGmailHref ? (
                <ButtonLink variant="quiet" external href={focusGmailHref} className={styles.actionPill}>
                  <MailIcon /> Email / PDF ↗
                </ButtonLink>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : (
        <p className={styles.emptyNote}>
          {focus?.kind === "done"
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
          {stayMapHref || stayItem?.confirmationRef || stayGmailHref ? (
            <div className={styles.stayActions} data-print-hide>
              {stayMapHref ? (
                <ButtonLink variant="quiet" external href={stayMapHref} className={styles.actionPill}>
                  Hotel Maps ↗
                </ButtonLink>
              ) : null}
              {stayItem?.confirmationRef ? (
                <button
                  type="button"
                  className={styles.refButton}
                  data-today-stay-ref
                  aria-label={`Copy hotel confirmation reference ${stayItem.confirmationRef}`}
                  onClick={() => void copyCode("stay", stayItem.confirmationRef!)}
                >
                  <CopyIcon />
                  <span>
                    {copyState?.key === "stay"
                      ? copyState.status === "copied"
                        ? "Copied"
                        : "Couldn’t copy"
                      : `Ref: ${stayItem.confirmationRef}`}
                  </span>
                </button>
              ) : null}
              {stayGmailHref ? (
                <ButtonLink variant="quiet" external href={stayGmailHref} className={styles.actionPill}>
                  <MailIcon /> Email / PDF ↗
                </ButtonLink>
              ) : null}
            </div>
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
