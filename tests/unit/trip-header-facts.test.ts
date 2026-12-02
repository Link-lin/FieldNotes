import { describe, expect, it } from "vitest";
import { tripHeaderFacts, type TripHeaderFactsInput } from "@/features/trips/TripPage/TripHeader/facts";

function makeTrip(overrides: Partial<TripHeaderFactsInput> = {}): TripHeaderFactsInput {
  return {
    destination: "Honolulu & Maui, Hawaii",
    startDate: "2026-12-22",
    endDate: "2026-12-29",
    dayCount: 8,
    timeZone: "Pacific/Honolulu",
    status: "upcoming",
    role: "owner",
    primaryOwner: true,
    ownerName: "Alex Rivera",
    ...overrides,
  };
}

describe("tripHeaderFacts", () => {
  it("keeps destination, present schedule parts, status, and primary owner role separate", () => {
    const facts = tripHeaderFacts(makeTrip());
    expect(facts.destination).toBe("Honolulu & Maui, Hawaii");
    expect(facts.schedule).toEqual(["2026.12.22 — 12.29", "8 days", "Pacific/Honolulu"]);
    expect(facts.status).toBe("upcoming");
    expect(facts.statusLabel).toBe("Upcoming");
    expect(facts.roleLabel).toBe("Owner");
  });

  it("omits empty or whitespace-only destination and timeZone without leaving blank parts", () => {
    const facts = tripHeaderFacts(makeTrip({ destination: "   ", timeZone: "" }));
    expect(facts.destination).toBeNull();
    expect(facts.schedule).toEqual(["2026.12.22 — 12.29", "8 days"]);
  });

  it("formats singular day count and all trip statuses", () => {
    const ongoing = tripHeaderFacts(
      makeTrip({ startDate: "2026-12-22", endDate: "2026-12-22", dayCount: 1, status: "ongoing" }),
    );
    expect(ongoing.schedule).toEqual(["2026.12.22 — 12.22", "1 day", "Pacific/Honolulu"]);
    expect(ongoing.statusLabel).toBe("Ongoing");

    const past = tripHeaderFacts(makeTrip({ status: "past" }));
    expect(past.statusLabel).toBe("Past");
  });

  it("appends shared-by owner name only for non-primary members when ownerName is present", () => {
    const sharedEditor = tripHeaderFacts(makeTrip({ role: "editor", primaryOwner: false, ownerName: "Sam Chen" }));
    expect(sharedEditor.roleLabel).toBe("Editor, shared by Sam Chen");

    const sharedViewer = tripHeaderFacts(makeTrip({ role: "viewer", primaryOwner: false, ownerName: "Jordan Lee" }));
    expect(sharedViewer.roleLabel).toBe("Viewer, shared by Jordan Lee");

    const viewerWithoutOwner = tripHeaderFacts(makeTrip({ role: "viewer", primaryOwner: false, ownerName: null }));
    expect(viewerWithoutOwner.roleLabel).toBe("Viewer");

    const coOwner = tripHeaderFacts(makeTrip({ role: "owner", primaryOwner: false, ownerName: "Sam Chen" }));
    expect(coOwner.roleLabel).toBe("Owner, shared by Sam Chen");
  });
});
