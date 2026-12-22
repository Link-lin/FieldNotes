import type { PlanItemDTO } from "./dto";

/** TRIP-17: the few sentences the app answers by itself, online or not (live-day-v1.md, "Understood on the device"). */
export type QuickCommand =
  | { kind: "late"; minutes: number | null }
  | { kind: "mark"; outcome: "skipped" | "done"; matches: PlanItemDTO[] }
  | { kind: "next" }
  | { kind: "stay" }
  | { kind: "weather"; tomorrow: boolean };

export type CommandDay = {
  /** What is on now, if anything: what "done" alone means. */
  current: PlanItemDTO | null;
  /** Today's events that are not done or skipped. */
  open: readonly PlanItemDTO[];
};

const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[’‘ʻ']/g, "")
    .replace(/\s+/g, " ")
    .trim();

const AMOUNT =
  "((?:a )?half(?: an)? hour|an hour and a half|an hour|[0-9]{1,4}(?:\\.[0-9]+)? ?(?:minutes|minute|mins|min|m|hours|hour|hrs|hr|h)?)";
const SUBJECT = "(?:(?:we|i) ?(?:(?:are|am|re|m|will be|ll be) )?(?:going to be )?)?";
const LATE = new RegExp(`^${SUBJECT}(?:running )?(?:${AMOUNT} )?(?:late|behind)(?: (?:by )?${AMOUNT})?$`);
/** Longer than this is not running late but another plan, which is for the AI. */
const LONGEST_DELAY_MIN = 12 * 60;

function minutesOf(amount: string): number {
  if (amount === "an hour") return 60;
  if (amount === "an hour and a half") return 90;
  if (amount.includes("half")) return 30;
  return Math.round(Number.parseFloat(amount) * (/h/.test(amount) ? 60 : 1));
}

const WHOLE: ReadonlyArray<[RegExp, "next" | "stay"]> = [
  [/^(?:(?:whats|what is) )?next$/, "next"],
  [/^where(?: are we| to)?(?: going| headed| heading)? next$/, "next"],
  [/^where (?:are we|do we) (?:staying|stay|sleeping|sleep)(?: tonight)?$/, "stay"],
  [/^(?:(?:wheres|where is) (?:the|our) )?hotel$/, "stay"],
];

const WEATHER = [
  /^(?:will it (?:rain|snow)|is it (?:raining|snowing)|is it going to (?:rain|snow)|is rain (?:coming|due|expected))/,
  /^(?:(?:whats|what is|hows|how is) )?(?:the )?weather(?: (?:like|forecast))?/,
].map((start) => new RegExp(`${start.source}(?: (today|tonight|later|this afternoon|tomorrow))?$`));

const SKIP = /^skip (.+)$/;
const DONE = /^(?:(?:we|i) ?(?:have |ve |are |am |re |m )?|all )?(?:done|finished)(?: with)?(?: (.+))?$/;

const words = (text: string) =>
  plain(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w && w !== "the");

/** The events whose title or place has every word of what was said. */
function named(said: string, open: readonly PlanItemDTO[]): PlanItemDTO[] {
  const wanted = words(said);
  if (!wanted.length) return [];
  return open.filter((item) => {
    const has = new Set(words(`${item.title} ${item.location ?? ""}`));
    return wanted.every((w) => has.has(w));
  });
}

/** What the whole sentence asks for, or null when it is not one of these: then it is for the AI or a search. */
export function parseQuickCommand(text: string, day: CommandDay): QuickCommand | null {
  const said = plain(text).replace(/[.!]+$/, "");
  const asked = said.replace(/\?+$/, "");
  const whole = WHOLE.find(([pattern]) => pattern.test(asked));
  if (whole) return { kind: whole[1] };
  const weather = WEATHER.map((pattern) => pattern.exec(asked)).find(Boolean);
  if (weather) return { kind: "weather", tomorrow: weather[1] === "tomorrow" };
  // "Skip the museum?" asks for advice; it is not an order.
  if (said !== asked) return null;

  const late = LATE.exec(said);
  if (late) {
    const amount = late[1] ?? late[2];
    const minutes = amount ? minutesOf(amount) : 0;
    return minutes > LONGEST_DELAY_MIN ? null : { kind: "late", minutes: minutes || null };
  }
  const skip = SKIP.exec(said);
  const done = skip ? null : DONE.exec(said);
  const target = skip?.[1] ?? done?.[1];
  const matches = target ? named(target, day.open) : done && day.current ? [day.current] : [];
  return matches.length ? { kind: "mark", outcome: skip ? "skipped" : "done", matches } : null;
}
