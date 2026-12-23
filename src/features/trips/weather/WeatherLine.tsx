import { SkyIcon } from "./SkyIcon";
import type { CardWeather } from "./words";
import styles from "./WeatherLine.module.css";

/** The card's line about the weather. It holds its place while the forecast is on its way. */
export function WeatherLine({ weather }: { weather: CardWeather | null }) {
  return (
    <p className={styles.line} data-weather>
      {weather ? (
        <>
          <SkyIcon sky={weather.sky} />
          <span>
            {weather.text} <OpenMeteo>Open-Meteo</OpenMeteo>
          </span>
        </>
      ) : null}
    </p>
  );
}

/** The link the forecast's licence asks for. */
export const OpenMeteo = ({ children }: { children: React.ReactNode }) => (
  <a className={styles.credit} href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer">
    {children}
  </a>
);
