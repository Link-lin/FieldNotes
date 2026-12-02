import { describe, expect, it } from "vitest";
import { summarizeUsage } from "@/server/modules/usage/usage.rules";

describe("pilot report", () => {
  it("totals, rates and Monday-based weeks", () => {
    const s = summarizeUsage([
      { day: "2026-09-28", name: "ai_trip_created", count: 2 },
      { day: "2026-10-04", name: "ai_item_created", count: 18 },
      { day: "2026-10-05", name: "ai_item_created", count: 2 },
      { day: "2026-10-05", name: "ai_item_edited", count: 9 },
      { day: "2026-10-05", name: "ai_item_first_edited", count: 5 },
    ]);
    expect(s.totals.ai_trip_created).toBe(2);
    expect(s.totals.ai_item_created).toBe(20);
    expect(s.totals.item_booked).toBe(0);
    expect(s.rates).toEqual({
      editedAiItems: 0.25,
      savesPerEditedItem: 1.8,
    });
    expect(s.weeks.map((w) => w.week)).toEqual(["2026-09-28", "2026-10-05"]);
  });

  it("reports no rate without data", () => {
    expect(summarizeUsage([]).rates.editedAiItems).toBeNull();
    expect(summarizeUsage([]).rates.savesPerEditedItem).toBeNull();
  });
});
