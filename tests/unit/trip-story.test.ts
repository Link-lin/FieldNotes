import { describe, expect, it } from "vitest";
import type { PlanItemDTO, TripDetailDTO } from "@/shared/dto";
import { storyLine, tripStory } from "@/features/trips/live-day/story";

const trip = {
  startDate: "2026-12-15",
  endDate: "2026-12-17",
  timeZone: "Asia/Tokyo",
} as TripDetailDTO["trip"];

const event = (id: string, over: Partial<PlanItemDTO> = {}) =>
  ({
    id,
    title: id,
    type: "activity",
    outcome: null,
    timelineDate: "2026-12-15",
    coordinates: null,
    flightDetails: null,
    createdAt: "2026-11-01T00:00:00Z",
    ...over,
  }) as PlanItemDTO;
const at = (latitude: number, longitude: number) => ({ latitude, longitude }) as PlanItemDTO["coordinates"];

describe("the trip you took (TRIP-19)", () => {
  it("counts what was planned and done, what was found on the way, and what was skipped", () => {
    const story = tripStory(trip, [
      event("shrine", { outcome: "done", coordinates: at(35.0, 135.0) }),
      event("market", { coordinates: at(35.1, 135.0) }),
      event("museum", { outcome: "skipped", coordinates: at(36, 136) }),
      // 15 December in Tokyo, though still the 14th in UTC.
      event("cafe", { createdAt: "2026-12-14T16:00:00Z", coordinates: at(35.1, 135.0) }),
      event("plane", { type: "flight" }),
      event("hotel", { type: "lodging" }),
      event("someday", { timelineDate: null }),
    ])!;
    expect(story).toMatchObject({ planned: 3, done: 2, found: 1, days: 3, places: 2 });
    expect(story.km).toBeCloseTo(11.1, 0);
    expect(story.skipped.map((i) => i.id)).toEqual(["museum"]);
    expect(storyLine(story)).toBe("You did 2 of 3 things, and found 1 along the way.");
  });

  it("reads well with nothing skipped, nothing found or a single event", () => {
    expect(storyLine(tripStory(trip, [event("a"), event("b")])!)).toBe("You did all 2 things.");
    expect(storyLine(tripStory(trip, [event("a")])!)).toBe("You did the one thing you planned.");
    expect(storyLine(tripStory(trip, [event("a", { createdAt: "2026-12-16T00:00:00Z" })])!)).toBe(
      "You found 1 thing to do along the way.",
    );
  });

  it("has nothing to tell about an empty trip", () => {
    expect(tripStory(trip, [])).toBeNull();
    expect(tripStory(trip, [event("hotel", { type: "lodging" })])).toBeNull();
  });
});
