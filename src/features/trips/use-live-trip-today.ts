"use client";

import { useEffect, useMemo, useState } from "react";
import type { TripDetailDTO } from "@/shared/dto";
import { dateInZone } from "@/shared/time";
import { useClientValue } from "@/lib/client-value";

const thisMinute = () => Math.floor(Date.now() / 60_000) * 60_000;

/** The current minute on this device; null until the browser has hydrated. */
export function useMinute(): number | null {
  const clientNow = useClientValue<number | null>(thisMinute, null);
  const [tickNow, setTickNow] = useState<number | null>(null);

  // On each new minute, and at once on coming back to the tab: timers stall while a phone is locked.
  useEffect(() => {
    let timer: number;
    const tick = () => {
      window.clearTimeout(timer);
      setTickNow(thisMinute());
      timer = window.setTimeout(tick, 60_000 - (Date.now() % 60_000));
    };
    timer = window.setTimeout(tick, 60_000 - (Date.now() % 60_000));
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);

  return tickNow ?? clientNow;
}

/**
 * Tracks the current minute on the client and resolves `today`, `dayIndex`, and `status` in the
 * trip's IANA time zone so `Today` focus, Today badges, and nightly stays roll over at midnight
 * without reloading the page. SSR and initial hydration return the server snapshot cleanly.
 */
export function useLiveTripToday(trip: TripDetailDTO["trip"]) {
  const nowMs = useMinute();
  const liveToday = useMemo(
    () => (nowMs !== null ? dateInZone(trip.timeZone, nowMs) : trip.today),
    [nowMs, trip.timeZone, trip.today],
  );

  const liveDayIndex = useMemo(() => {
    if (liveToday === trip.today) return trip.dayIndex;
    if (liveToday >= trip.startDate && liveToday <= trip.endDate) {
      return Math.round((Date.parse(liveToday) - Date.parse(trip.startDate)) / 86_400_000) + 1;
    }
    return null;
  }, [liveToday, trip.today, trip.startDate, trip.endDate, trip.dayIndex]);

  const liveStatus = useMemo(() => {
    if (liveToday === trip.today) return trip.status;
    if (liveToday < trip.startDate) return "upcoming" as const;
    if (liveToday > trip.endDate) return "past" as const;
    return "ongoing" as const;
  }, [liveToday, trip.today, trip.status, trip.startDate, trip.endDate]);

  const liveTrip = useMemo(
    () =>
      liveToday === trip.today
        ? trip
        : {
            ...trip,
            today: liveToday,
            dayIndex: liveDayIndex,
            status: liveStatus,
          },
    [trip, liveToday, liveDayIndex, liveStatus],
  );

  return { nowMs, liveToday, liveDayIndex, liveStatus, liveTrip };
}
