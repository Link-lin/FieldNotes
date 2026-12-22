import { useState } from "react";
import type { SkyPhase } from "@/shared/sun";
import { cx } from "@/lib/cx";
import { timeInZone } from "@/shared/time";
import type { LiveContext, SkyLook } from "./sky";
import styles from "./SkyCard.module.css";

/** A point on the arc drawn below, in percent of its box. */
const onArc = (t: number) => ({ left: `${8 + 84 * t}%`, top: `${84 - 228 * t * (1 - t)}%` });

/** The day's path across the sky: a dot for each timed event, and the sun or moon where the hour is. */
export function SkyArc({ look }: { look: SkyLook }) {
  const night = look.now < 0 || look.now > 1;
  return (
    <div className={styles.arc} aria-hidden="true">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none">
        <path className={styles.hillBack} d="M0 100V72C25 56 48 54 100 68V100Z" />
        <path className={styles.hillFront} d="M0 100V85C30 70 65 74 100 83V100Z" />
        <path className={styles.path} d="M8 84Q50 -30 92 84" />
      </svg>
      {look.dots.map((dot) => (
        <span key={dot.id} className={cx(styles.dot, dot.at < look.now && styles.gone)} style={onArc(dot.at)} />
      ))}
      <span
        className={night ? styles.moon : styles.sun}
        style={night ? { left: look.now < 0 ? "5%" : "95%", top: "56%" } : onArc(look.now)}
      />
    </div>
  );
}

/** The sky as it was, fading out over the new one when the phase of the day changes. */
export function SkyFade({ phase }: { phase: SkyPhase }) {
  const [shown, setShown] = useState(phase);
  const [was, setWas] = useState<SkyPhase | null>(null);
  if (shown !== phase) {
    setWas(shown);
    setShown(phase);
  }
  return was ? (
    <span key={was} className={styles.was} data-phase={was} aria-hidden="true" onAnimationEnd={() => setWas(null)} />
  ) : null;
}

/** The time at the destination, and the next sunrise or sunset there. */
export function SkyTop({ context, look }: { context: LiveContext; look: SkyLook }) {
  const { trip, nowMs } = context;
  return (
    <div className={styles.top}>
      <span>
        {timeInZone(trip.timeZone, nowMs)} in {trip.destination.split(",")[0]}
      </span>
      {look.sun ? (
        <span>
          {look.sun.label} {look.sun.time}
        </span>
      ) : null}
    </div>
  );
}
