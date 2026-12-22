import type { LatLon } from "./dto";

const RAD = Math.PI / 180;
const DAY_MS = 86_400_000;
/** The sun's centre when its upper edge touches the horizon, allowing for refraction. */
const HORIZON_DEG = -0.833;

export type SkyPhase = "night" | "dawn" | "day" | "golden" | "dusk";
export type SunTimes = { sunriseMs: number; sunsetMs: number };

function sunPosition(ms: number) {
  const n = ms / DAY_MS + 2440587.5 - 2451545.0;
  const g = RAD * (357.529 + 0.98560028 * n);
  const q = 280.459 + 0.98564736 * n;
  const lambda = RAD * (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g));
  const tilt = RAD * (23.439 - 0.00000036 * n);
  const declination = Math.asin(Math.sin(tilt) * Math.sin(lambda));
  const rightAscension = Math.atan2(Math.cos(tilt) * Math.sin(lambda), Math.cos(lambda));
  const siderealDeg = (18.697374558 + 24.06570982441908 * n) * 15;
  return { declination, rightAscension, siderealDeg };
}

const wrap180 = (deg: number) => ((((deg + 180) % 360) + 360) % 360) - 180;
const hourAngleDeg = (ms: number, longitude: number) => {
  const { rightAscension, siderealDeg } = sunPosition(ms);
  return wrap180(siderealDeg + longitude - rightAscension / RAD);
};

/** Height of the sun above the horizon, in degrees. Accurate to well under a degree; nothing leaves the device. */
export function sunAltitude(ms: number, at: LatLon): number {
  const { declination } = sunPosition(ms);
  const h = RAD * hourAngleDeg(ms, at.longitude);
  const lat = RAD * at.latitude;
  return Math.asin(Math.sin(lat) * Math.sin(declination) + Math.cos(lat) * Math.cos(declination) * Math.cos(h)) / RAD;
}

/** Sunrise and sunset around the solar noon nearest to `ms`; null where the sun stays up or down all day. */
export function sunTimes(ms: number, at: LatLon): SunTimes | null {
  const noon = ms - (hourAngleDeg(ms, at.longitude) / 360) * DAY_MS;
  const { declination } = sunPosition(noon);
  const lat = RAD * at.latitude;
  const cosH =
    (Math.sin(RAD * HORIZON_DEG) - Math.sin(lat) * Math.sin(declination)) / (Math.cos(lat) * Math.cos(declination));
  if (cosH < -1 || cosH > 1) return null;
  const half = (Math.acos(cosH) / RAD / 360) * DAY_MS;
  return { sunriseMs: noon - half, sunsetMs: noon + half };
}

/** Which sky to draw: morning light before noon is `dawn`, low evening sun is `golden`, afterglow is `dusk`. */
export function skyPhase(ms: number, at: LatLon): SkyPhase {
  const altitude = sunAltitude(ms, at);
  const rising = hourAngleDeg(ms, at.longitude) < 0;
  if (altitude < -9) return "night";
  if (altitude < HORIZON_DEG) return rising ? "dawn" : "dusk";
  if (altitude < 9) return rising ? "dawn" : "golden";
  return "day";
}
