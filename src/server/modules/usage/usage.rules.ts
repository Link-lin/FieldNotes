/**
 * Pilot measures (PRD: Validation and MVP acceptance). Each name is a daily total with no user, trip or content
 * attached. Keep names short, lower_snake_case and stable: the report reads them by name.
 */
export const USAGE_NAMES = [
  "ai_trip_created", // a trip created with AI planner items
  "ai_item_created", // an AI-drafted item added to a trip
  "ai_item_edited", // a person saved a change to an AI item (each save that changes it: a field, a section, a full edit or notes)
  "ai_item_first_edited", // a person changed an AI item for the first time (each item once)
  "ai_item_deleted", // a person deleted an AI item (the three AI item counts leave out a person's copies)
  "manual_trip_created",
  "manual_item_created",
  "due_date_set", // a book-by date added or changed
  "item_booked", // an item marked Booked
] as const;

export type UsageName = (typeof USAGE_NAMES)[number];
export type UsageEvent = { name: UsageName; count?: number };

export type UsageRow = { day: string; name: string; count: number };

/** Totals per name for the whole pilot and per ISO week (weeks start on Monday). */
export function summarizeUsage(rows: UsageRow[]) {
  const totals = new Map<string, number>();
  const weeks = new Map<string, Map<string, number>>();
  for (const r of rows) {
    totals.set(r.name, (totals.get(r.name) ?? 0) + r.count);
    const week = weekStart(r.day);
    const w = weeks.get(week) ?? new Map<string, number>();
    w.set(r.name, (w.get(r.name) ?? 0) + r.count);
    weeks.set(week, w);
  }
  const t = (n: UsageName) => totals.get(n) ?? 0;
  return {
    totals: Object.fromEntries(USAGE_NAMES.map((n) => [n, t(n)])) as Record<UsageName, number>,
    weeks: [...weeks.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([week, w]) => ({ week, counts: Object.fromEntries(w) })),
    rates: {
      /** AI items a person changed at least once, of all AI items created. */
      editedAiItems: ratio(t("ai_item_first_edited"), t("ai_item_created")),
      /** Saves per AI item a person changed: how much reworking each correction took. It depends on how finely the app saves. */
      savesPerEditedItem: ratio(t("ai_item_edited"), t("ai_item_first_edited")),
    },
  };
}

function ratio(a: number, b: number): number | null {
  return b ? Math.round((a / b) * 1000) / 1000 : null;
}

function weekStart(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - back);
  return d.toISOString().slice(0, 10);
}
