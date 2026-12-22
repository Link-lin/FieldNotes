import { describe, expect, it } from "vitest";
import { tripHeaderFacts, type TripHeaderFactsInput } from "@/features/trips/TripPage/TripHeader/facts";
import { dayRangeLabel } from "@/lib/format";

function makeTrip(overrides: Partial<TripHeaderFactsInput> = {}): TripHeaderFactsInput {
  return {
    destination: "Honolulu & Maui, Hawaii",
    startDate: "2026-12-22",
    endDate: "2026-12-29",
    dayCount: 8,
    today: "2026-10-01",
    role: "owner",
    primaryOwner: true,
    ownerName: "Alex Rivera",
    ...overrides,
  };
}

describe("tripHeaderFacts", () => {
  it("lists dates, days and place, with no role for the owner", () => {
    expect(tripHeaderFacts(makeTrip())).toEqual({
      line: ["22–29 Dec", "8 days", "Honolulu & Maui, Hawaii"],
      role: null,
    });
  });

  it("leaves out an empty place", () => {
    expect(tripHeaderFacts(makeTrip({ destination: "   " })).line).toEqual(["22–29 Dec", "8 days"]);
  });

  it("names the role of everyone but the primary owner", () => {
    const role = (o: Partial<TripHeaderFactsInput>) => tripHeaderFacts(makeTrip({ primaryOwner: false, ...o })).role;
    expect(role({ role: "editor", ownerName: "Sam Chen" })).toBe("Editor, shared by Sam Chen");
    expect(role({ role: "viewer", ownerName: null })).toBe("Viewer");
    expect(role({ role: "owner", ownerName: "Sam Chen" })).toBe("Owner, shared by Sam Chen");
  });
});

describe("dayRangeLabel", () => {
  const range = (startDate: string, endDate: string) => dayRangeLabel({ startDate, endDate }, "2026-10-01");

  it("writes a month once, and a year only when it is not this year", () => {
    expect(range("2026-12-21", "2026-12-23")).toBe("21–23 Dec");
    expect(range("2026-12-21", "2026-12-21")).toBe("21 Dec");
    expect(range("2026-11-28", "2026-12-03")).toBe("28 Nov – 3 Dec");
    expect(range("2027-03-01", "2027-03-04")).toBe("1–4 Mar 2027");
    expect(range("2026-12-30", "2027-01-02")).toBe("30 Dec 2026 – 2 Jan 2027");
  });
});
