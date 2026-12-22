import "server-only";
import OpeningHours from "opening_hours";
import { TtlLruCache } from "@/server/core/lru";
import { NIGHT_ENDS_MIN, type OpenStretch } from "@/shared/opening-hours";

/** What a place's listing says, and where the public holidays it names are kept. */
export type Listed = { hours: string; countryCode: string | null; state: string | null };

const DAY_MIN = 24 * 60;
/** The parser would take these to be 06:00 and 18:00 everywhere. */
const BY_THE_SUN = /sunrise|sunset|dawn|dusk/i;

const parsed = new TtlLruCache<string, OpenStretch[] | "unknown">({ maxSize: 20_000 });

/** One day of the listing, or "unknown": it does not say, or cannot be read. */
function dayOf({ hours, countryCode, state }: Listed, date: string): OpenStretch[] | "unknown" {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  // The parser reads the local fields of a Date: minutes are counted on those, so this machine's clocks don't matter.
  const minute = (at: Date) =>
    (Date.UTC(at.getFullYear(), at.getMonth(), at.getDate(), at.getHours(), at.getMinutes()) -
      Date.UTC(year, month - 1, day)) /
    60_000;
  try {
    const listing = new OpeningHours(hours, {
      address: { country_code: countryCode ?? undefined, state: state ?? undefined },
    });
    const around = listing.getOpenIntervals(new Date(year, month - 1, day - 1), new Date(year, month - 1, day + 2));
    const stretches = around.flatMap(([start, end, unknown]) => {
      const [from, to] = [minute(start), minute(end)];
      // What runs over from the night before and ends in the small hours is that night's, not this day's.
      if (to <= 0 || from >= DAY_MIN || (from < 0 && to <= NIGHT_ENDS_MIN)) return [];
      return [{ from: Math.max(0, from), to: to <= DAY_MIN + NIGHT_ENDS_MIN ? to : DAY_MIN, sure: !unknown }];
    });
    // "By appointment": open or not, all day, nobody can say.
    return stretches.some((s) => !s.sure && s.from === 0 && s.to >= DAY_MIN) ? "unknown" : stretches;
  } catch {
    // Bad syntax, or public holidays with no country to take them from.
    return "unknown";
  }
}

/** The listed hours of each date that can be told. */
export function listedDays(listed: Listed, dates: readonly string[]): Record<string, OpenStretch[]> {
  if (BY_THE_SUN.test(listed.hours)) return {};
  return Object.fromEntries(
    dates.flatMap((date) => {
      const key = JSON.stringify([listed.hours, listed.countryCode, listed.state, date]);
      let day = parsed.get(key);
      if (!day) parsed.set(key, (day = dayOf(listed, date)), 24 * 3_600_000);
      return day === "unknown" ? [] : [[date, day]];
    }),
  );
}
