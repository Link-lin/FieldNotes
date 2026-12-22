import { useState } from "react";
import type { SkyPhase } from "@/shared/sun";
import { cx } from "@/lib/cx";
import { timeInZone } from "@/shared/time";
import type { RainWindow } from "@/shared/weather";
import type { LiveContext, SkyLook } from "./sky";
import { WeatherLine } from "../weather/WeatherLine";
import styles from "./SkyCard.module.css";

/** A point on the arc drawn below, in percent of its box. */
const onArc = (t: number) => ({ left: `${8 + 84 * t}%`, top: `${84 - 228 * t * (1 - t)}%` });

const fraction = (n: number) => n - Math.floor(n);

/**
 * Fine rain under the stretch of the arc from `from` to `to`: strokes scattered by a fixed sequence, so they are the
 * same on every render. In the drawing's own 100 by 100 box, the arc runs as `onArc` does.
 */
function streaks(from: number, to: number, near: boolean): string {
  let path = "";
  const count = Math.ceil((to - from) * 70) + 2;
  for (let i = near ? 0 : 1; i < count; i += 2) {
    const t = from + (to - from) * ((i + fraction(i * 0.618)) / count);
    const top = 84 - 228 * t * (1 - t) + 7 + fraction(i * 0.754 + 0.3) * 30;
    if (top < 90) path += `M${(8 + 84 * t).toFixed(2)} ${top.toFixed(1)}l-0.45 ${near ? 9 : 7}`;
  }
  return path;
}

/** The day's path across the sky: a dot for each timed event, and the sun or moon where the hour is. */
export function SkyArc({ look, rain = [] }: { look: SkyLook; rain?: readonly RainWindow[] }) {
  const night = look.now < 0 || look.now > 1;
  return (
    <div className={styles.arc} aria-hidden="true">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none">
        <path className={styles.hillBack} d="M0 100V72C25 56 48 54 100 68V100Z" />
        <path className={styles.hillFront} d="M0 100V85C30 70 65 74 100 83V100Z" />
        <path className={styles.path} d="M8 84Q50 -30 92 84" />
        {rain.map((window) => {
          const [from, to] = [look.along(window.startMs), look.along(window.endMs)].map((t) =>
            Math.min(1, Math.max(0, t)),
          ) as [number, number];
          return to > from ? (
            <g key={window.startMs} data-arc-rain>
              <path className={styles.rainFar} d={streaks(from, to, false)} />
              <path className={styles.rain} d={streaks(from, to, true)} />
            </g>
          ) : null;
        })}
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
        {timeInZone(trip.timeZone, nowMs)} in {trip.destination.split(/[,(]/)[0]!.trim()}
      </span>
      {look.sun ? (
        <span>
          {look.sun.label} {look.sun.time}
        </span>
      ) : null}
    </div>
  );
}

/**
 * Holds the card's place until the browser knows the minute: the ordinary card's own parts, unseen, so that it is as
 * tall as what comes. `children` stands for its buttons.
 */
export function SkyPlaceholder({
  small = false,
  weather,
  tonight = false,
  listed = false,
  className,
  children,
}: {
  small?: boolean;
  weather: boolean;
  tonight?: boolean;
  listed?: boolean;
  className?: string;
  children?: React.ReactNode;
}) {
  return (
    <div
      className={cx(styles.card, small && styles.small, styles.waiting, className)}
      data-phase="dusk"
      data-print-hide
      aria-hidden="true"
    >
      <div className={styles.top}>&nbsp;</div>
      {small ? <p className={styles.trip}>&nbsp;</p> : null}
      <p className={styles.title}>&nbsp;</p>
      <p className={styles.when}>&nbsp;</p>
      {listed ? <p className={styles.listed}>&nbsp;</p> : null}
      {weather ? <WeatherLine weather={null} /> : null}
      {tonight ? <span className={styles.tonight}>&nbsp;</span> : null}
      {children}
      <div className={styles.arc} />
    </div>
  );
}
