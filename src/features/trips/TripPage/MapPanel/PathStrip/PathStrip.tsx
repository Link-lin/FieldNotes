"use client";

import { Fragment } from "react";
import { StopNumber } from "@/features/trips/StopNumber/StopNumber";
import type { Stop } from "@/features/trips/trip-days";
import { km } from "../StopList/StopList";
import styles from "./PathStrip.module.css";

export type PathStripLeg = {
  s: Stop;
  same: boolean;
  legIndex: number | null;
  d: number;
  durationMinutes: number | null;
  routed: boolean;
};

type Props = {
  legs: PathStripLeg[];
  highlightedLegIndex: number | null;
  onHighlightLeg: (legIndex: number | null) => void;
  onOpen: (id: string) => void;
};

/**
 * Compact stepped route ribbon for single-day maps: numbered stop chips joined by
 * duration/distance connectors that highlight the corresponding leg on `VectorDayMap`.
 */
export function PathStrip({ legs, highlightedLegIndex, onHighlightLeg, onOpen }: Props) {
  if (legs.length === 0) return null;

  return (
    <ol className={styles.strip} aria-label="Route stops for this day" data-path-strip>
      {legs.map(({ s, same, legIndex, d, durationMinutes }, idx) => {
        const prev = idx > 0 ? legs[idx - 1]!.s : null;
        const active = legIndex !== null && highlightedLegIndex === legIndex;
        const legLabel = durationMinutes !== null ? `${durationMinutes} min · ${km(d)}` : d > 0 ? km(d) : "Same spot";

        return (
          <Fragment key={s.id}>
            {same && legIndex !== null && prev ? (
              <li className={styles.connector}>
                <span className={styles.track} aria-hidden="true" />
                <button
                  type="button"
                  className={styles.legBtn}
                  data-leg-index={legIndex}
                  data-leg-active={active ? "true" : undefined}
                  aria-pressed={active}
                  aria-label={
                    durationMinutes !== null
                      ? `Leg from stop ${prev.n} to stop ${s.n}: about ${durationMinutes} min, ${km(d)}`
                      : `Leg from stop ${prev.n} to stop ${s.n}: about ${km(d)}`
                  }
                  onClick={() => onHighlightLeg(active ? null : legIndex)}
                  onPointerEnter={() => onHighlightLeg(legIndex)}
                  onPointerLeave={() => onHighlightLeg(null)}
                  onFocus={() => onHighlightLeg(legIndex)}
                  onBlur={() => onHighlightLeg(null)}
                >
                  {legLabel} <span aria-hidden="true">▸</span>
                </button>
                <span className={styles.track} aria-hidden="true" />
              </li>
            ) : idx > 0 ? (
              <li className={styles.flightBreak} aria-hidden="true" title="Flight segment">
                ✈
              </li>
            ) : null}
            <li className={styles.chipItem} data-hl={s.id}>
              <button type="button" className={styles.chip} data-stop-open={s.id} onClick={() => onOpen(s.id)}>
                <StopNumber n={s.n} need={s.need} />
                <span className={styles.name}>{s.name}</span>
              </button>
            </li>
          </Fragment>
        );
      })}
    </ol>
  );
}
