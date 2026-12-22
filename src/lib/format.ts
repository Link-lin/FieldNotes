import type { ChecklistCategory, TripSummaryDTO } from "@/shared/dto";
import { formatMoney } from "@/shared/money";

// Calendar strings are formatted by hand so server and browser render identical text
// (ICU data differs between Node and browsers) and the viewer's own zone never shifts a date.
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const parts = (d: string) => {
  const [y, m, day] = d.split("-").map(Number) as [number, number, number];
  return { y, m, day, wd: new Date(Date.UTC(y, m - 1, day)).getUTCDay() };
};

export const fmtDay = (d: string) => {
  const p = parts(d);
  return `${WEEKDAYS[p.wd]} ${p.day} ${MONTHS[p.m - 1]}`;
};
const LONG_WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const fmtWeekday = (d: string) => LONG_WEEKDAYS[parts(d).wd]!;
export const fmtShort = (d: string) => {
  const p = parts(d);
  return `${p.day} ${MONTHS[p.m - 1]}`;
};
export const fmtFullDate = (d: string) => {
  const p = parts(d);
  return `${p.day} ${MONTHS[p.m - 1]} ${p.y}`;
};
export const fmtMonth = (d: string) => (MONTHS[parts(d).m - 1] ?? "").toUpperCase();
/** An instant (ISO timestamp) as a date in the viewer's own zone, "4 Oct 2026". Browser-only data, so no server/browser mismatch. */
export function instantDate(iso: string): string {
  const d = new Date(iso);
  return `${d.getDate()} ${MONTHS[d.getMonth()] ?? ""} ${d.getFullYear()}`;
}
export const dotted = (d: string) => d.replace(/-/g, ".");

/** "21–23 Dec", "28 Nov – 3 Dec"; a year is added only when it is not the year of `today`. */
export function dayRangeLabel(t: { startDate: string; endDate: string }, today: string): string {
  const [from, to] = [parts(t.startDate), parts(t.endDate)];
  const end = `${to.day} ${MONTHS[to.m - 1]}${to.y === parts(today).y ? "" : ` ${to.y}`}`;
  if (t.startDate === t.endDate) return end;
  if (from.y !== to.y) return `${fmtFullDate(t.startDate)} – ${fmtFullDate(t.endDate)}`;
  return from.m === to.m ? `${from.day}–${end}` : `${fmtShort(t.startDate)} – ${end}`;
}

export function dateRangeLabel(t: { startDate: string; endDate: string }): string {
  const end = t.startDate.slice(0, 4) === t.endDate.slice(0, 4) ? dotted(t.endDate).slice(5) : dotted(t.endDate);
  return `${dotted(t.startDate)} — ${end}`;
}

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * Up to two initials for an avatar: the first letter or digit of each word, so punctuation, an emoji or half of
 * a surrogate pair never shows alone. A WeChat nickname is often a name in Chinese, with symbols or emoji.
 */
export function initials(name: string): string {
  const letters = name
    .split(/\s+/)
    .map((word) => word.match(/[\p{L}\p{N}]/u)?.[0] ?? "")
    .join("");
  return Array.from(letters).slice(0, 2).join("").toUpperCase() || "?";
}

/** A price on a timeline row: "$10", or "about $32" when it is an estimate. */
export function rowPriceText(p: { amount: string; currency: string; label: string; source: "ai" | "owner" }): string {
  const money = formatMoney(p.amount, p.currency);
  return p.source === "ai" || p.label === "estimate" ? `about ${money}` : money;
}

/** Relative wording in the trip's own time zone (the server computes the day counts). */
export function relativeLabel(t: TripSummaryDTO): string {
  if (t.status === "upcoming") return t.daysToStart === 1 ? "tomorrow" : `in ${t.daysToStart} days`;
  if (t.status === "ongoing") return `day ${t.dayIndex} of ${t.dayCount}`;
  const n = t.daysSinceEnd;
  if (n === null) return "ended";
  if (n === 1) return "yesterday";
  return n > 60 ? `${Math.round(n / 30)} months ago` : `${plural(n, "day")} ago`;
}

export const STATUS_LABEL = { upcoming: "Upcoming", ongoing: "Ongoing", past: "Past" } as const;
export const TYPE_LABEL = {
  flight: "Flight",
  lodging: "Stay",
  transport: "Transport",
  meal: "Meal",
  activity: "Activity",
  other: "Other",
} as const;

export const CHECKLIST_CATEGORY_LABEL: Record<ChecklistCategory, string> = {
  documents: "Documents",
  clothing: "Clothing",
  tech: "Tech",
  health: "Health",
  gear: "Gear",
  pre_trip: "Pre-trip",
  other: "Other",
};

/** Book-by wording for a booking task (BOOK-2). */
export function dueText(due: string | null, state: string): string {
  if (!due) return "No book-by date";
  if (state === "overdue") return `Overdue since ${fmtShort(due)}`;
  if (state === "due_today") return "Due today";
  return `Book by ${fmtShort(due)}`;
}

/** "¥48,000 · unverified estimate", "$620 · quote". */
export function priceText(p: { amount: string; currency: string; label: string; source: "ai" | "owner" }): string {
  return `${formatMoney(p.amount, p.currency)} · ${p.source === "ai" ? "unverified estimate" : p.label}`;
}

/** "14:05" for a moment on this device's clock, with the day when it wasn't today. */
export function clockTime(ms: number, now = Date.now()): string {
  const at = new Date(ms);
  const time = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  return at.toDateString() === new Date(now).toDateString()
    ? time
    : `${time}, ${at.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`;
}
